// ============================================================
// 骰盅大乱斗 · 西部酒馆游戏逻辑
// ============================================================
const $ = (sel) => document.querySelector(sel);
const FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
const DIE_DOTS = {
  1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8]
};
// 小骰面：用点阵画出骰子，避免字体缺少 ⚀~⚅ 时显示成方块
function miniDieHtml(value) {
  const dots = DIE_DOTS[value] || DIE_DOTS[1];
  let cells = '';
  for (let i = 0; i < 9; i++) cells += `<i class="${dots.includes(i) ? 'on' : 'dot'}"></i>`;
  const pipColor = (value === 1 || value === 4) ? 'pip-red' : 'pip-blue';
  return `<span class="tile-die mini-die ${pipColor} face-${value}">${cells}</span>`;
}
// ============================================================
// 骰盅开盖参数（拖拽 / 松手回弹 / 点击自动开盖共用同一套常量）
// 所有视觉都由唯一进度 cupMotion.progress（0=闭合，1=完全开盖）映射
// ============================================================
const CUP_MOTION = {
  LIFT_VH: 18,              // p=1 时盖子向上位移（vh）
  LIFT_MIN_RATIO: 0.46,     // 位移下限：至少抬起盅身高度的 46%，保证露出托盘
  SHIFT_X_PX: 10,           // p=1 时向右的轻微偏移，掀盖更自然
  ROTATE_DEG: -20,          // p=1 时旋转角度
  CUP_SCALE: 0.04,          // p=1 时盖子的额外放大
  CUP_FADE: [0.65, 1],      // 盖子渐隐区间：0.65 之前保持全不透明，手能一直抓到实体
  DRAG_VH: 22,              // 手指上移 22vh 对应 progress 0 → 1
  TAP_SLOP: 6,              // 位移小于 6px 视为点击
  OPEN_THRESHOLD: 0.38,     // 松手时 progress ≥ 该值则继续开盖
  FLING_VELOCITY: -0.55,    // 向上甩动速度阈值（px/ms，向上为负）
  VELOCITY_WINDOW: 90,      // 只用最近 90ms 的位移计算速度
  RUBBER_MAX: 1.05,         // 拉过 1 的橡皮筋上限
  RUBBER_RATE: 0.18,        // 橡皮筋阻尼系数
  OPEN_MS: [260, 520],      // 自动开盖时长范围（按剩余距离插值）
  CLOSE_MS: [220, 420],     // 退回闭合时长范围
  CAMERA_START: 0.12,       // 盖子抬到 12% 后镜头才开始明显推进
  CAMERA_SCALE: 1.9,        // 完全开盖时的镜头放大倍率（受 CAMERA_SAFE_RATIO 上限约束）
  DICE_SCALE: 1.42,         // 开盖后骰盘内骰子的等比放大（2D 缩放，不改立方体比例）
  DICE_FADE: [0.22, 0.55],  // 骰子显现区间
  VIGNETTE: [0.15, 0.85, 0.38], // 暗角：起始进度、结束进度、最大不透明度
  SIDE_FADE: [0.15, 0.6, 0.18], // 左右边轨：起始进度、结束进度、最终不透明度
  SIDE_LOCK_AT: 0.3,        // 超过该进度边轨不再接收点击
  DOCK_FADE: [0.25, 0.7],   // 底部 Dock 淡出区间
  CAMERA_SAFE_RATIO: 0.82,  // 推镜头后骰子组总宽不超过屏宽的比例
  SETTLE_MS: 80,            // 落回盅口的轻震时长
  OPEN_FIRED_AT: 0.98       // 进度达到该值才允许触发一次正式开盖回调
};

// 左右边轨固定槽位：中心纵向位置（占视口高度比例），两侧各 4 格
const SIDE_SLOTS = {
  left: [0.118, 0.186, 0.254, 0.322],
  right: [0.118, 0.186, 0.254, 0.322]
};

// 运行时状态：progress 是唯一真值
const cupMotion = {
  progress: 0,
  dragging: false,
  pointerId: null,
  startY: 0,
  startProgress: 0,
  maxMove: 0,
  samples: [],
  lastUpAt: 0,
  raf: 0,
  settleTimer: 0,
  opened: false
};

const clamp01 = (value) => Math.max(0, Math.min(1, value));
// 平滑插值：两端一阶导为 0，进出更自然
const smoothstep = (edge0, edge1, x) => {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

const state = {
  roomId: null,
  myId: null,
  token: null,
  role: null,
  mode: 'role',
  modePending: false,
  rotateEvery: 5,
  rotatePending: false,
  players: [],
  current: 0,
  round: 1,
  bid: null,
  phase: 'lobby',
  diceLayout: null,
  skillUses: {},
  peekedPlayerId: null,
  peekedFace: null,
  roundOpened: false,
  openedBy: null,
  openedByName: '',
  activeSkill: null,
  magicianSelfDie: null,
  allRolled: false,
  settlement: null,
  flightToken: 0,
  selfRolled: false,
  isHost: false,
  turnPlayerId: null,
  lastNoticeId: 0,
  lastSelfResult: '',
  eventSource: null,
  pollTimer: null,
  netStatus: 'offline',
  joining: false,
  snapshot: null,
  prevPhase: 'lobby',
  seatRequests: [],
  seatPromptId: 0,
  lastSeatRequest: null,
  noticeHideTimer: null,
  noticeCleanupTimer: null
};

// 角色目录由 game-core.js 提供，浏览器与服务端共用同一份
const ROLES = GameCore.ROLES;

// ---------- 联机请求与本地会话 ----------
const API_ROOT = 'api/rooms';
const SESSION_KEY = 'dice-tavern-session-v1';

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(path, {
    method,
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await response.json(); } catch (_) { /* 非 JSON 响应 */ }
  if (!response.ok) throw new Error((data && data.error) || `请求失败（${response.status}）`);
  return data || {};
}

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      code: state.roomId,
      playerId: state.myId,
      token: state.token
    }));
  } catch (_) { /* 浏览器禁用存储 */ }
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (_) { /* 忽略 */ }
}

function inviteLink(code) {
  const url = new URL(location.href);
  url.hash = '';
  url.search = '';
  url.searchParams.set('room', code);
  return url.href;
}

function setRoomTip(text) {
  const tip = $('#roomTip');
  if (tip) tip.textContent = text;
}

// 座位环：上 / 右上 / 右下 / 下 / 左下 / 左上
const SEAT_RING = [
  { x: 50, y: 6 },
  { x: 88, y: 28 },
  { x: 88, y: 72 },
  { x: 50, y: 94 },
  { x: 12, y: 72 },
  { x: 12, y: 28 }
];
// 按人数均匀落座，保证左右对称；空位取满员方案里剩下的位置
const SEAT_PLAN = {
  2: [0, 3],
  3: [0, 2, 4],
  4: [1, 2, 4, 5],
  5: [1, 2, 3, 4, 5]
};

// 初始化
function init() {
  renderRoleCards();
  bindEvents();
  renderCup();
  syncDockHeight();
  updateSeats();
  updatePlayerStatus();
  updateLobbyControls();
  syncModeControls();
  const roomParam = new URLSearchParams(location.search).get('room');
  if (roomParam) {
    $('#roomInput').value = String(roomParam).replace(/\D/g, '').slice(0, 6);
    setRoomTip('已带入房间号，填好昵称后点“进入”。');
  }
  restoreSession();
}

// 角色牌堆：牌堆条默认收起，点开后在面板里逐个列出角色与技能
function renderRoleCards() {
  const container = $('#roleCards');
  container.innerHTML = ROLES.map(role => `
    <button class="role-card" data-role="${role.id}" title="${role.name} · ${role.ability}：${role.effect}">
      <span class="role-face"><img class="role-art" src="${role.img}" alt="${role.name}" loading="lazy" decoding="async" draggable="false"></span>
      <span class="role-body">
        <span class="role-head"><b class="role-name">${role.name}</b><small class="role-title">${role.title || ''}</small></span>
        <span class="role-effect">${role.effect}</span>
      </span>
    </button>
  `).join('');

  container.querySelectorAll('.role-card[data-role]').forEach(card => {
    card.addEventListener('click', () => {
      if (state.roomId && state.mode === 'plain') {
        setRoomTip('当前是不带角色玩法，由房主切换为带角色后才能选择角色。');
        return;
      }
      container.querySelectorAll('.role-card').forEach(item => item.classList.remove('selected'));
      card.classList.add('selected');
      state.role = ROLES.find(role => role.id === card.dataset.role);
      renderDeckInfo();
      syncLobbyAvatar();
      if (state.roomId) setMyRole(card.dataset.role);
    });
  });

  state.role = null;
  renderDeckInfo();
}

// 牌堆条：收起时就是那一摞牌，顶牌显示当前角色，副标题给出技能要点
function renderDeckInfo() {
  const nameEl = $('#deckName');
  const subEl = $('#deckSub');
  if (!nameEl || !subEl) return;
  const role = state.role;
  nameEl.textContent = role ? role.name : '角色牌堆';
  subEl.textContent = role
    ? `${role.ability} · ${role.effect}`
    : `${ROLES.length} 个角色，点开逐个看技能`;

  const img = $('#deckTopImg');
  const back = $('#deckTopBack');
  if (img && back) {
    if (role) {
      img.src = role.avatar || role.img;
      img.alt = role.name;
      img.hidden = false;
      back.hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      back.hidden = false;
    }
  }
  $('#roleDeck')?.classList.toggle('has-role', Boolean(role));
}

// 牌堆展开 / 收起：点一次展开，再点一次收回
function toggleDeck(open) {
  const panel = $('#deckPanel');
  const btn = $('#deckToggle');
  if (!panel || !btn) return;
  const next = typeof open === 'boolean' ? open : panel.hidden;
  panel.hidden = !next;
  btn.setAttribute('aria-expanded', String(next));
  $('#roleDeck').classList.toggle('open', next);
  const caret = $('#deckCaret');
  if (caret) caret.textContent = next ? '收起' : '展开';
  if (next) {
    // 展开后把整摞牌滚进视野，避免清单被底部按钮挡住
    const rect = panel.getBoundingClientRect();
    const limit = window.innerHeight - 76;
    if (rect.bottom > limit) {
      $('#roleDeck').scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }
}

// 玩法选择栏：仅进房后显示，只有房主能切换；不带角色时收起角色牌堆
function syncModeControls() {
  const bar = $('#modeBar');
  if (!bar) return;
  const inRoom = Boolean(state.roomId);
  const plain = state.mode === 'plain';
  bar.hidden = !inRoom;
  const hint = $('#modeHint');
  if (hint) {
    const base = plain ? '不带角色 · 全员 5 颗骰子，无技能' : '带角色 · 每人一个角色与技能';
    hint.textContent = state.isHost ? base : `${base} · 房主选择`;
  }
  document.querySelectorAll('#modeSwitch .mode-opt').forEach(btn => {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
    btn.disabled = !inRoom || !state.isHost || Boolean(state.modePending);
  });
  const deck = $('#roleDeck');
  if (deck) {
    const hideDeck = inRoom && plain;
    deck.hidden = hideDeck;
    if (hideDeck) toggleDeck(false);
  }

  // 换角色频率：只有带角色玩法才需要，且只有大厅里的房主能改
  const rotateBar = $('#rotateBar');
  if (rotateBar) {
    rotateBar.hidden = !inRoom || plain;
    const hint = $('#rotateHint');
    if (hint) {
      hint.textContent = state.isHost
        ? `每 ${state.rotateEvery} 局重新随机分配角色`
        : `每 ${state.rotateEvery} 局换角色 · 房主设置`;
    }
    document.querySelectorAll('#rotateSwitch .mode-opt').forEach(btn => {
      const active = Number(btn.dataset.rotate) === state.rotateEvery;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.disabled = !inRoom || !state.isHost || plain
        || state.phase !== 'lobby' || Boolean(state.rotatePending);
    });
  }
}

// 房主切换玩法：服务端广播快照后，所有玩家同步更新
async function requestMode(mode) {
  if (!state.roomId) return;
  if (!state.isHost) return setRoomTip('只有房主可以切换玩法。');
  if (state.mode === mode || state.modePending) return;
  state.modePending = true;
  syncModeControls();
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/mode`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, mode }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
    setRoomTip(mode === 'plain'
      ? '已切换为不带角色玩法：全员 5 颗骰子，无技能。'
      : '已切换为带角色玩法：每人一个角色与技能。');
  } catch (error) {
    setRoomTip(error.message);
  } finally {
    state.modePending = false;
    syncModeControls();
  }
}

// 房主设置换角色频率：服务端广播快照后所有玩家同步
async function requestRotate(every) {
  if (!state.roomId) return;
  if (!state.isHost) return setRoomTip('只有房主可以设置换角色频率。');
  if (state.rotateEvery === every || state.rotatePending) return;
  state.rotatePending = true;
  syncModeControls();
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/rotate`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, rotateEvery: every }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
    setRoomTip(every === 1
      ? '已设置为每局结束后重新随机分配角色。'
      : `已设置为每 ${every} 局重新随机分配一次角色。`);
  } catch (error) {
    setRoomTip(error.message);
  } finally {
    state.rotatePending = false;
    syncModeControls();
  }
}

// 大厅头像：未选角色显示问号，选定角色后才把人物特写放进圆圈
function syncLobbyAvatar() {
  const me = state.players.find(p => p.id === state.myId);
  if (!me) return;
  me.role = state.role;
  me.icon = state.role?.icon || me.icon;
  updateSeats();
  updatePlayerStatus();
}

// 绑定事件
function bindEvents() {
  const showNameTip = () => {
    $('#nameInput').focus();
    setRoomTip('请先填写玩家昵称。');
  };

  // 进入已有房间
  $('#joinRoom').addEventListener('click', () => {
    const name = $('#nameInput').value.trim();
    const code = $('#roomInput').value.replace(/\D/g, '');
    if (!name) return showNameTip();
    if (code.length !== 6) {
      $('#roomInput').focus();
      setRoomTip('请输入 6 位房间号，或者直接开新房间。');
      return;
    }
    joinRoom(code, name);
  });

  $('#roomInput').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('#joinRoom').click();
    }
  });
  $('#roomInput').addEventListener('input', () => {
    $('#roomInput').value = $('#roomInput').value.replace(/\D/g, '').slice(0, 6);
  });

  // 开新房间
  $('#createRoom').addEventListener('click', () => {
    const name = $('#nameInput').value.trim();
    if (!name) return showNameTip();
    createRoomRequest(name);
  });

  // 复制邀请链接
  $('#copyInvite').addEventListener('click', async () => {
    if (!state.roomId) return;
    const link = inviteLink(state.roomId);
    try {
      await navigator.clipboard.writeText(link);
      setRoomTip('邀请链接已复制，发给朋友即可。');
    } catch (_) {
      window.prompt('复制这个链接发给朋友：', link);
    }
  });

  // 大厅里也要能退出房间，不然只能刷新页面
  $('#leaveLobbyBtn').addEventListener('click', leaveRoom);

  // 座位交换：点击席位栏里的其他玩家发起申请
  $('#playerStatus').addEventListener('click', (e) => {
    const item = e.target.closest('.status-item[data-player-id]');
    if (!item || state.phase !== 'lobby') return;
    const targetId = item.dataset.playerId;
    const incoming = state.seatRequests.find(item2 => item2.toId === state.myId && item2.fromId === targetId);
    if (incoming) return openSeatSwapPrompt(incoming);
    if (targetId === state.myId) return;
    requestSeatSwap(targetId);
  });

  // 座位交换确认弹窗
  $('#seatSwapAccept').addEventListener('click', () => respondSeatSwap(true));
  $('#seatSwapReject').addEventListener('click', () => respondSeatSwap(false));
  $('#seatSwapClose').addEventListener('click', () => {
    $('#seatSwapModal').hidden = true;
    setRoomTip('已收起交换申请，点对方座位可以重新查看。');
  });
  $('#seatSwapModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) $('#seatSwapModal').hidden = true;
  });

  // 角色牌堆：点一下展开，再点一下收起
  $('#deckToggle').addEventListener('click', () => toggleDeck());

  // 玩法切换：带角色 / 不带角色（仅房主、仅大厅阶段可切换）
  $('#modeSwitch').addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-opt');
    if (!btn || btn.disabled) return;
    requestMode(btn.dataset.mode);
  });

  // 准备按钮
  $('#readyBtn').addEventListener('click', () => {
    if (!state.roomId) return setRoomTip('先加入一个房间。');
    const me = state.players[0];
    if (!me) return;
    postReady(!me.ready);
  });

  // 开始按钮（仅房主）
  $('#startBtn').addEventListener('click', requestStart);
  $('#rotateSwitch').addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-opt');
    if (!btn) return;
    requestRotate(Number(btn.dataset.rotate));
  });

  // 退出房间
  $('#exitBtn').addEventListener('click', () => {
    if (state.phase === 'game' && !window.confirm('离开后座位和角色会保留，下次用相同昵称 + 房间码就能回到这局。确定离开吗？')) return;
    leaveRoom();
  });

  // 技能：只能在自己和所有玩家都摇完骰子后发动
  $('#skillBtn').addEventListener('click', () => {
    // 指向技能选人阶段：再次点击取消选择
    if (state.activeSkill) { exitTargetingMode(); setStatus('已取消技能目标选择'); return; }
    activateRoleSkill();
  });

  // 角色模式下点击自己的头像：查看自己的技能详情
  $('.self-badge').addEventListener('click', () => {
    const me = state.players[0];
    if (!me || !me.role) return;
    showRoleInfo(me);
  });

  // 点击闪烁的玩家头像：技能选人
  $('#gameBoard').addEventListener('click', (e) => {
    const tile = e.target.closest('.player-tile[data-player-id]');
    if (!tile) return;
    const target = state.players.find(p => p.id === tile.dataset.playerId);
    if (!target) return;
    if (state.activeSkill && tile.classList.contains('targetable')) return resolveTargetedSkill(state.activeSkill, target);
    // 不在技能选人时：点头像查看该玩家的角色技能说明
    showRoleInfo(target);
  });

  // 角色技能说明卡：关闭
  $('#roleInfoClose').addEventListener('click', hideRoleInfo);
  $('#roleInfoOk').addEventListener('click', hideRoleInfo);
  $('#roleInfo').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) hideRoleInfo();
  });

  // 开：不再选开谁，点击即请求亮出全场骰子；开盅后这个键变成「结果」，用来重新打开结算页
  $('#openBtn').addEventListener('click', () => {
    if (state.roundOpened) return showOpenResult(true);
    requestOpenAll();
  });
  $('#openResultClose').addEventListener('click', closeOpenResult);
  $('#nextRoundBtn').addEventListener('click', startNextRound);
  // 魔术师：点角色卡旁边骰子栏里的那一颗骰子，指定要换出的点数
  $('#selfDice').addEventListener('click', (e) => {
    if (state.activeSkill !== 'MAGICIAN') return;
    const die = e.target.closest('[data-self-die]');
    if (!die) return;
    const index = Number(die.dataset.selfDie);
    state.magicianSelfDie = index;
    updateSelfDiceDisplay();
    const face = state.players[0]?.dice?.[index];
    setStatus(`已选第 ${index + 1} 颗（${face} 点），这颗常亮；再点一名玩家头像完成换位`);
  });
  $('#fullscreenBtn').addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', syncFullscreenButton);
  document.addEventListener('webkitfullscreenchange', syncFullscreenButton);

  // 交互式骰盅：向上拖动揭开（自己决定揭开多少）、向下拖回盖上；轻点则摇骰
  bindCupDrag();

  // 开盖后收回镜头：点中央桌面（骰盘/空白处）或向下拖盅盖，都走同一个 progress 退回 0
  $('#gameBoard').addEventListener('click', (e) => {
    if (state.phase !== 'game') return;
    // 技能选人（魔术师点骰子）时不收盖，避免骰子被盅盖重新盖住而无法继续点选
    if (state.activeSkill) return;
    if (e.target.closest('.die, #dicePlate')) return;
    if (cupMotion.progress < CUP_MOTION.OPEN_FIRED_AT) return;
    if (e.target.closest('button, .dock, .side-rail, .hud-top, .open-result, .role-info, #diceCup')) return;
    if (!e.target.closest('.board-center, .game-board')) return;
    animateCupTo(0);
  });

  // 旋转屏幕 / 缩放窗口后托盘尺寸会变，按新尺寸重排托盘里的骰子
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      syncDockHeight();
      if (state.phase !== 'game') return;
      state.diceLayout = null;
      renderDicePlate();
      renderCup();
    }, 220);
  });

  // Dock 内容变化（骰子数量、提示换行）时同步舞台位置
  if (window.ResizeObserver) {
    const dockEl = $('#dock');
    if (dockEl) new ResizeObserver(syncDockHeight).observe(dockEl);
  }
}

// 全屏 / 最大化：手机横屏时隐藏浏览器地址栏与底部工具栏
function syncFullscreenButton() {
  const button = $('#fullscreenBtn');
  if (!button) return;
  const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  button.textContent = active ? '退出' : '全屏';
  button.title = active ? '退出全屏' : '全屏（隐藏浏览器工具栏）';
  button.setAttribute('aria-label', button.title);
}

async function toggleFullscreen() {
  const root = document.documentElement;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) await exit.call(document);
      return;
    }
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!request) throw new Error('fullscreen unsupported');
    await request.call(root, { navigationUI: 'hide' });
    // 已经横屏游玩时尝试锁定横屏；不支持或拒绝都不影响全屏
    if (window.matchMedia('(orientation:landscape)').matches && screen.orientation?.lock) {
      try { await screen.orientation.lock('landscape'); } catch (_) {}
    }
  } catch (_) {
    setStatus('当前浏览器不支持网页全屏：可用浏览器菜单开启全屏，或把游戏“添加到主屏幕”后打开');
    window.scrollTo(0, 1);
  } finally {
    syncFullscreenButton();
  }
}

function activateRoleSkill() {
  if (!canActNow()) return;
  if (!state.allRolled) return setStatus('等所有玩家都摇完骰子后才能发动技能');
  const me = state.players[0];
  if (state.mode === 'plain' || !me?.role) return setStatus('不带角色玩法不能发动技能');
  const roleId = me.role.id;
  if (roleId === 'DRUNKARD' || roleId === 'ALCHEMIST' || roleId === 'GIANTBABY' || roleId === 'KILLJOY') {
    return setStatus('这个角色是被动技能，结算时自动生效');
  }
  if (state.skillUses[roleId]) return setStatus('这个技能本局已经用过了');

  // 指向性技能先进入选人模式，点选目标后再提交
  if (roleId === 'PEEKER' || roleId === 'YAO_JI' || roleId === 'MAGICIAN') {
    return enterTargetingMode(roleId);
  }
  if (roleId === 'GAMBLER') animateShake();
  if (roleId === 'MIRROR') flipSelfDice();
  $('#skillBtn').disabled = true;
  sendAction({ type: 'skill' });
}

// 镜妖翻转时给骰子栏做一个翻面动画
function flipSelfDice() {
  const box = $('#selfDice');
  if (!box) return;
  box.classList.remove('flipping');
  void box.offsetWidth;
  box.classList.add('flipping');
  setTimeout(() => box.classList.remove('flipping'), 700);
}

const TARGET_SKILLS = {
  PEEKER: { label: '窥骰', hint: '窥子发动：点击一名玩家头像窥视其骰子' },
  YAO_JI: { label: '偷骰废骰', hint: '幺鸡发动：点击一名玩家头像废掉其两颗一点骰' },
  MAGICIAN: { label: '盅中换位', hint: '魔术师发动：骰子栏里五颗骰子会发亮，点一颗选中（选中后常亮、其余变暗），再点玩家头像完成交换' },
  GUARANTOR: { label: '义气背书', hint: '担保人发动：点击一名玩家头像，公开为他的喊数担保到本局结束' }
};

// 进入指向技能选人模式：候选头像闪烁，等待点选
function enterTargetingMode(roleId) {
  const me = state.players[0];
  if (!me) return;
  if (state.skillUses[roleId]) return setStatus('这个主动技能本局已经使用');
  const candidates = state.players.filter(p => p.id !== me.id && p.diceCount > 0);
  if (!candidates.length) return setStatus('当前没有可选的玩家');

  state.activeSkill = roleId;
  state.magicianSelfDie = null;
  hideRoleInfo();
  $('#gameBoard').classList.add('targeting');
  candidates.forEach(p => {
    const tile = $('#gameBoard').querySelector(`[data-player-id="${p.id}"]`);
    if (tile) tile.classList.add('targetable');
  });
  const skillBtn = $('#skillBtn');
  skillBtn.classList.add('active');
  skillBtn.textContent = '取消';
  setStatus(TARGET_SKILLS[roleId].hint);
  if (roleId === 'MAGICIAN') {
    // 选骰改在角色卡旁的骰子栏，这里只刷新一下让它发光
    updateSelfDiceDisplay();
  }
}

// 取消选人模式
function exitTargetingMode() {
  const wasTargeting = Boolean(state.activeSkill);
  state.activeSkill = null;
  state.magicianSelfDie = null;
  $('#gameBoard').classList.remove('targeting');
  $('#gameBoard').querySelectorAll('.player-tile.targetable').forEach(tile => tile.classList.remove('targetable'));
  const me = state.players[0];
  const roleId = me?.role?.id;
  $('#skillBtn').textContent = skillButtonLabel(roleId);
  if (wasTargeting && state.phase === 'game') updateSelfDiceDisplay();
}

function skillButtonLabel(roleId) {
  if (!roleId) return '无技能';
  if (roleId === 'GAMBLER') return '重摇';
  if (roleId === 'PEEKER') return '窥子';
  if (roleId === 'SIX_KING') return '加二';
  if (roleId === 'MIRROR') return '翻转';
  if (roleId === 'COACH') return '转向';
  if (roleId === 'GUARANTOR') return '担保';
  if (roleId === 'DRUNKARD') return '被动';
  if (roleId === 'ALCHEMIST' || roleId === 'GIANTBABY' || roleId === 'KILLJOY') return '被动';
  return '技能';
}

// 点选目标后提交技能，动画与结果都由服务端广播
function resolveTargetedSkill(roleId, target) {
  if (!target) return;
  if (roleId === 'MAGICIAN' && state.magicianSelfDie === null) {
    return setStatus('请先点一下角色卡旁边骰子栏里要换出的那颗骰子');
  }
  const targetIndex = state.players.indexOf(target);
  const selfDie = state.magicianSelfDie;
  exitTargetingMode();
  $('#skillBtn').disabled = true;
  showSkillFlight(0, targetIndex, TARGET_SKILLS[roleId].label);
  sendAction({ type: 'skill', targetId: target.id, selfDie });
}
// 当前是否允许操作：只要本轮还没开盅
function canActNow() {
  if (state.phase !== 'game' || state.roundOpened) {
    setStatus('当前轮次不接受游戏操作');
    return false;
  }
  return true;
}

function setStatus(message) {
  $('#bidStatus').textContent = message;
  $('#boardStat').textContent = message;
}

// 房间态外观：进房后收起昵称/房间号输入，只留房间号与邀请链接
function syncRoomChrome() {
  const inRoom = Boolean(state.roomId);
  document.body.classList.toggle('in-room', inRoom);
  $('#roomShare').hidden = !inRoom;
  syncModeControls();
}

// 骰盅上方技能提示：显示 5 秒后渐隐；同一房间的在线玩家通过服务端通知同步看到
function showSkillNotice(text, duration = 5000) {
  const el = $('#skillNotice');
  if (!el) return;
  $('#skillNoticeText').textContent = text;
  clearTimeout(state.noticeHideTimer);
  clearTimeout(state.noticeCleanupTimer);
  el.hidden = false;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  state.noticeHideTimer = setTimeout(() => {
    el.classList.remove('show');
    state.noticeCleanupTimer = setTimeout(() => { el.hidden = true; }, 900);
  }, duration);
}

// 流星特效：从发动者头像飞向目标头像，拖一小段渐隐尾迹
function showSkillFlight(fromIndex, toIndex, label) {
  const board = $('#gameBoard');
  const targetPlayer = state.players[toIndex];
  if (!board || !targetPlayer) return;
  const sourceEl = board.querySelector('.self-avatar') || board.querySelector('.player-self');
  const targetEl = board.querySelector(`[data-player-id="${targetPlayer.id}"] .tile-avatar`)
    || board.querySelector(`[data-player-id="${targetPlayer.id}"]`);
  if (!sourceEl || !targetEl) return;

  const boardRect = board.getBoundingClientRect();
  const sRect = sourceEl.getBoundingClientRect();
  const tRect = targetEl.getBoundingClientRect();
  const x1 = sRect.left + sRect.width / 2 - boardRect.left;
  const y1 = sRect.top + sRect.height / 2 - boardRect.top;
  const x2 = tRect.left + tRect.width / 2 - boardRect.left;
  const y2 = tRect.top + tRect.height / 2 - boardRect.top;
  const cx = (x1 + x2) / 2;
  const cy = Math.min(y1, y2) - Math.max(36, Math.abs(x2 - x1) * 0.16);

  const layer = $('#skillFlightLayer');
  layer.setAttribute('viewBox', `0 0 ${board.clientWidth} ${board.clientHeight}`);
  const TAIL = 9;
  layer.innerHTML = '<defs><filter id="starGlow" x="-160%" y="-160%" width="420%" height="420%">'
    + '<feGaussianBlur stdDeviation="3" result="blur"/>'
    + '<feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>'
    + `<g class="skill-flight-tail">${Array.from({ length: TAIL }, () => '<circle r="0" opacity="0"/>').join('')}</g>`
    + `<text class="skill-flight-star" x="${x1}" y="${y1}" filter="url(#starGlow)">✦</text>`
    + `<g class="skill-flight-burst" filter="url(#starGlow)"><text x="0" y="0">✦</text></g>`;

  const star = layer.querySelector('.skill-flight-star');
  const tailDots = Array.from(layer.querySelectorAll('.skill-flight-tail circle'));
  const burst = layer.querySelector('.skill-flight-burst');
  const text = $('#skillFlightLabel');
  text.textContent = label;
  text.style.left = `${cx}px`;
  text.style.top = `${cy}px`;
  text.hidden = false;

  const targetTile = board.querySelector(`[data-player-id="${targetPlayer.id}"]`);
  if (targetTile) targetTile.classList.add('skill-targeted');

  const token = ++state.flightToken;
  const quad = (t) => {
    const mt = 1 - t;
    return {
      x: mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
      y: mt * mt * y1 + 2 * mt * t * cy + t * t * y2
    };
  };
  const ease = (t) => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const duration = 720;
  const trail = [];
  const startedAt = performance.now();

  const frame = (now) => {
    if (token !== state.flightToken) return;
    const raw = Math.min(1, (now - startedAt) / duration);
    const p = quad(ease(raw));
    star.setAttribute('x', p.x);
    star.setAttribute('y', p.y);
    star.style.opacity = raw < .06 ? String(raw / .06) : (raw > .94 ? String((1 - raw) / .06) : '1');
    trail.unshift({ x: p.x, y: p.y });
    if (trail.length > TAIL) trail.pop();
    tailDots.forEach((dot, i) => {
      const pt = trail[i];
      if (!pt) { dot.setAttribute('opacity', '0'); return; }
      const k = 1 - i / TAIL;
      dot.setAttribute('cx', pt.x);
      dot.setAttribute('cy', pt.y);
      dot.setAttribute('r', (1.5 + 3.5 * k).toFixed(1));
      dot.setAttribute('opacity', (k * k * .85).toFixed(2));
    });
    if (raw < 1) {
      requestAnimationFrame(frame);
    } else {
      burst.style.transform = `translate(${x2}px,${y2}px)`;
      burst.animate([
        { transform: `translate(${x2}px,${y2}px) scale(.3) rotate(0deg)`, opacity: 0 },
        { transform: `translate(${x2}px,${y2}px) scale(1.5) rotate(80deg)`, opacity: 1, offset: .4 },
        { transform: `translate(${x2}px,${y2}px) scale(2.1) rotate(140deg)`, opacity: 0 }
      ], { duration: 480, easing: 'ease-out', fill: 'forwards' });
      setTimeout(() => {
        if (token !== state.flightToken) return;
        text.hidden = true;
        layer.innerHTML = '';
        if (targetTile) targetTile.classList.remove('skill-targeted');
      }, 480);
    }
  };
  requestAnimationFrame(frame);
}
// 点「开」：不再选择开谁，直接请服务端亮出全场骰子；结算页由服务端快照统一驱动
function requestOpenAll() {
  if (state.phase !== 'game') return;
  if (state.roundOpened) return showOpenResult(true);
  if (!state.allRolled) return setStatus('等所有玩家都摇完骰子后才能开盅');
  hideRoleInfo();
  if (state.activeSkill) exitTargetingMode();
  $('#openBtn').disabled = true;
  setStatus('正在开盅…');
  sendAction({ type: 'open' });
}

// 结算页：每名玩家一行，行内骰子按点数从小到大排，方便数点；本阶段只做展示，不算输赢
function renderOpenResult() {
  const body = $('#openResultBody');
  const facesBox = $('#openResultFaces');
  if (!body || !facesBox) return;
  const players = state.players;
  // 顺子整手不计入各点数合计；6子王技能追加的 6 点不参与顺子判断
  const isStraightPlayer = player => {
    const dice = Array.isArray(player.dice) ? player.dice : [];
    const base = dice.slice(0, Math.max(0, dice.length - (Number(player.bonusSixes) || 0)));
    return GameCore.isStraight(base, player.roleId);
  };
  const allDice = players
    .filter(player => !isStraightPlayer(player))
    .flatMap(player => (Array.isArray(player.dice) ? player.dice : []));
  $('#openResultCount').textContent = `${players.length} 名玩家`;
  const openerEl = $('#openResultOpener');
  if (openerEl) {
    const openerName = state.openedByName || '';
    if (openerName) {
      const selfTag = state.openedBy === state.myId ? '（我）' : '';
      openerEl.textContent = `本局由 ${openerName}${selfTag} 点开`;
      openerEl.hidden = false;
    } else {
      openerEl.textContent = '';
      openerEl.hidden = true;
    }
  }

  body.innerHTML = players.map(player => {
    const dice = (Array.isArray(player.dice) ? player.dice : []).slice().sort((a, b) => a - b);
    const art = player.role?.avatar || player.role?.img;
    const avatar = art
      ? `<img src="${art}" alt="${player.name}" draggable="false">`
      : `<span class="open-row-q">${state.mode === 'plain' ? '🎲' : '?'}</span>`;
    const self = player.id === state.myId;
    const straight = isStraightPlayer(player);
    const diceHtml = dice.length
      ? dice.map(value => `<span class="open-die">${miniDieHtml(value)}</span>`).join('')
      : '<span class="open-row-empty">无骰子</span>';
    return `<div class="open-row${self ? ' self' : ''}" data-player-id="${player.id}" data-dice="${dice.join(',')}">
      <div class="open-row-player">
        <span class="open-row-avatar">${avatar}</span>
        <span class="open-row-name">${player.name}${self ? '<em>我</em>' : ''}${straight ? '<em class="straight">顺子</em>' : ''}</span>
      </div>
      <div class="open-row-dice" data-count="${Math.min(dice.length, 8)}"><span class="open-dice-group">${diceHtml}</span></div>
      <div class="open-row-count">${dice.length} 颗</div>
    </div>`;
  }).join('');

  const counts = [1, 2, 3, 4, 5, 6].map(face => allDice.filter(value => value === face).length);
  facesBox.innerHTML = counts.map((n, index) => `
    <div class="open-face-cell">
      <span class="open-die">${miniDieHtml(index + 1)}</span>
      <span class="open-face-label">${index + 1}点</span>
      <span class="open-face-num">${n}颗</span>
    </div>`).join('');
}

// 结算页显隐：开盅后全桌同一份数据；关掉时顺势收回镜头，让桌面与 Dock 恢复可用
let openResultTimer = 0;

function showOpenResult(show) {
  const panel = $('#openResult');
  if (!panel) return;
  clearTimeout(openResultTimer);
  if (!show) {
    panel.hidden = true;
    return;
  }
  renderOpenResult();
  // 先让开盖动作走完，再滑入结算页
  openResultTimer = setTimeout(() => { panel.hidden = false; }, 360);
}

function closeOpenResult() {
  clearTimeout(openResultTimer);
  const panel = $('#openResult');
  if (panel) panel.hidden = true;
  if (state.phase === 'game') animateCupTo(0);
}

function updateTurnControls() {
  const inRound = state.phase === 'game' && !state.roundOpened;
  const passiveRole = Boolean(state.players[0]?.role?.passive);
  const skillUsed = Boolean(state.players[0]?.skillUsed);
  const noRole = state.mode === 'plain' || !state.players[0]?.role;
  // 技能与开盅都必须等全体玩家摇完骰子
  $('#skillBtn').disabled = !inRound || !state.allRolled || passiveRole || skillUsed || noRole;
  // 开盅后中央键变成「结果」，点一下可以重新打开结算页
  const openBtn = $('#openBtn');
  openBtn.disabled = !(state.roundOpened || (inRound && state.allRolled));
  openBtn.textContent = state.roundOpened ? '结果' : '开';
  // 开盅后全桌任何人都能开下一局
  $('#nextRoundBtn').hidden = !state.roundOpened;
  $('#nextRoundBtn').textContent = '下一局';
}

// 只有服务端确认开盅后，才公开全场骰子
function areDiceRevealed() {
  return state.roundOpened;
}

// 统一更新自己骰子栏：数量牌 + 分档尺寸的单排骰子（4/5/6 颗自适应）
// 自己卡里的骰子点数：与中央骰盅同一份数据，图片保持正方等比
function updateSelfDiceDisplay() {
  const me = state.players[0];
  const box = $('#selfDice');
  if (!me || !box) return;
  const dice = Array.isArray(me.dice) ? me.dice : [];
  const known = state.roundOpened || state.selfRolled;
  const hidden = me.role?.id === 'BLIND' && !state.roundOpened;

  if (hidden || !known || !dice.length) {
    box.dataset.count = '0';
    box.classList.remove('picking', 'has-pick');
    box.innerHTML = `<span class="self-dice-hint">${hidden ? '已隐藏' : (known ? '无骰子' : '未摇骰')}</span>`;
    return;
  }
  box.dataset.count = String(Math.min(dice.length, 7));
  const picking = state.activeSkill === 'MAGICIAN';
  box.innerHTML = dice.map((value, idx) => {
    const cls = ['self-die'];
    if (picking) cls.push('pickable');
    if (picking && state.magicianSelfDie === idx) cls.push('picked');
    return `<span class="${cls.join(' ')}" data-self-die="${idx}">${miniDieHtml(value)}</span>`;
  }).join('');
  // 魔术师选骰：选中一颗后其余熄灭，选中的常亮
  box.classList.toggle('picking', picking);
  box.classList.toggle('has-pick', picking && state.magicianSelfDie !== null);
}

// 摇动骰盅（只做动画，骰子结果由服务端广播）
function shakeCup() {
  animateShake();
  sendAction({ type: 'roll' });
  // 摇完自动揭开一点，避免点一下只见摇动、看不到自己的骰子
  setTimeout(() => {
    if (state.phase === 'game' && !state.roundOpened && cupMotion.progress < 0.05) animateCupTo(1);
  }, 650);
}

function animateShake() {
  const el = $('#cupAnim');
  if (!el) return;
  el.classList.remove('shaking');
  void el.offsetWidth;
  el.classList.add('shaking');
  setTimeout(() => el.classList.remove('shaking'), 560);

  playShakeSound(560);

  // 骰子在托盘里跳动碰撞
  const plate = $('#dicePlate');
  if (plate) {
    plate.classList.remove('rattling');
    void plate.offsetWidth;
    plate.classList.add('rattling');
    setTimeout(() => plate.classList.remove('rattling'), 520);
  }
}

// ---------- 摇骰音效（Web Audio 合成，无需外部音频文件） ----------
let _audioCtx = null;

function getAudioCtx() {
  try {
    if (!_audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      _audioCtx = new AC();
    }
    if (_audioCtx.state === 'suspended') {
      _audioCtx.resume().catch(() => {});
    }
    return _audioCtx;
  } catch (e) {
    return null;
  }
}

function playShakeSound(duration = 560) {
  const ctx = getAudioCtx();
  if (!ctx) return;
  const now = ctx.currentTime + 0.005;
  const dur = duration / 1000;

  const master = ctx.createGain();
  master.gain.value = 0.9;
  master.connect(ctx.destination);

  // 复用一段已衰减的白噪声，作为每次碰撞的声源
  const clickLen = Math.ceil(ctx.sampleRate * 0.05);
  const clickBuf = ctx.createBuffer(1, clickLen, ctx.sampleRate);
  const cd = clickBuf.getChannelData(0);
  for (let i = 0; i < clickLen; i++) {
    cd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / clickLen, 2);
  }

  const addClick = (t, freq, q, peak, decay) => {
    const src = ctx.createBufferSource();
    src.buffer = clickBuf;
    src.playbackRate.value = 0.75 + Math.random() * 0.7;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.0025);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);

    src.connect(bp);
    bp.connect(g);
    g.connect(master);
    src.start(t, Math.random() * 0.015);
    src.stop(t + decay + 0.01);
  };

  // 连续摇动底噪：骰子在盅里翻滚摩擦的“沙沙”声
  const bedLen = Math.ceil(ctx.sampleRate * dur);
  const bedBuf = ctx.createBuffer(1, bedLen, ctx.sampleRate);
  const bd = bedBuf.getChannelData(0);
  for (let i = 0; i < bedLen; i++) bd[i] = Math.random() * 2 - 1;
  const bed = ctx.createBufferSource();
  bed.buffer = bedBuf;
  const bedBp = ctx.createBiquadFilter();
  bedBp.type = 'bandpass';
  bedBp.frequency.setValueAtTime(2200, now);
  bedBp.frequency.linearRampToValueAtTime(3600, now + dur);
  bedBp.Q.value = 0.8;
  const bedG = ctx.createGain();
  bedG.gain.setValueAtTime(0.0001, now);
  bedG.gain.linearRampToValueAtTime(0.09, now + 0.05);
  bedG.gain.setValueAtTime(0.09, now + dur * 0.72);
  bedG.gain.linearRampToValueAtTime(0.0001, now + dur);
  bed.connect(bedBp);
  bedBp.connect(bedG);
  bedG.connect(master);
  bed.start(now);
  bed.stop(now + dur + 0.02);

  // 高频清脆碰撞：骰子互撞、碰盅壁
  for (let i = 0; i < 46; i++) {
    const t = now + Math.random() * dur * 0.94;
    addClick(
      t,
      1900 + Math.random() * 3800,
      0.8 + Math.random() * 1.1,
      0.06 + Math.random() * 0.12,
      0.016 + Math.random() * 0.024
    );
  }
  // 低频落盘声：骰子砸在托盘上的闷响
  for (let i = 0; i < 10; i++) {
    const t = now + 0.04 + Math.random() * dur * 0.86;
    addClick(
      t,
      420 + Math.random() * 620,
      1.1 + Math.random() * 1.5,
      0.05 + Math.random() * 0.07,
      0.03 + Math.random() * 0.035
    );
  }
}

// ============================================================
// 骰盅开盖引擎：唯一 progress 驱动全部视觉（无“开盖/关盖”两套动画）
// ============================================================
function cupParts() {
  return {
    stage: $('#diceScene'),
    anim: $('#cupAnim'),
    cup: $('#diceCup'),
    plate: $('#dicePlate'),
    vignette: $('#boardVignette'),
    board: $('#gameBoard')
  };
}

// 自己的骰子此刻是否应该隐藏（未摇 / 盲人等）
function diceHiddenForViewer() {
  const me = state.players[0];
  return !state.roundOpened && (!state.selfRolled || me?.role?.id === 'BLIND');
}

// 盖子位移像素：18vh 为基准，同时保证抬过托盘高度
function cupLiftPx(parts) {
  const vh = window.innerHeight || 640;
  const cupWidth = parts.cup?.offsetWidth || 158;
  return Math.max(vh * CUP_MOTION.LIFT_VH / 100, cupWidth * CUP_MOTION.LIFT_MIN_RATIO);
}

// 核心：把 progress 映射成所有视觉属性（每帧只写 transform / opacity）
function renderCup() {
  const parts = cupParts();
  const p = cupMotion.progress;
  const lift = cupLiftPx(parts);
  const cameraP = smoothstep(CUP_MOTION.CAMERA_START, 1, p);
  // 推镜头后骰子组总宽不超过屏宽 82%，窄屏自动收敛倍率
  const trayWidth = document.querySelector('.dice-tray')?.offsetWidth || 210;
  const safeScale = (window.innerWidth * CUP_MOTION.CAMERA_SAFE_RATIO) / trayWidth;
  const cameraScale = Math.min(
    1 + (CUP_MOTION.CAMERA_SCALE - 1) * cameraP,
    Math.max(1, safeScale)
  );

  if (parts.anim) {
    parts.anim.style.transform =
      `translate3d(${(CUP_MOTION.SHIFT_X_PX * p).toFixed(2)}px,${(-lift * p).toFixed(2)}px,0) ` +
      `rotate(${(CUP_MOTION.ROTATE_DEG * p).toFixed(2)}deg) ` +
      `scale(${(1 + CUP_MOTION.CUP_SCALE * p).toFixed(4)})`;
    parts.anim.style.opacity = (1 - smoothstep(CUP_MOTION.CUP_FADE[0], CUP_MOTION.CUP_FADE[1], p)).toFixed(3);
    parts.anim.classList.toggle('animating', p > 0.001);
  }

  if (parts.stage) {
    parts.stage.style.transform = `translate3d(0,0,0) scale(${cameraScale.toFixed(4)})`;
    parts.stage.classList.toggle('animating', p > 0.001);
  }

  if (parts.plate) {
    const reveal = diceHiddenForViewer() ? 0 : smoothstep(CUP_MOTION.DICE_FADE[0], CUP_MOTION.DICE_FADE[1], p);
    parts.plate.style.opacity = reveal.toFixed(3);
    // 骰子整体放大：对骰盘做 2D 等比缩放（不进入 3D 变换链），保证立方体与点数不变形
    const plateScale = (0.96 + reveal * 0.04) * CUP_MOTION.DICE_SCALE;
    parts.plate.style.transform =
      `translate3d(0,${((1 - reveal) * 8).toFixed(2)}px,0) scale(${plateScale.toFixed(4)})`;
  }

  if (parts.vignette) {
    const [vFrom, vTo, vMax] = CUP_MOTION.VIGNETTE;
    parts.vignette.style.opacity = (vMax * smoothstep(vFrom, vTo, p)).toFixed(3);
  }

  if (parts.board) {
    // 边轨 0.15→0.6 淡到 0.18 并向两侧轻移；Dock 0.25→0.7 淡到 0 并下沉 20px
    const [sFrom, sTo, sMin] = CUP_MOTION.SIDE_FADE;
    const [dFrom, dTo] = CUP_MOTION.DOCK_FADE;
    const sideFade = 1 - (1 - sMin) * smoothstep(sFrom, sTo, p);
    const dockFade = 1 - smoothstep(dFrom, dTo, p);
    parts.board.style.setProperty('--side-fade', sideFade.toFixed(3));
    parts.board.style.setProperty('--dock-fade', dockFade.toFixed(3));
    parts.board.classList.toggle('side-locked', p > CUP_MOTION.SIDE_LOCK_AT);
    parts.board.classList.toggle('dock-locked', dockFade < 0.5);
  }

  if (parts.focusBar) parts.focusBar.hidden = p < 0.9 || cupMotion.dragging;
}

// Dock 实测高度写进 CSS 变量：中央舞台与提示气泡据此定位，避免被底部挡住
function syncDockHeight() {
  const dock = $('#dock');
  const board = $('#gameBoard');
  if (!dock || !board) return;
  const height = Math.round(dock.getBoundingClientRect().height);
  if (height > 0) board.style.setProperty('--dock-h', `${height}px`);
}

// 直接设置进度（不播放过渡），用于拖动中实时跟随 / 重置
function setCupProgress(value) {
  cancelCupAnimation();
  cupMotion.progress = value;
  renderCup();
}

// 取消当前自动过渡，但保留这一帧的 progress 与视觉位置
function cancelCupAnimation() {
  if (cupMotion.raf) {
    cancelAnimationFrame(cupMotion.raf);
    cupMotion.raf = 0;
  }
  if (cupMotion.settleTimer) {
    clearTimeout(cupMotion.settleTimer);
    cupMotion.settleTimer = 0;
  }
}

// 落回盅口时的 1~2px 轻震（用 translate 属性，不覆盖 inline transform）
function settleCup() {
  const parts = cupParts();
  if (parts.anim) {
    parts.anim.classList.remove('settling');
    void parts.anim.offsetWidth;
    parts.anim.classList.add('settling');
    cupMotion.settleTimer = setTimeout(() => parts.anim.classList.remove('settling'), CUP_MOTION.SETTLE_MS + 60);
  }
  if (cupMotion.progress <= 0.001) {
    cupMotion.opened = false;
    updateSelfDiceDisplay(areDiceRevealed());
    // 盅盖收回桌面时，结算页也一起收起；点中央键「结果」可以再打开
    if (state.roundOpened) showOpenResult(false);
  }
}

// 正式开盖回调：只有进度到达 0.98 才触发一次，且只做本地呈现
function fireCupOpened() {
  if (cupMotion.opened) return;
  cupMotion.opened = true;
  renderDicePlate();       // 骰子点数固定，不重新随机
  updateSelfDiceDisplay();
}

// 从当前帧平滑过渡到目标进度（0=闭合，1=完全开盖），时长随剩余距离变化
function animateCupTo(target) {
  cancelCupAnimation();
  const from = cupMotion.progress;

  if (Math.abs(from - target) < 0.001) {
    cupMotion.progress = target;
    renderCup();
    if (target >= CUP_MOTION.OPEN_FIRED_AT) fireCupOpened();
    if (target <= 0.001) settleCup();
    return;
  }

  const [openMin, openMax] = CUP_MOTION.OPEN_MS;
  const [closeMin, closeMax] = CUP_MOTION.CLOSE_MS;
  const duration = target > from
    ? openMin + (openMax - openMin) * (1 - clamp01(from))
    : closeMin + (closeMax - closeMin) * clamp01(from);

  const startedAt = performance.now();
  const step = (now) => {
    const t = clamp01((now - startedAt) / duration);
    cupMotion.progress = from + (target - from) * easeOutCubic(t);
    renderCup();
    if (cupMotion.progress >= CUP_MOTION.OPEN_FIRED_AT) fireCupOpened();
    if (t < 1) {
      cupMotion.raf = requestAnimationFrame(step);
      return;
    }
    cupMotion.raf = 0;
    cupMotion.progress = target;
    renderCup();
    if (target <= 0) settleCup();
  };
  cupMotion.raf = requestAnimationFrame(step);
}

// 最近一段时间的手指速度（px/ms，向上为负）
function cupVelocity() {
  const samples = cupMotion.samples;
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  let first = samples[0];
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    if (last.t - samples[i].t <= CUP_MOTION.VELOCITY_WINDOW) first = samples[i];
    else break;
  }
  const dt = last.t - first.t;
  return dt > 0 ? (last.y - first.y) / dt : 0;
}

// 松手判定：进度够 or 向上甩得够快 → 完成开盖，否则退回闭合
function settleFromCurrentFrame() {
  const p = cupMotion.progress;
  const velocity = cupVelocity();
  cupMotion.progress = Math.min(p, 1); // 橡皮筋部分立刻收敛
  const shouldOpen = p >= CUP_MOTION.OPEN_THRESHOLD || velocity <= CUP_MOTION.FLING_VELOCITY;
  animateCupTo(shouldOpen ? 1 : 0);
}

// 手势：按住盖子向上拖开盖，中途松手可逆退回，动画途中可再次抓住
function bindCupDrag() {
  const el = $('#diceCup');
  if (!el) return;

  const onDown = (e) => {
    if (state.phase !== 'game') return;
    if (!e.isPrimary) return;                        // 多指触控只认主指针
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    cancelCupAnimation();                            // 动画途中抓住：停在当前帧
    cupMotion.dragging = true;
    cupMotion.pointerId = e.pointerId;
    cupMotion.startY = e.clientY;
    cupMotion.startProgress = cupMotion.progress;
    cupMotion.maxMove = 0;
    cupMotion.samples = [{ t: e.timeStamp || performance.now(), y: e.clientY }];
    el.classList.add('dragging');
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
  };

  const onMove = (e) => {
    if (!cupMotion.dragging || e.pointerId !== cupMotion.pointerId) return;
    const movedUp = cupMotion.startY - e.clientY;    // 向上为正
    cupMotion.maxMove = Math.max(cupMotion.maxMove, Math.abs(movedUp));
    if (cupMotion.maxMove < CUP_MOTION.TAP_SLOP) return;

    const range = Math.max(120, (window.innerHeight || 640) * CUP_MOTION.DRAG_VH / 100);
    let next = cupMotion.startProgress + movedUp / range;
    if (next < 0) next = 0;
    if (next > 1) {
      // 超过 1 的部分走橡皮筋阻尼，最多到 RUBBER_MAX
      const over = next - 1;
      next = 1 + (CUP_MOTION.RUBBER_MAX - 1) * (1 - Math.exp(-over / CUP_MOTION.RUBBER_RATE));
    }
    cupMotion.progress = next;
    cupMotion.samples.push({ t: e.timeStamp || performance.now(), y: e.clientY });
    if (cupMotion.samples.length > 24) cupMotion.samples.shift();
    renderCup();
  };

  const finish = (e, canceled) => {
    if (!cupMotion.dragging || (e.pointerId != null && e.pointerId !== cupMotion.pointerId)) return;
    cupMotion.dragging = false;
    cupMotion.pointerId = null;
    cupMotion.lastUpAt = Date.now();
    el.classList.remove('dragging');
    try { el.releasePointerCapture(e.pointerId); } catch (_) {}

    if (!canceled && cupMotion.maxMove < CUP_MOTION.TAP_SLOP) {
      cupMotion.samples = [];
      tryShakeCupOnTap();                           // 视为点击
      return;
    }
    settleFromCurrentFrame();                        // 拖拽松手 / 手势被打断
  };

  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', (e) => finish(e, false));
  el.addEventListener('pointercancel', (e) => finish(e, true));
  el.addEventListener('lostpointercapture', (e) => finish(e, true));

  // 兜底：只派发 click 的环境（部分模拟点击）
  el.addEventListener('click', () => {
    if (Date.now() - cupMotion.lastUpAt < 350) return;
    if (state.phase !== 'game') return;
    tryShakeCupOnTap();
  });

  // 切后台 / 失焦：按松手规则收敛，绝不卡在半开
  const interrupt = () => {
    if (!cupMotion.dragging) return;
    cupMotion.dragging = false;
    cupMotion.pointerId = null;
    el.classList.remove('dragging');
    settleFromCurrentFrame();
  };
  window.addEventListener('blur', interrupt);
  document.addEventListener('visibilitychange', () => { if (document.hidden) interrupt(); });
  window.addEventListener('pagehide', cancelCupAnimation);
}

// 轻点骰盅：未摇先摇骰；已经摇过就开盖；开着就盖回
function tryShakeCupOnTap() {
  if (state.phase !== 'game') return;
  if (cupMotion.progress > 0.05) { animateCupTo(0); return; }
  const canRoll = !state.roundOpened && !state.selfRolled;
  if (!canRoll) {
    animateCupTo(1);
    return;
  }
  cupMotion.progress = 0;
  renderCup();
  shakeCup();
}

// 结算揭盅：进度驱动完全开盖，骰子点数不重新随机
function revealCurrentRoll() {
  state.roundOpened = true;
  const plate = $('#dicePlate');
  if (plate) {
    plate.classList.remove('rattling');
    renderDicePlate();
  }
  animateCupTo(1);
  updateSelfDiceDisplay(true);
}

// 新一局 / 退出房间：进度归零并清掉所有标记
function resetCupMotion() {
  cancelCupAnimation();
  cupMotion.dragging = false;
  cupMotion.pointerId = null;
  cupMotion.progress = 0;
  cupMotion.maxMove = 0;
  cupMotion.samples = [];
  cupMotion.opened = false;
  renderCup();
}

// 更新状态提示与结算文字
function updateBidStatus() {
  if (state.phase !== 'game') return;
  if (state.roundOpened) {
    // 规则调整后开盅只亮骰、不结算输赢
    const opener = state.openedByName ? `${state.openedByName} 点开，` : '';
    const hint = `本局已开盅：${opener}全场骰子已亮出，点「结果」重看结算页`;
    $('#bidStatus').textContent = hint;
    $('#boardStat').textContent = hint;
    return;
  }

  const rolled = state.players.filter(player => player.rolled).length;
  const total = state.players.length;
  const plain = state.mode === 'plain';
  let hint;
  if (!state.selfRolled) {
    hint = '点击骰盅摇骰（每位玩家各摇一次）';
  } else if (state.allRolled) {
    hint = plain ? '全体已摇完：点「开」亮出全场骰子' : '全体已摇完：可发动技能，或点「开」亮出全场骰子';
  } else {
    hint = plain
      ? `已摇 ${rolled}/${total}：等全体玩家摇完再开盅`
      : `已摇 ${rolled}/${total}：等全体玩家摇完再发动技能或开盅`;
  }
  $('#bidStatus').textContent = hint;
  $('#boardStat').textContent = hint;
}

// ---------- 房间与实时同步 ----------
async function createRoomRequest(name) {
  if (state.joining) return;
  state.joining = true;
  setRoomTip('正在开房…');
  try {
    const data = await api(API_ROOT, { method: 'POST', body: { name, roleId: state.role?.id } });
    enterRoom(data);
  } catch (error) {
    setRoomTip(error.message);
  } finally {
    state.joining = false;
  }
}

async function joinRoom(code, name) {
  if (state.joining) return;
  state.joining = true;
  setRoomTip('正在进入房间…');
  try {
    const data = await api(`${API_ROOT}/${code}/join`, {
      method: 'POST',
      body: { name, roleId: state.role?.id }
    });
    enterRoom(data);
  } catch (error) {
    setRoomTip(error.message);
  } finally {
    state.joining = false;
  }
}

function enterRoom(data) {
  state.roomId = data.code;
  state.myId = data.playerId;
  state.token = data.token;
  state.lastNoticeId = 0;
  state.lastSelfResult = '';
  writeSession();
  $('#roomDisplay').textContent = data.code;
  $('#roomShare').hidden = false;
  history.replaceState({}, '', `${location.pathname}?room=${data.code}`);
  setRoomTip(data.rejoin
    ? '已回到你原来的座位，角色和对局进度都还在。'
    : '把房间号或邀请链接发给朋友，人到齐后所有人点准备。');
  connectEvents();
  applySnapshot(data.snapshot);
}

// 刷新页面后自动回到原来的房间
async function restoreSession() {
  const saved = readSession();
  if (!saved || !saved.code) return;
  // 打开的是别人的邀请链接时，优先进入链接里的房间，而不是回到上次的房间
  const linked = new URLSearchParams(location.search).get('room');
  if (linked && linked !== saved.code) return;
  state.roomId = saved.code;
  state.myId = saved.playerId;
  state.token = saved.token;
  try {
    const data = await api(`${API_ROOT}/${saved.code}/join`, {
      method: 'POST',
      body: { playerId: saved.playerId, token: saved.token }
    });
    enterRoom(data);
    setRoomTip('已回到上次的房间。');
  } catch (_) {
    clearSession();
    state.roomId = null;
    state.myId = null;
    state.token = null;
    $('#roomInput').value = saved.code || '';
    setRoomTip('上次的房间已失效，可以重新开房或加入。');
  }
}

function connectEvents() {
  closeEvents();
  if (!state.roomId || !state.token) return;
  const url = `${API_ROOT}/${state.roomId}/events?playerId=${encodeURIComponent(state.myId)}&token=${encodeURIComponent(state.token)}`;
  const source = new EventSource(url);
  state.eventSource = source;
  source.addEventListener('snapshot', event => {
    try { applySnapshot(JSON.parse(event.data)); } catch (_) { /* 忽略坏消息 */ }
  });
  source.onopen = () => { state.netStatus = 'online'; };
  source.onerror = () => {
    state.netStatus = 'offline';
    // 浏览器放弃重连时退回轮询，保证手机切后台回来还能恢复
    if (source.readyState === EventSource.CLOSED) startPolling();
  };
}

function closeEvents() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startPolling() {
  if (state.pollTimer || !state.roomId) return;
  state.pollTimer = setInterval(async () => {
    try {
      const data = await api(`${API_ROOT}/${state.roomId}?playerId=${encodeURIComponent(state.myId)}&token=${encodeURIComponent(state.token)}`);
      if (data.snapshot) applySnapshot(data.snapshot);
    } catch (_) { /* 下一轮再试 */ }
  }, 2500);
}

async function postReady(ready) {
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/ready`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, ready }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
  } catch (error) {
    setRoomTip(error.message);
  }
}

async function requestStart() {
  if (!state.isHost) return setRoomTip('只有房主可以开始对局。');
  if (!state.roomId) return setRoomTip('先加入一个房间。');
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/start`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
  } catch (error) {
    setRoomTip(error.message);
  }
}

async function setMyRole(roleId) {
  if (!state.roomId) return;
  if (state.mode === 'plain') return setRoomTip('当前是不带角色玩法，不能选择角色。');
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/role`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, roleId }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
  } catch (error) {
    setRoomTip(error.message);
    setStatus(error.message);
    state.role = state.players[0]?.role || null;
    syncLobbyAvatar();
    syncRoleCardSelection();
    renderDeckInfo();
  }
}

async function sendAction(payload) {
  if (!state.roomId || !state.token) return;
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/action`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, ...payload }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
  } catch (error) {
    setStatus(error.message);
    updateTurnControls();
  }
}

async function leaveRoom() {
  const code = state.roomId;
  if (code && state.token) {
    try {
      await api(`${API_ROOT}/${code}/leave`, {
        method: 'POST',
        body: { playerId: state.myId, token: state.token }
      });
    } catch (_) { /* 服务端可能已经清掉房间 */ }
  }
  closeEvents();
  clearSession();
  resetLocalRoom();
  $('#gameScreen').classList.remove('active');
  $('#setupScreen').hidden = false;
  $('#roomDisplay').textContent = '------';
  syncRoomChrome();
  history.replaceState({}, '', location.pathname);
  setRoomTip('已退出房间，可以重新开房或加入。');
}

function resetLocalRoom() {
  Object.assign(state, {
    roomId: null,
    myId: null,
    token: null,
    role: null,
    mode: 'role',
    modePending: false,
    rotateEvery: 5,
    rotatePending: false,
    players: [],
    snapshot: null,
    isHost: false,
    turnPlayerId: null,
    bid: null,
    roundOpened: false,
    openedBy: null,
    openedByName: '',
    phase: 'lobby',
    round: 1,
    settlement: null,
    activeSkill: null,
    magicianSelfDie: null,
    allRolled: false,
    skillUses: {},
    peekedPlayerId: null,
    peekedFace: null,
    lastNoticeId: 0,
    lastSelfResult: '',
    selfRolled: false,
    diceLayout: null,
    seatRequests: [],
    seatPromptId: 0,
    lastSeatRequest: null
  });
  resetCupMotion();
  showOpenResult(false);
  hideSeatSwapPrompt();
  updateSeats();
  updatePlayerStatus();
  toggleDeck(false);
  syncRoleCardSelection();
  syncModeControls();
}

// 应用服务端快照：所有页面状态都以这里为准
function applySnapshot(snapshot) {
  if (!snapshot) return;
  const prevPhase = state.phase;
  const prevRound = state.round;
  const wasOpened = state.roundOpened;

  state.snapshot = snapshot;
  state.roomId = snapshot.code;
  state.myId = snapshot.selfId;
  state.isHost = snapshot.hostId === snapshot.selfId;
  state.mode = snapshot.mode === 'plain' ? 'plain' : 'role';
  state.rotateEvery = Math.max(1, Number(snapshot.rotateEvery) || 5);
  syncRoomChrome();
  state.phase = snapshot.status === 'playing' ? 'game' : 'lobby';
  state.round = snapshot.round;
  state.bid = snapshot.bid;
  state.turnPlayerId = snapshot.turnPlayerId;
  state.allRolled = Boolean(snapshot.allRolled);
  state.roundOpened = Boolean(snapshot.opened);
  state.openedBy = snapshot.openedBy || null;
  state.openedByName = snapshot.openedByName || '';
  state.settlement = snapshot.settlement || [];
  state.seatRequests = Array.isArray(snapshot.seatRequests) ? snapshot.seatRequests : [];
  const plain = state.mode === 'plain';
  state.players = snapshot.players.map(player => {
    const role = plain ? null : (ROLES.find(item => item.id === player.roleId) || null);
    return {
      ...player,
      role,
      icon: role?.icon || '🎲',
      dice: player.dice || [],
      diceCount: typeof player.diceCount === 'number'
        ? player.diceCount
        : (player.dice ? player.dice.length : 0)
    };
  });

  const me = state.players[0];
  if (me) {
    state.role = plain ? null : (me.role || null);
    state.current = state.players.findIndex(player => player.id === state.turnPlayerId);
    state.selfRolled = Boolean(snapshot.selfRolled);
    state.peekedPlayerId = snapshot.selfPeek?.targetId || null;
    state.peekedFace = snapshot.selfPeek?.face || null;
    state.skillUses = {};
    if (me.role && me.skillUsed) state.skillUses[me.role.id] = true;
  }
  syncModeControls();

  if (state.phase === 'lobby') {
    $('#gameScreen').classList.remove('active');
    $('#setupScreen').hidden = false;
    $('#roomDisplay').textContent = snapshot.code;
    $('#roomShare').hidden = false;
    updateSeats();
    updatePlayerStatus();
    updateLobbyControls();
    syncRoleCardSelection();
    syncModeControls();
    syncSeatSwapPrompt();
    syncSeatSwapTip(me);
  } else {
    $('#setupScreen').hidden = true;
    $('#gameScreen').classList.add('active');
    $('#roomShare').hidden = true;
    hideSeatSwapPrompt();
    state.lastSeatRequest = null;

    const newRound = prevPhase !== 'game' || prevRound !== snapshot.round;
    if (newRound) {
      if (state.activeSkill) exitTargetingMode();
      state.magicianSelfDie = null;
      state.activeSkill = null;
      resetCupMotion();
      state.diceLayout = null;
      state.lastSelfResult = '';
      hideRoleInfo();
      showOpenResult(false);
      const openerEl = $('#openResultOpener');
      if (openerEl) {
        openerEl.hidden = true;
        openerEl.textContent = '';
      }
      $('#gameBoard').classList.remove('targeting');
      document.querySelectorAll('.player-tile').forEach(tile => tile.classList.remove('targetable', 'skill-targeted'));
    }

    $('#roundLabel').textContent = `第 ${snapshot.round} 局`;
    syncPlayerRoleDisplays();
    $('#currentName').textContent = me?.name || '我';
    renderGamePlayers();
    renderDicePlate();
    updateSelfDiceDisplay();
    updateTurnControls();
    updateBidStatus();
    syncDockHeight();

    if (state.roundOpened && (!wasOpened || newRound)) {
      revealCurrentRoll();
      showOpenResult(true);
    }
    if (!state.roundOpened) $('#nextRoundBtn').hidden = true;
  }

  // 技能与系统提示：所有人看公告，技能结果只给自己看
  if (snapshot.notice && snapshot.notice.id > state.lastNoticeId) {
    state.lastNoticeId = snapshot.notice.id;
    showSkillNotice(snapshot.notice.text);
  }
  if (snapshot.selfResult && snapshot.selfResult !== state.lastSelfResult) {
    state.lastSelfResult = snapshot.selfResult;
    showSkillNotice(snapshot.selfResult, 6500);
  }
}

// 更新座位显示：按人数对称落座（空位交给下方状态条提示，桌面上只放真人）
function updateSeats() {
  const container = $('#playerSeats');
  container.innerHTML = '';
  const max = state.snapshot?.maxPlayers || GameCore.MAX_PLAYERS;
  const plan = SEAT_PLAN[state.players.length] || SEAT_PLAN[max];
  const inLobby = state.phase === 'lobby';
  const outgoing = new Set(state.seatRequests.filter(item => item.fromId === state.myId).map(item => item.toId));
  const incoming = new Set(state.seatRequests.filter(item => item.toId === state.myId).map(item => item.fromId));

  state.players.forEach(player => {
    const pos = SEAT_RING[plan[player.seat] ?? plan[0]] || SEAT_RING[0];
    const isSelf = player.id === state.myId;
    const asksMe = incoming.has(player.id);
    const pending = outgoing.has(player.id);
    const seatEl = document.createElement('button');
    seatEl.type = 'button';
    const classes = ['seat', 'occupied'];
    if (player.host) classes.push('host');
    if (inLobby && !isSelf) classes.push('swappable');
    if (pending) classes.push('swap-pending');
    if (asksMe) classes.push('swap-asking');
    seatEl.className = classes.join(' ');
    seatEl.title = `${player.name}${isSelf ? '（我）' : ''}${player.ready ? ' · 已准备' : ''}`
      + `${asksMe ? ' · 想和你交换座位' : ''}${pending ? ' · 等待对方确认交换' : ''}`
      + `${inLobby && !isSelf && !asksMe && !pending ? ' · 点击交换座位' : ''}`;
    seatEl.style.left = `${pos.x}%`;
    seatEl.style.top = `${pos.y}%`;

    const role = player.role;
    const art = role?.avatar || role?.img;
    const avatar = art
      ? `<img src="${art}" alt="${player.name || ''}">`
      : `<span class="avatar-question">${state.mode === 'plain' ? '🎲' : '?'}</span>`;
    const tag = asksMe
      ? '<span class="seat-swap-tag ask">待你确认</span>'
      : (pending ? '<span class="seat-swap-tag">待确认</span>' : '');
    seatEl.innerHTML = `<span class="seat-avatar">${avatar}</span>
      <span class="seat-label ${isSelf ? 'self' : ''}">${player.name}</span>${tag}`;
    seatEl.addEventListener('click', () => {
      if (!inLobby) return;
      if (asksMe) {
        const request = state.seatRequests.find(item => item.toId === state.myId && item.fromId === player.id);
        if (request) openSeatSwapPrompt(request);
        return;
      }
      if (isSelf) return;
      requestSeatSwap(player.id);
    });
    container.appendChild(seatEl);
  });
}

// 更新席位栏：一列竖排，空位同样占一格，一眼看出还能来几个人
function updatePlayerStatus() {
  const container = $('#playerStatus');
  const max = state.snapshot?.maxPlayers || GameCore.MAX_PLAYERS;
  const items = [];
  for (let seat = 0; seat < max; seat += 1) {
    const p = state.players.find(player => player.seat === seat);
    if (!p) {
      items.push('<div class="status-item empty"><span class="status-plus">+</span><span class="status-hint">等待加入</span></div>');
      continue;
    }
    const role = p.role;
    const roleLabel = role ? role.name : (state.mode === 'plain' ? '' : '待选角色');
    const art = role?.avatar || role?.img;
    const avatar = art
      ? `<img src="${art}" alt="${p.name}" draggable="false">`
      : `<span class="avatar-question">${state.mode === 'plain' ? '🎲' : '?'}</span>`;
    const badge = p.host
      ? '房主'
      : (p.connected === false ? '离线' : (p.ready ? '已准备' : '未准备'));
    const isSelf = p.id === state.myId;
    const cls = ['status-item'];
    if (p.ready) cls.push('ready');
    if (p.connected === false) cls.push('offline');
    if (isSelf) cls.push('self');
    if (state.phase === 'lobby' && !isSelf && p.connected !== false) cls.push('swappable');
    const title = `${p.name}${isSelf ? '（我）' : ''}${roleLabel ? ' · ' + roleLabel : ''} · ${badge}`
      + `${state.phase === 'lobby' && !isSelf && p.connected !== false ? ' · 点击交换座位' : ''}`;
    items.push(`
      <div class="${cls.join(' ')}" data-player-id="${p.id}" title="${title}">
        <span class="status-avatar">${avatar}</span>
        <span class="status-text">
          <b class="status-name">${p.host ? '★' : ''}${p.name}</b>
          ${roleLabel ? `<small class="status-role">${roleLabel}</small>` : ''}
        </span>
      </div>`);
  }
  container.innerHTML = items.join('');
}

// ---------- 座位交换：大厅里点击其他玩家发起申请，对方确认后互换座位 ----------
async function requestSeatSwap(targetId) {
  if (!state.roomId) return setRoomTip('先加入房间再交换座位。');
  if (state.phase !== 'lobby') return setRoomTip('对局开始后不能交换座位。');
  if (targetId === state.myId) return;
  const target = state.players.find(player => player.id === targetId);
  if (!target) return;
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/seat-swap`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, targetId }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
    setRoomTip(data.cancelled
      ? '已取消座位交换申请。'
      : `已向 ${target.name} 发出座位交换申请，等待对方确认。`);
  } catch (error) {
    setRoomTip(error.message);
  }
}

async function respondSeatSwap(accept) {
  const request = state.seatRequests.find(item => item.id === state.seatPromptId)
    || state.seatRequests.find(item => item.toId === state.myId);
  if (!request || !state.roomId) return hideSeatSwapPrompt();
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/seat-swap/respond`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token, requestId: request.id, accept: Boolean(accept) }
    });
    hideSeatSwapPrompt();
    if (data.snapshot) applySnapshot(data.snapshot);
    setRoomTip(accept ? '已同意交换座位。' : '已拒绝这次座位交换。');
  } catch (error) {
    hideSeatSwapPrompt();
    setRoomTip(error.message);
  }
}

// 有人向我发起交换申请时自动弹出确认框；关闭后不会反复弹，点对方座位可重新打开
function syncSeatSwapPrompt() {
  if (state.phase !== 'lobby') return hideSeatSwapPrompt();
  const request = state.seatRequests.find(item => item.toId === state.myId);
  if (!request) return hideSeatSwapPrompt();
  if (state.seatPromptId === request.id) return;
  openSeatSwapPrompt(request);
}

function openSeatSwapPrompt(request) {
  const from = state.players.find(player => player.id === request.fromId);
  state.seatPromptId = request.id;
  $('#seatSwapText').textContent = `${from ? from.name : '有玩家'} 想和你交换座位，同意后会按新座位顺序落座。`;
  $('#seatSwapModal').hidden = false;
}

function hideSeatSwapPrompt() {
  state.seatPromptId = 0;
  const modal = $('#seatSwapModal');
  if (modal) modal.hidden = true;
}

// 申请结束后的提示：座位被互换说明对方同意了，否则视为未生效
function syncSeatSwapTip(me) {
  const pending = state.seatRequests.find(item => item.fromId === state.myId);
  const prev = state.lastSeatRequest;
  if (prev && !pending) {
    const target = state.players.find(player => player.id === prev.targetId);
    if (target && target.seat === prev.selfSeat) {
      setRoomTip(`已与 ${target.name} 完成座位交换。`);
    } else {
      setRoomTip('这次座位交换没有生效。');
    }
  }
  state.lastSeatRequest = (pending && me) ? { targetId: pending.toId, selfSeat: me.seat } : null;
}

// 大厅角色卡高亮：以服务端快照为准
function syncRoleCardSelection() {
  const roleId = state.role?.id;
  document.querySelectorAll('#roleCards .role-card[data-role]').forEach(card => {
    card.classList.toggle('selected', Boolean(roleId) && card.dataset.role === roleId);
  });
  renderDeckInfo();
}

// 大厅按钮与提示：只有房主且全员准备才能开始
function updateLobbyControls() {
  const me = state.players[0];
  const min = state.snapshot?.minPlayers || GameCore.MIN_PLAYERS;
  const max = state.snapshot?.maxPlayers || GameCore.MAX_PLAYERS;
  const allReady = state.players.length >= min && state.players.every(player => player.ready);

  const startBtn = $('#startBtn');
  startBtn.disabled = !(state.isHost && allReady);
  startBtn.textContent = state.isHost ? '开始对局' : '等待房主开始';

  const readyBtn = $('#readyBtn');
  readyBtn.textContent = me?.ready ? '取消准备' : '准备';
  readyBtn.classList.toggle('ready', Boolean(me?.ready));

  const hint = $('#tableHint');
  if (!state.roomId) {
    startBtn.disabled = true;
    startBtn.textContent = '开始对局';
    hint.textContent = '创建或加入房间后开始';
    hint.classList.remove('ok');
    return;
  }
  const myRequest = state.seatRequests.find(item => item.fromId === state.myId);
  if (myRequest) {
    const target = state.players.find(player => player.id === myRequest.toId);
    hint.textContent = `已向 ${target ? target.name : '对方'} 申请交换座位，等待确认`;
    hint.classList.remove('ok');
    return;
  }
  if (allReady) {
    hint.textContent = '全部就绪，房主可以开始了';
    hint.classList.add('ok');
  } else {
    hint.textContent = `已有 ${state.players.length}/${max} 人，至少 ${min} 人全部准备后开局`;
    hint.classList.remove('ok');
  }
}

async function startNextRound() {
  if (!state.roundOpened) return setStatus('先完成本局开盅结算');
  const btn = $('#nextRoundBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = '发牌中…';
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/next-round`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
    // 点完自动收起结算页，回到台面开始新一局
    showOpenResult(false);
  } catch (error) {
    setStatus(error.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '下一局';
  }
}

function syncPlayerRoleDisplays() {
  const me = state.players[0];
  if (me) {
    const role = me.role || null;
    const avatar = $('#selfAvatar');
    if (avatar) {
      avatar.src = role ? (role.avatar || role.img) : 'assets/dice-cup.svg';
      avatar.title = role ? '点击查看我的技能详情' : '';
    }
    const selfBadge = $('.self-badge');
    if (selfBadge) selfBadge.classList.toggle('has-role', Boolean(role));
    const roleEl = $('#currentRole');
    if (roleEl) {
      roleEl.hidden = !role;
      roleEl.textContent = role ? role.name : '';
    }
    const skillBtn = $('#skillBtn');
    if (skillBtn) {
      skillBtn.hidden = !role;
      skillBtn.textContent = skillButtonLabel(role ? role.id : null);
      skillBtn.dataset.mark = role ? (role.mark || '技') : '骰';
    }
  }
  updateSeats();
}

// 开始游戏由房主在服务端触发，客户端只负责渲染快照

// 渲染四名对手到：顶部 2、左 1、右 1
// 点击头像查看角色技能：展示头像特写、角色名与技能效果
function showRoleInfo(player) {
  const role = player?.role;
  if (!role) return;
  const avatar = $('#roleInfoAvatar');
  avatar.innerHTML = (role.avatar || role.img)
    ? `<img src="${role.avatar || role.img}" alt="${role.name}">`
    : `<span>${role.icon || '🎲'}</span>`;
  $('#roleInfoName').textContent = player.name;
  $('#roleInfoRole').textContent = `${role.name} · ${role.title || role.ability || ''}`;
  $('#roleInfoAbility').textContent = role.ability || role.name;
  $('#roleInfoEffect').textContent = role.effect || '';
  let status;
  if (role.passive) status = '被动技能，无需发动';
  else if (player.skillUsed) status = '本局技能已发动';
  else if (state.allRolled) status = '本局技能可发动';
  else status = '全体玩家摇完骰子后可发动';
  $('#roleInfoStatus').textContent = status;
  $('#roleInfo').hidden = false;
}

function hideRoleInfo() {
  $('#roleInfo').hidden = true;
}

// 对手渲染：左右边轨固定槽位胶囊（左列优先占位，加入/离开只增减对应槽位）
function renderGamePlayers() {
  const others = state.players.slice(1);
  const leftCount = Math.ceil(others.length / 2);
  const left = others.slice(0, leftCount);
  const right = others.slice(leftCount);

  const capsule = (p, index, side) => {
    const role = p.role || null;
    const roleName = role ? role.name : '';
    const isTurn = !state.roundOpened && !p.rolled;
    const dice = p.dice || [];
    const diceCount = typeof p.diceCount === 'number' ? p.diceCount : dice.length;
    const peekFace = state.peekedPlayerId === p.id ? state.peekedFace : 0;
    const score = typeof p.score === 'number' ? p.score : 0;
    const badge = role ? (role.mark || role.icon || '') : '';
    const art = role?.avatar || role?.img;
    const top = (SIDE_SLOTS[side][index] ?? SIDE_SLOTS[side][0]) * 100;
    return `
      <button type="button" class="player-tile seat-capsule ${isTurn ? 'turn' : ''}"
        data-player-id="${p.id}" style="top:${top}%"
        title="${p.name}${roleName ? ' · ' + roleName : ''}${role?.effect ? '：' + role.effect : ''}">
        <span class="cap-avatar">
          ${art
            ? `<img src="${art}" alt="${p.name}">`
            : `<span class="avatar-question">${state.mode === 'plain' ? '🎲' : '?'}</span>`}
          ${badge ? `<i class="cap-badge">${badge}</i>` : ''}
          ${score < 0 ? `<i class="cap-score">${score}</i>` : ''}
        </span>
        <span class="cap-info">
          <span class="cap-name">${p.name}</span>
          <span class="cap-dice"><i class="cap-die-icon"></i>×${diceCount}</span>
        </span>
        ${peekFace ? `<span class="peek-hint">窥·${peekFace}点</span>` : ''}
      </button>`;
  };

  $('#sideLeft').innerHTML = left.map((p, i) => capsule(p, i, 'left')).join('');
  $('#sideRight').innerHTML = right.map((p, i) => capsule(p, i, 'right')).join('');
}
// 托盘内使用留足间距的交错落点，随机朝向但不允许骰子互相压住
function simulateDiceSettle(count) {
  const tray = document.querySelector('.dice-tray');
  const w = (tray && tray.clientWidth) || 150;
  const h = (tray && tray.clientHeight) || 42;
  const isBlind = state.players[0]?.role?.id === 'BLIND';
  const slots = count > 6
    ? [
        { x: -66, y: -1 }, { x: -44, y: 1 }, { x: -22, y: -1 }, { x: 0, y: 1 },
        { x: 22, y: -1 }, { x: 44, y: 1 }, { x: 66, y: -1 }
      ]
    : (isBlind && count > 5)
      ? [
          { x: -62, y: -1 }, { x: -37.2, y: 1 }, { x: -12.4, y: 0 },
          { x: 12.4, y: 1 }, { x: 37.2, y: -1 }, { x: 62, y: 0 }
        ]
      : [
          { x: -53, y: -1 }, { x: -26.5, y: 1 }, { x: 0, y: 0 },
          { x: 26.5, y: 1 }, { x: 53, y: -1 }
        ];
  const maxSpan = count > 6 ? 66 : (isBlind ? 62 : 53);
  const margin = count > 6 ? 11 : (isBlind ? 12 : 14);
  const scaleX = Math.min(1, (w * 0.5 - margin) / maxSpan);
  const scaleY = Math.min(1, (h * 0.5 - 8) / 1);

  return Array.from({ length: count }, (_, index) => {
    const slot = slots[index % slots.length];
    return {
      x: slot.x * scaleX,
      y: slot.y * scaleY,
      angle: Math.random() * 360
    };
  });
}

// 渲染托盘里的 3D 骰子：未摇骰为空，盲者开盅前为空，不再用假点数填充
function renderDicePlate() {
  const me = state.players[0];
  const canSeeDice = state.roundOpened || (state.selfRolled && me?.role?.id !== 'BLIND');
  const dice = canSeeDice && Array.isArray(me?.dice) ? me.dice : [];
  const plate = $('#dicePlate');
  if (!dice.length) {
    if (plate) plate.innerHTML = '';
    state.diceLayout = null;
    return;
  }
  const tray = document.querySelector('.dice-tray');
  const w = (tray && tray.clientWidth) || 150;
  const h = (tray && tray.clientHeight) || 42;

  let layout = state.diceLayout;
  if (!layout || layout.length !== dice.length || layout._w !== w || layout._h !== h) {
    layout = simulateDiceSettle(dice.length);
    layout._w = w;
    layout._h = h;
    state.diceLayout = layout;
  }

  // 单个面的点数点阵；一、四点红，二、三、五、六点蓝
  const faceHtml = (value, cls) => {
    const on = DIE_DOTS[value] || DIE_DOTS[1];
    let cells = '';
    for (let i = 0; i < 9; i++) cells += `<i class="${on.includes(i) ? 'on' : 'dot'}"></i>`;
    const pipColor = (value === 1 || value === 4) ? 'pip-red' : 'pip-blue';
    return `<span class="die-face ${cls} ${pipColor} face-${value}">${cells}</span>`;
  };

  const shadows = [];
  const cubes = dice.map((value, idx) => {
    const pos = layout[idx] || { x: 0, y: 0, angle: 0 };
    const left = (w / 2 + pos.x).toFixed(1);
    const top = (h / 2 + pos.y).toFixed(1);
    const angle = pos.angle.toFixed(1);

    // 立方体六面：顶面=本次点数，底面=对面(7-点数)，侧面两两相对
    const opp = 7 - value;
    const rest = [1, 2, 3, 4, 5, 6].filter(v => v !== value && v !== opp);
    const front = rest[(idx + value) % rest.length];
    const back = 7 - front;
    const right = rest.find(v => v !== front && v !== back) || rest[0];
    const leftFace = 7 - right;

    shadows.push(`<i class="die-shadow" style="left:${(w / 2 + pos.x + 1.5).toFixed(1)}px;top:${(h / 2 + pos.y + 5).toFixed(1)}px;--rot:${angle}deg"></i>`);

    return `<div class="die" data-die-index="${idx}" style="left:${left}px;top:${top}px;--rot:${angle}deg;--i:${idx}">
      ${faceHtml(value, 'top')}
      ${faceHtml(opp, 'bottom')}
      ${faceHtml(front, 'front')}
      ${faceHtml(back, 'back')}
      ${faceHtml(right, 'right')}
      ${faceHtml(leftFace, 'left')}
    </div>`;
  }).join('');

  plate.innerHTML = shadows.join('') + cubes;
}

// 启动
init();
