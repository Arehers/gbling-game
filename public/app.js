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
// 交互式骰盅：拖动参数
const CUP_LIFT_PX = 112;       // 完全揭开时骰盅上移像素
const CUP_DRAG_RANGE = 150;    // 拖动多少像素对应完全揭开
const CUP_TAP_THRESHOLD = 8;   // 位移小于此值视为点击（摇骰）
const state = {
  roomId: null,
  myId: null,
  token: null,
  role: null,
  players: [],
  current: 0,
  round: 1,
  bid: null,
  bidCount: 1,
  bidFace: 6,
  zhai: false,
  phase: 'lobby',
  diceLayout: null,
  cupLift: 0,
  skillUses: {},
  peekedPlayerId: null,
  peekedFace: null,
  roundOpened: false,
  turnEnded: false,
  activeSkill: null,
  openTargeting: false,
  openMode: null,
  openTargets: [],
  openClaims: {},
  settlement: null,
  flightToken: 0,
  shakesThisRound: 0,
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

// 座位位置 (百分比)
const SEATS = [
  { x: 50, y: 5 },   // 顶部（房主）
  { x: 85, y: 25 },  // 右上
  { x: 85, y: 65 },  // 右下
  { x: 50, y: 90 },  // 底部
  { x: 15, y: 65 },  // 左下
  { x: 15, y: 25 }   // 左上
];

// 初始化
function init() {
  renderRoleCards();
  bindEvents();
  updateSeats();
  const roomParam = new URLSearchParams(location.search).get('room');
  if (roomParam) {
    $('#roomInput').value = String(roomParam).replace(/\D/g, '').slice(0, 6);
    setRoomTip('已带入房间号，填好昵称后点“进入”。');
  }
  restoreSession();
}

// 左侧选角展示完整人物卡（头像只在座位/玩家状态等处使用）
function renderRoleCards() {
  const container = $('#roleCards');
  container.innerHTML = ROLES.map(role => `
    <button class="role-card role-card-human has-art" data-role="${role.id}" title="${role.name} · ${role.ability}">
      <img class="role-art" src="${role.img}" alt="${role.name}" draggable="false">
      <span class="role-name">${role.name}</span>
      <span class="role-ability">${role.ability}</span>
      <span class="role-effect">${role.effect}</span>
    </button>
  `).join('');

  container.querySelectorAll('.role-card[data-role]').forEach(card => {
    card.addEventListener('click', () => {
      container.querySelectorAll('.role-card').forEach(item => item.classList.remove('selected'));
      card.classList.add('selected');
      state.role = ROLES.find(role => role.id === card.dataset.role);
      syncLobbyAvatar();
      if (state.roomId) setMyRole(card.dataset.role);
    });
  });

  state.role = null;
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

  // 准备按钮
  $('#readyBtn').addEventListener('click', () => {
    if (!state.roomId) return setRoomTip('先加入一个房间。');
    const me = state.players[0];
    if (!me) return;
    postReady(!me.ready);
  });

  // 开始按钮（仅房主）
  $('#startBtn').addEventListener('click', requestStart);

  // 退出房间
  $('#exitBtn').addEventListener('click', () => {
    if (state.phase === 'game' && !window.confirm('退出会让本局重置，确定要退出吗？')) return;
    leaveRoom();
  });

  // 喊数：个数
  $('#bidMinus').addEventListener('click', () => {
    if (!canActThisTurn()) return;
    const nextCount = Math.max(1, state.bidCount - 1);
    if (!validateEchoBid(nextCount, state.bidFace)) return;
    state.bidCount = nextCount;
    $('#bidCount').textContent = state.bidCount;
    updateBidStatus();
  });
  $('#bidPlus').addEventListener('click', () => {
    if (!canActThisTurn()) return;
    const nextCount = Math.min(30, state.bidCount + 1);
    if (!validateEchoBid(nextCount, state.bidFace)) return;
    state.bidCount = nextCount;
    $('#bidCount').textContent = state.bidCount;
    updateBidStatus();
  });

  // 喊数：点数
  $('#faceMinus').addEventListener('click', () => {
    if (!canActThisTurn()) return;
    const nextFace = Math.max(1, state.bidFace - 1);
    if (!validateEchoBid(state.bidCount, nextFace)) return;
    state.bidFace = nextFace;
    $('#bidFace').textContent = state.bidFace;
    updateBidStatus();
  });
  $('#facePlus').addEventListener('click', () => {
    if (!canActThisTurn()) return;
    const nextFace = Math.min(6, state.bidFace + 1);
    if (!validateEchoBid(state.bidCount, nextFace)) return;
    state.bidFace = nextFace;
    $('#bidFace').textContent = state.bidFace;
    updateBidStatus();
  });

  // 斋：1 点不作万能，只按本来点数算
  $('#zhaiBtn').addEventListener('click', () => {
    if (!canActThisTurn()) return;
    state.zhai = !state.zhai;
    $('#zhaiBtn').classList.toggle('on', state.zhai);
    updateBidStatus();
  });

  // 技能：只允许在轮到本人、未交棒且未开盅时使用
  $('#skillBtn').addEventListener('click', () => {
    // 指向技能选人阶段：再次点击取消选择
    if (state.activeSkill) { exitTargetingMode(); setStatus('已取消技能目标选择'); return; }
    if (!canActThisTurn()) return;
    activateRoleSkill();
  });

  // 点击闪烁的玩家头像：技能选人 或 开盅选人
  $('#gameBoard').addEventListener('click', (e) => {
    const tile = e.target.closest('.player-tile[data-player-id]');
    if (!tile) return;
    const target = state.players.find(p => p.id === tile.dataset.playerId);
    if (!target) return;
    if (state.activeSkill && tile.classList.contains('targetable')) return resolveTargetedSkill(state.activeSkill, target);
    if (state.openTargeting) {
      // 多开模式：点击头像切换选中
      if (state.openMode === 'multi') return toggleMultiTarget(target, tile);
      if (tile.classList.contains('targetable')) return chooseOpenTarget(target, tile);
    }
  });

  $('#turnEndBtn').addEventListener('click', endCurrentTurn);
  $('#openBtn').addEventListener('click', () => {
    if (state.openTargeting && state.openMode === 'single') { exitOpenTargeting(); setStatus('已取消开盅目标选择'); return; }
    beginOpenChallenge('single');
  });
  $('#multiOpenBtn').addEventListener('click', () => {
    if (state.openTargeting && state.openMode === 'multi') {
      if (state.openTargets.length >= 2) return openClaimsPanel();
      exitOpenTargeting();
      setStatus('已取消多开选择');
      return;
    }
    beginOpenChallenge('multi');
  });
  // 开盅弹层：点数/个数步进（事件委托）
  $('#openClaimList').addEventListener('click', onOpenClaimStep);
  $('#openConfirmOk').addEventListener('click', confirmOpenChallenge);
  $('#openConfirmCancel').addEventListener('click', () => { exitOpenTargeting(); setStatus('已取消开盅'); });
  $('#nextRoundBtn').addEventListener('click', startNextRound);
  $('#fullscreenBtn').addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', syncFullscreenButton);
  document.addEventListener('webkitfullscreenchange', syncFullscreenButton);

  // 交互式骰盅：向上拖动揭开（自己决定揭开多少）、向下拖回盖上；轻点则摇骰
  bindCupDrag();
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
  if (!canActThisTurn()) return;
  const me = state.players[0];
  const roleId = me?.role?.id || state.role?.id;
  if (!roleId) return;
  if (roleId === 'DRUNKARD') return setStatus('酒鬼是被动角色，开盅结算时自动生效');
  if (state.skillUses[roleId]) return setStatus('这个技能本局已经用过了');

  // 指向性技能先进入选人模式，点选目标后再提交
  if (roleId === 'PEEKER' || roleId === 'YAO_JI' || roleId === 'MAGICIAN') {
    return enterTargetingMode(roleId);
  }
  if (roleId === 'GAMBLER') animateShake();
  $('#skillBtn').disabled = true;
  sendAction({ type: 'skill', face: state.bidFace });
}

const TARGET_SKILLS = {
  PEEKER: { label: '窥骰', hint: '窥子发动：点击一名玩家头像窥视其骰子' },
  YAO_JI: { label: '偷骰废骰', hint: '幺鸡发动：点击一名玩家头像废掉其两颗一点骰' },
  MAGICIAN: { label: '盅中换位', hint: '魔术师发动：点击一名玩家头像随机互换一颗骰子' }
};

// 进入指向技能选人模式：候选头像闪烁，等待点选
function enterTargetingMode(roleId) {
  const me = state.players[0];
  if (!me) return;
  if (state.openTargeting) exitOpenTargeting();
  if (state.skillUses[roleId]) return setStatus('这个主动技能本局已经使用');
  const candidates = state.players.filter(p => p.id !== me.id && p.diceCount > 0);
  if (!candidates.length) return setStatus('当前没有可选的玩家');

  state.activeSkill = roleId;
  $('#gameBoard').classList.add('targeting');
  candidates.forEach(p => {
    const tile = $('#gameBoard').querySelector(`[data-player-id="${p.id}"]`);
    if (tile) tile.classList.add('targetable');
  });
  const skillBtn = $('#skillBtn');
  skillBtn.classList.add('active');
  skillBtn.textContent = '取消';
  setStatus(TARGET_SKILLS[roleId].hint);
}

// 取消选人模式
function exitTargetingMode() {
  state.activeSkill = null;
  exitOpenTargeting();
  $('#gameBoard').classList.remove('targeting');
  $('#gameBoard').querySelectorAll('.player-tile.targetable').forEach(tile => tile.classList.remove('targetable'));
  const me = state.players[0];
  const roleId = me?.role?.id;
  $('#skillBtn').textContent = skillButtonLabel(roleId);
}

function skillButtonLabel(roleId) {
  if (roleId === 'GAMBLER') return '重摇';
  if (roleId === 'PEEKER') return '窥子';
  if (roleId === 'SIX_KING') return '加二';
  if (roleId === 'DRUNKARD') return '被动';
  return '技能';
}

// 点选目标后提交技能，动画与结果都由服务端广播
function resolveTargetedSkill(roleId, target) {
  if (!target) return;
  const targetIndex = state.players.indexOf(target);
  exitTargetingMode();
  $('#skillBtn').disabled = true;
  showSkillFlight(0, targetIndex, TARGET_SKILLS[roleId].label);
  sendAction({ type: 'skill', targetId: target.id });
}
function canActThisTurn() {
  if (state.phase !== 'game' || state.roundOpened) {
    setStatus('当前轮次不接受游戏操作');
    return false;
  }
  if (state.openTargeting) {
    setStatus('请先完成或取消当前开盅选人');
    return false;
  }
  if (state.turnPlayerId !== state.myId || state.turnEnded) {
    setStatus('当前不是你的操作阶段');
    return false;
  }
  return true;
}

function setStatus(message) {
  $('#bidStatus').textContent = message;
  $('#boardStat').textContent = message;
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
function endCurrentTurn() {
  if (!canActThisTurn()) return;
  state.turnEnded = true;
  $('#turnEndBtn').disabled = true;
  $('#skillBtn').disabled = true;
  setStatus(`你喊了 ${state.bidCount} 个 ${state.bidFace} 点，等待下家…`);
  sendAction({ type: 'bid', count: state.bidCount, face: state.bidFace, zhai: state.zhai });
}

// 开盅第一步：进入选人模式。single=一开（点1个头像）；multi=多开（点选2个以上头像）
function beginOpenChallenge(mode = 'single') {
  if (state.roundOpened) return setStatus('本局已经开盅');
  if (state.turnPlayerId !== state.myId || state.turnEnded) return setStatus('请等待轮到你后再开盅');
  if (state.activeSkill) exitTargetingMode();
  if (state.openTargeting) exitOpenTargeting();
  const me = state.players[0];
  const targets = state.players.filter(p => p.id !== me?.id && p.diceCount > 0);
  if (!targets.length) return setStatus('没有可开盅的目标玩家');

  state.openTargeting = true;
  state.openMode = mode;
  state.openTargets = [];
  state.openClaims = {};
  $('#gameBoard').classList.add('targeting');
  if (mode === 'multi') $('#gameBoard').classList.add('multi-open');
  targets.forEach(p => {
    const tile = $('#gameBoard').querySelector(`[data-player-id="${p.id}"]`);
    if (tile) tile.classList.add('targetable');
  });
  const openBtn = $('#openBtn');
  const multiBtn = $('#multiOpenBtn');
  openBtn.classList.toggle('active', mode === 'single');
  openBtn.textContent = mode === 'single' ? '取消' : '开';
  multiBtn.classList.toggle('active', mode === 'multi');
  multiBtn.textContent = mode === 'multi' ? '取消' : '多开';
  setStatus(mode === 'multi'
    ? '多开：依次点击 2 名以上玩家头像，再点「确认」输入各人的点数与个数'
    : '开盅：点击一名玩家头像，输入对方喊的点数与个数');
  updateTurnControls();
}

// 退出选人 / 关闭弹层 / 复位按钮
function exitOpenTargeting() {
  const wasOpenTargeting = state.openTargeting;
  state.openTargeting = false;
  state.openMode = null;
  state.openTargets = [];
  state.openClaims = {};
  $('#gameBoard').classList.remove('targeting', 'multi-open');
  $('#gameBoard').querySelectorAll('.player-tile.targetable, .player-tile.open-selected')
    .forEach(tile => tile.classList.remove('targetable', 'open-selected'));
  const openBtn = $('#openBtn');
  openBtn.classList.remove('active');
  openBtn.textContent = '开';
  const multiBtn = $('#multiOpenBtn');
  multiBtn.classList.remove('active');
  multiBtn.textContent = '多开';
  $('#openConfirm').hidden = true;
  $('#openClaimList').innerHTML = '';
  if (wasOpenTargeting && state.phase === 'game') {
    renderGamePlayers();
    updateSelfDiceDisplay();
  }
  updateTurnControls();
}

// 一开：选中一个目标 → 直接打开输入弹层
function chooseOpenTarget(target) {
  if (state.peekedPlayerId === target.id) {
    exitOpenTargeting();
    return setStatus(`窥子限制：本局不能开${target.name}`);
  }
  state.openTargets = [target.id];
  // 如果目标就是当前喊数的人，预填他的喊数；否则由玩家手动选择
  const lastBid = state.bid && state.bid.playerId === target.id ? state.bid : null;
  state.openClaims = {
    [target.id]: {
      face: lastBid ? lastBid.face : 0,
      count: lastBid ? lastBid.count : 1
    }
  };
  $('#gameBoard').querySelectorAll('.player-tile.targetable').forEach(tile => tile.classList.remove('targetable'));
  openClaimsPanel();
}

// 多开：点击头像切换选中（至少 2 人）
function toggleMultiTarget(target, tile) {
  if (!$('#openConfirm').hidden) return;
  if (state.peekedPlayerId === target.id) return setStatus(`窥子限制：本局不能开${target.name}`);
  const idx = state.openTargets.indexOf(target.id);
  if (idx >= 0) {
    state.openTargets.splice(idx, 1);
    delete state.openClaims[target.id];
    tile.classList.remove('open-selected');
  } else {
    state.openTargets.push(target.id);
    const lastBid = state.bid && state.bid.playerId === target.id ? state.bid : null;
    state.openClaims[target.id] = {
      face: lastBid ? lastBid.face : 0,
      count: lastBid ? lastBid.count : 1
    };
    tile.classList.add('open-selected');
  }
  const n = state.openTargets.length;
  const multiBtn = $('#multiOpenBtn');
  multiBtn.textContent = n >= 2 ? `确认(${n})` : '取消';
  setStatus(n >= 2
    ? `多开：已选 ${n} 人，点「确认(${n})」输入每人的点数与个数`
    : `多开：已选 ${n} 人，至少选 2 人`);
}

// 渲染开盅输入弹层（一开 1 行；多开 每个目标 1 行）
function openClaimsPanel() {
  const list = $('#openClaimList');
  const n = state.openTargets.length;
  $('#openConfirmTitle').textContent = n > 1 ? `多开（${n} 人）` : '开盅';
  list.innerHTML = state.openTargets.map(id => {
    const p = state.players.find(x => x.id === id);
    const claim = state.openClaims[id];
    const faces = [1, 2, 3, 4, 5, 6].map(f =>
      `<button class="oface-btn ${claim.face === f ? 'on' : ''}" data-open-face="${id}" data-face="${f}">${f}</button>`
    ).join('');
    return `<div class="open-claim" data-open-row="${id}">
      <div class="open-claim-name">${p?.name || ''}</div>
      <div class="open-claim-line"><span>喊的点数</span><div class="oface-group">${faces}</div></div>
      <div class="open-claim-line"><span>喊的个数</span>
        <div class="bid-stepper">
          <button class="step-btn" data-open-count="${id}" data-delta="-1">−</button>
          <div class="step-block"><span class="step-value">${claim.count}</span></div>
          <button class="step-btn" data-open-count="${id}" data-delta="1">+</button>
        </div>
      </div>
    </div>`;
  }).join('');
  $('#openConfirm').hidden = false;
  // 进入输入阶段后停止头像闪烁，避免重复点选
  $('#gameBoard').querySelectorAll('.player-tile.targetable').forEach(tile => tile.classList.remove('targetable'));
  const names = state.openTargets.map(id => state.players.find(x => x.id === id)?.name).filter(Boolean).join('、');
  setStatus(`开 ${names}：输入对方喊的点数与个数，再点「确认开盅」`);
}

// 弹层内点数/个数步进（事件委托）
function onOpenClaimStep(e) {
  const faceBtn = e.target.closest('[data-open-face]');
  if (faceBtn) {
    const id = faceBtn.dataset.openFace;
    const claim = state.openClaims[id];
    if (!claim) return;
    claim.face = Number(faceBtn.dataset.face);
    const row = $('#openClaimList').querySelector(`[data-open-row="${id}"]`);
    row?.querySelectorAll('.oface-btn').forEach(b => b.classList.toggle('on', b === faceBtn));
    return;
  }
  const countBtn = e.target.closest('[data-open-count]');
  if (countBtn) {
    const id = countBtn.dataset.openCount;
    const claim = state.openClaims[id];
    if (!claim) return;
    claim.count = Math.max(1, Math.min(60, claim.count + Number(countBtn.dataset.delta)));
    const row = $('#openClaimList').querySelector(`[data-open-row="${id}"]`);
    const val = row?.querySelector('.step-value');
    if (val) val.textContent = String(claim.count);
  }
}

// 确认开盅：按全场（所有玩家）骰子统计该点数个数判定输赢
// 全场够数（总数 ≥ 对方喊的个数）→ 开的人（你）输；不够 → 被开的人输
function confirmOpenChallenge() {
  if (!state.openTargets.length) return setStatus('请先选择要开的玩家');
  const incomplete = state.openTargets.filter(id => {
    const claim = state.openClaims[id];
    return !claim || !claim.face || claim.face < 1 || claim.face > 6
      || !Number.isInteger(claim.count) || claim.count < 1 || claim.count > 60;
  });
  if (incomplete.length) {
    const names = incomplete.map(id => state.players.find(x => x.id === id)?.name).filter(Boolean).join('、');
    return setStatus(`请先为${names}选择对方喊的点数并确认个数`);
  }
  const claims = state.openTargets.map(id => ({
    targetId: id,
    face: state.openClaims[id].face,
    count: state.openClaims[id].count
  }));
  exitOpenTargeting();
  $('#turnEndBtn').disabled = true;
  $('#skillBtn').disabled = true;
  $('#openBtn').disabled = true;
  $('#multiOpenBtn').disabled = true;
  setStatus('正在开盅结算…');
  sendAction({ type: 'open', claims });
}

function updateTurnControls() {
  const myTurn = state.phase === 'game' && state.turnPlayerId === state.myId
    && !state.turnEnded && !state.roundOpened && !state.openTargeting;
  const passiveRole = state.players[0]?.role?.id === 'DRUNKARD';
  const skillUsed = Boolean(state.players[0]?.skillUsed);
  $('#skillBtn').disabled = !myTurn || passiveRole || skillUsed;
  $('#turnEndBtn').disabled = !myTurn;
  // 轮到自己且还没交棒，或者正在选开盅目标时，允许点开盅
  const canOpen = state.phase === 'game' && !state.roundOpened
    && (state.openTargeting || (state.turnPlayerId === state.myId && !state.turnEnded));
  $('#openBtn').disabled = !canOpen;
  $('#multiOpenBtn').disabled = !canOpen;
  $('#zhaiBtn').disabled = !myTurn;
  document.querySelectorAll('.step-btn').forEach(button => { button.disabled = !myTurn; });
  // 开盅后只有房主能开下一局
  $('#nextRoundBtn').hidden = !(state.roundOpened && state.isHost);
  $('#nextRoundBtn').textContent = '下一局';
}

// 只有服务端确认开盅后，才公开全场骰子
function areDiceRevealed() {
  return state.roundOpened;
}

// 统一更新自己骰子栏：未摇骰不显示；盲者仅在开盅阶段显示
function updateSelfDiceDisplay(revealed = areDiceRevealed()) {
  const me = state.players[0];
  const selfDice = $('#selfDice');
  if (!selfDice || !me) return;
  // 盲者：开盅结算前一律隐藏自己的骰子，揭开骰盅也不能在信息栏泄露点数
  if (me.role?.id === 'BLIND' && !state.roundOpened) {
    selfDice.textContent = '骰子已隐藏';
    return;
  }
  if (!state.roundOpened && !state.selfRolled) {
    selfDice.textContent = '尚未摇骰';
    return;
  }
  const dice = me.dice || [];
  selfDice.innerHTML = `<span class="self-dice-count">${dice.length}颗</span>${dice.map(d => miniDieHtml(d)).join('')}`;
}

// 摇动骰盅（只做动画，骰子结果由服务端广播）
function shakeCup() {
  animateShake();
  sendAction({ type: 'roll' });
  // 摇完自动揭开一点，避免点一下只见摇动、看不到自己的骰子
  setTimeout(() => {
    if (state.phase === 'game' && !state.roundOpened && state.cupLift < 0.05) applyCupLift(1);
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

// ---------- 交互式骰盅：拖动揭开 / 盖上 ----------
// 把揭开程度 lift(0~1) 应用到骰盅位移与骰盘可见度；instant=true 时关闭过渡（拖动中实时跟随）
function applyCupLift(lift, instant = false) {
  state.cupLift = Math.max(0, Math.min(1, lift));
  const l = state.cupLift;
  const cup = $('#cupAnim');
  const plate = $('#dicePlate');
  const scene = document.querySelector('.dice-scene');
  const me = state.players[0];
  const diceHidden = !state.roundOpened && (!state.selfRolled || me?.role?.id === 'BLIND');

  if (cup) {
    cup.classList.remove('lifted', 'shaking');
    cup.style.transition = instant ? 'none' : '';
    cup.style.transform = `translateY(${(-l * CUP_LIFT_PX).toFixed(1)}px) rotate(${(-l * 5).toFixed(1)}deg) scale(${(1 - l * 0.03).toFixed(3)})`;
  }
  if (plate) {
    // 骰盘从揭开 10% 开始显现，到 60% 完全清晰
    const reveal = diceHidden ? 0 : Math.max(0, Math.min(1, (l - 0.1) / 0.5));
    plate.style.transition = instant ? 'none' : '';
    plate.style.opacity = reveal.toFixed(3);
  }
  if (scene) scene.classList.toggle('revealed', l > 0.1);
  updateSelfDiceDisplay(l > 0.5 || areDiceRevealed());
}

// 拖拽绑定：上拖揭开（自己决定揭多少）、下拖盖上、轻点摇骰
function bindCupDrag() {
  const cup = $('#diceCup');
  if (!cup) return;
  let startY = 0, startLift = 0, maxMove = 0, dragging = false, lastPointerFinish = 0;

  cup.addEventListener('pointerdown', (e) => {
    if (state.phase !== 'game') return;
    dragging = true;
    startY = e.clientY;
    startLift = state.cupLift;
    maxMove = 0;
    cup.classList.add('dragging');
    try { cup.setPointerCapture(e.pointerId); } catch (_) {}
  });

  cup.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dy = startY - e.clientY; // 向上为正 → 揭开
    maxMove = Math.max(maxMove, Math.abs(dy));
    applyCupLift(startLift + dy / CUP_DRAG_RANGE, true);
  });

  const finish = (e) => {
    if (!dragging) return;
    dragging = false;
    lastPointerFinish = Date.now();
    cup.classList.remove('dragging');
    try { cup.releasePointerCapture(e.pointerId); } catch (_) {}
    if (maxMove < CUP_TAP_THRESHOLD) {
      tryShakeCupOnTap();
    } else {
      // 松手后停在当前揭开程度，恢复过渡
      applyCupLift(state.cupLift, false);
    }
  };
  cup.addEventListener('pointerup', finish);
  cup.addEventListener('pointercancel', finish);
  // 兜底：部分浏览器/模拟点击只派发 click，不派发 pointer 事件
  cup.addEventListener('click', () => {
    if (Date.now() - lastPointerFinish < 350) return;
    if (state.phase !== 'game') return;
    tryShakeCupOnTap();
  });
}

// 轻点骰盅：已揭开就盖回；本回合还没摇过就先摇骰，否则直接开盅看骰子
function tryShakeCupOnTap() {
  if (state.phase !== 'game') return;
  if (state.cupLift > 0.05) { applyCupLift(0); return; }
  const myTurn = state.turnPlayerId === state.myId
    && !state.turnEnded && !state.roundOpened && !state.openTargeting;
  if (!myTurn || state.shakesThisRound >= 1) {
    if (state.openTargeting) return;
    toggleLiftCup();
    return;
  }
  state.shakesThisRound++;
  applyCupLift(0); // 盖回盅再摇
  shakeCup();
}

// 一键切换全揭 / 全盖
function toggleLiftCup() {
  applyCupLift(state.cupLift > 0.5 ? 0 : 1);
}

// 结算揭盅：完全揭开，展示当前结果（不再重新随机）
function revealCup() {
  applyCupLift(1);
}

function revealCurrentRoll() {
  state.roundOpened = true;
  const plate = $('#dicePlate');
  if (plate) {
    plate.classList.remove('rattling');
    renderDicePlate();
  }
  applyCupLift(1);
  updateSelfDiceDisplay(true);
}

// 更新喊数状态文字
function validateEchoBid(count, face, final = false) {
    const previous = state.bid;
    const isEcho = state.players[0]?.role?.id === 'ECHO';
    if (!isEcho || !previous) return true;
    const keep = count === previous.count && face === previous.face;
    const lowerAndChange = count === previous.count - 1 && face !== previous.face;
    const pendingFaceChange = !final && count === previous.count - 1 && face === previous.face;
    if (keep || lowerAndChange || pendingFaceChange) return true;
    setStatus('回音被动限制：只能保持上家喊数，或个数减一并更换点数');
    return false;
}

function updateBidStatus() {
  if (state.phase !== 'game') return;
  if (state.roundOpened) {
    const lines = (state.settlement || []).map(item => {
      const loser = state.players.find(player => player.id === item.loserId);
      const tags = [];
      if (item.zhai) tags.push('斋');
      if (item.leopard) tags.push(`豹子${item.leopardPlayers?.length ? '·' + item.leopardPlayers.join('/') : ''}`);
      const tagText = tags.length ? `（${tags.join('，')}）` : '';
      const drinkText = item.extraCups ? `；酒鬼：额外罚 ${item.extraCups} 杯` : '';
      return `开${item.name}：喊${item.count}个${item.face}点${tagText}，全场${item.total}个 → ${loser?.name || '玩家'}输${drinkText}`;
    });
    if (lines.length) setStatus(lines.join('；'));
    $('#boardStat').textContent = (state.settlement || [])
      .map(item => `${item.name}·${item.total}个${item.face}点`).join(' / ');
    return;
  }

  const previous = state.bid;
  const myTurn = state.turnPlayerId === state.myId && !state.turnEnded;
  $('#bidCount').textContent = String(state.bidCount);
  $('#bidFace').textContent = String(state.bidFace);

  const bidder = previous ? state.players.find(player => player.id === previous.playerId) : null;
  const turnPlayer = state.players.find(player => player.id === state.turnPlayerId);
  let hint;
  if (!myTurn) {
    hint = `${turnPlayer ? turnPlayer.name : '其他玩家'} 正在喊数${previous ? `；当前 ${previous.count} 个 ${previous.face} 点` : ''}`;
  } else if (state.players[0]?.role?.id === 'ECHO') {
    hint = '轮到你：回音可保持上家喊数，或个数减一并换点（不能减一同点）';
  } else if (previous) {
    hint = `轮到你：${bidder ? bidder.name + ' ' : '上家'}喊了 ${previous.count} 个 ${previous.face} 点，请加码或开盅`;
  } else {
    hint = '轮到你：先选定个数和点数，喊完点“结束本轮”';
  }
  $('#bidStatus').textContent = `${state.zhai ? '斋 · ' : ''}${hint}`;
  $('#boardStat').textContent = previous
    ? `${bidder ? bidder.name : '上家'}：${previous.count} 个 ${previous.face} 点${previous.zhai ? '（斋）' : ''}`
    : (myTurn ? '轮到你喊数' : `${turnPlayer ? turnPlayer.name : '其他玩家'} 先喊数`);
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
  $('#shareCode').textContent = data.code;
  $('#roomShare').hidden = false;
  history.replaceState({}, '', `${location.pathname}?room=${data.code}`);
  setRoomTip('把房间号或邀请链接发给朋友，人到齐后所有人点准备。');
  connectEvents();
  applySnapshot(data.snapshot);
}

// 刷新页面后自动回到原来的房间
async function restoreSession() {
  const saved = readSession();
  if (!saved || !saved.code) return;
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
    state.turnEnded = false;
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
  $('#roomShare').hidden = true;
  $('#roomDisplay').textContent = '------';
  history.replaceState({}, '', location.pathname);
  setRoomTip('已退出房间，可以重新开房或加入。');
}

function resetLocalRoom() {
  Object.assign(state, {
    roomId: null,
    myId: null,
    token: null,
    players: [],
    snapshot: null,
    isHost: false,
    turnPlayerId: null,
    bid: null,
    roundOpened: false,
    phase: 'lobby',
    round: 1,
    settlement: null,
    openTargeting: false,
    activeSkill: null,
    skillUses: {},
    peekedPlayerId: null,
    peekedFace: null,
    lastNoticeId: 0,
    lastSelfResult: '',
    shakesThisRound: 0,
    selfRolled: false,
    cupLift: 0,
    diceLayout: null
  });
  updateSeats();
}

// 应用服务端快照：所有页面状态都以这里为准
function applySnapshot(snapshot) {
  if (!snapshot) return;
  const prevPhase = state.phase;
  const prevTurn = state.turnPlayerId;
  const prevRound = state.round;
  const wasOpened = state.roundOpened;

  state.snapshot = snapshot;
  state.roomId = snapshot.code;
  state.myId = snapshot.selfId;
  state.isHost = snapshot.hostId === snapshot.selfId;
  state.phase = snapshot.status === 'playing' ? 'game' : 'lobby';
  state.round = snapshot.round;
  state.bid = snapshot.bid;
  state.turnPlayerId = snapshot.turnPlayerId;
  state.roundOpened = Boolean(snapshot.opened);
  state.settlement = snapshot.settlement || [];
  state.players = snapshot.players.map(player => {
    const role = ROLES.find(item => item.id === player.roleId) || null;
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
    state.role = me.role || state.role;
    state.current = state.players.findIndex(player => player.id === state.turnPlayerId);
    state.selfRolled = Boolean(snapshot.selfRolled);
    state.shakesThisRound = snapshot.selfRolled ? 1 : 0;
    state.peekedPlayerId = snapshot.selfPeek?.targetId || null;
    state.peekedFace = snapshot.selfPeek?.face || null;
    state.skillUses = {};
    if (me.role && me.skillUsed) state.skillUses[me.role.id] = true;
  }

  if (state.phase === 'lobby') {
    $('#gameScreen').classList.remove('active');
    $('#setupScreen').hidden = false;
    $('#roomDisplay').textContent = snapshot.code;
    $('#shareCode').textContent = snapshot.code;
    $('#roomShare').hidden = false;
    updateSeats();
    updatePlayerStatus();
    updateLobbyControls();
    syncRoleCardSelection();
  } else {
    $('#setupScreen').hidden = true;
    $('#gameScreen').classList.add('active');
    $('#roomShare').hidden = true;

    const newRound = prevPhase !== 'game' || prevRound !== snapshot.round;
    if (newRound) {
      state.bidCount = snapshot.bid ? snapshot.bid.count : 1;
      state.bidFace = snapshot.bid ? snapshot.bid.face : 6;
      state.zhai = false;
      state.turnEnded = false;
      state.openTargeting = false;
      state.activeSkill = null;
      state.cupLift = 0;
      state.diceLayout = null;
      state.lastSelfResult = '';
      $('#zhaiBtn').classList.remove('on');
      $('#openConfirm').hidden = true;
      $('#gameBoard').classList.remove('targeting', 'multi-open');
      document.querySelectorAll('.player-tile').forEach(tile => tile.classList.remove('targetable', 'open-selected', 'skill-targeted'));
    }

    // 轮次变化时收起本地选人状态，避免把上一轮的选择带过来
    if (prevTurn !== state.turnPlayerId) {
      state.turnEnded = false;
      if (state.openTargeting) exitOpenTargeting();
      if (state.activeSkill) exitTargetingMode();
      // 轮到我对齐上家喊数，并复位上一回合遗留的斋状态
      if (state.turnPlayerId === state.myId && snapshot.bid) {
        state.zhai = false;
        $('#zhaiBtn').classList.remove('on');
        state.bidCount = snapshot.bid.count;
        state.bidFace = snapshot.bid.face;
        $('#bidCount').textContent = String(state.bidCount);
        $('#bidFace').textContent = String(state.bidFace);
      }
    }

    $('#roundLabel').textContent = `第 ${snapshot.round} 局`;
    syncPlayerRoleDisplays();
    $('#currentName').textContent = me?.name || '我';
    renderGamePlayers();
    renderDicePlate();
    updateSelfDiceDisplay();
    updateTurnControls();
    updateBidStatus();

    if (state.roundOpened && (!wasOpened || newRound)) {
      exitOpenTargeting();
      revealCurrentRoll();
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

// 更新座位显示
function updateSeats() {
  const container = $('#playerSeats');
  container.innerHTML = '';

  SEATS.forEach((pos, index) => {
    const player = state.players.find(p => p.seat === index);
    const seatEl = document.createElement('button');

    if (player) {
      seatEl.className = `seat occupied ${player.host ? 'host' : ''}`;
      const role = player.role;
      const art = role?.avatar || role?.img;
      const avatar = art
        ? `<img src="${art}" alt="${player.name || ''}">`
        : `<span class="avatar-question">?</span>`;
      seatEl.innerHTML = `<span class="seat-avatar">${avatar}</span>`;
    } else {
      seatEl.className = 'seat empty';
      seatEl.innerHTML = `<span>+</span>`;
    }

    container.appendChild(seatEl);
  });
}

// 更新玩家状态
function updatePlayerStatus() {
  const container = $('#playerStatus');
  container.innerHTML = state.players.slice(0, 6).map(p => {
    const role = p.role;
    const art = role?.avatar || role?.img;
    const avatar = art
      ? `<img src="${art}" alt="${p.name}" draggable="false">`
      : `<span class="avatar-question">?</span>`;
    const badge = p.host
      ? '房主'
      : (p.connected === false ? '离线' : (p.ready ? '已准备' : '未准备'));
    const suffix = p.id === state.myId ? '（我）' : '';
    return `
      <div class="status-item ${p.ready ? 'ready' : ''}" data-player-id="${p.id}">
        <div class="status-avatar">${avatar}</div>
        <div class="status-name">${p.name}${suffix}</div>
        <div class="status-role">${role ? role.name : '待选角色'}</div>
        <div class="status-ready">${badge}</div>
      </div>`;
  }).join('');
}

// 大厅角色卡高亮：以服务端快照为准
function syncRoleCardSelection() {
  const roleId = state.role?.id;
  document.querySelectorAll('#roleCards .role-card[data-role]').forEach(card => {
    card.classList.toggle('selected', Boolean(roleId) && card.dataset.role === roleId);
  });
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
    hint.textContent = '创建或加入房间后开始';
    hint.style.color = '';
    return;
  }
  if (allReady) {
    hint.textContent = '全部就绪，房主可以开始了';
    hint.style.color = '#228b22';
  } else {
    hint.textContent = `已有 ${state.players.length}/${max} 人，至少 ${min} 人全部准备后开局`;
    hint.style.color = '';
  }
}

async function startNextRound() {
  if (!state.roundOpened) return setStatus('先完成本局开盅结算');
  if (!state.isHost) return setStatus('只有房主可以开下一局');
  try {
    const data = await api(`${API_ROOT}/${state.roomId}/next-round`, {
      method: 'POST',
      body: { playerId: state.myId, token: state.token }
    });
    if (data.snapshot) applySnapshot(data.snapshot);
  } catch (error) {
    setStatus(error.message);
  }
}

function syncPlayerRoleDisplays() {
  const me = state.players[0];
  if (me) {
    const role = me.role || ROLES[0];
    $('#selfAvatar').src = role.avatar || role.img;
    $('#currentRole').textContent = role.name;
    $('#skillBtn').textContent = skillButtonLabel(role.id);
  }
  updateSeats();
}

// 开始游戏由房主在服务端触发，客户端只负责渲染快照

// 渲染四名对手到：顶部 2、左 1、右 1
function renderGamePlayers() {
  const others = state.players.slice(1, 5);
  const tile = (p) => {
    const role = p.role || ROLES[0];
    const isTurn = state.turnPlayerId === p.id && !state.roundOpened;
    const dice = p.dice || [];
    const diceCount = typeof p.diceCount === 'number' ? p.diceCount : dice.length;
    const diceRevealed = areDiceRevealed();
    const diceField = diceRevealed
      ? `<span class="tile-dice revealed" title="共${dice.length}颗骰子"><span class="tile-dice-count">${dice.length}颗</span>${dice.map(d => miniDieHtml(d)).join('')}</span>`
      : `<span class="tile-dice">🎲 ×${diceCount}</span>`;
    const peekFace = state.peekedPlayerId === p.id ? state.peekedFace : 0;
    const peekHint = peekFace
      ? `<span class="peek-hint" title="窥骰结果，仅你可见">窥·${peekFace}点最多</span>`
      : '';
    return `
      <div class="player-tile ${isTurn ? 'turn' : ''}" data-player-id="${p.id}">
        <div class="tile-avatar-wrap">
          <div class="tile-avatar">${(role.avatar || role.img) ? `<img src="${role.avatar || role.img}" alt="${p.name}">` : `<span>${role.icon}</span>`}</div>
        </div>
        <div class="tile-meta">
          <span class="tile-name">${p.name}</span>
          <span class="tile-role">${role.name}</span>
          ${diceField}
          ${peekHint}
        </div>
      </div>`;
  };
  $('#playersTop').innerHTML = others.slice(0, 2).map(p => tile(p)).join('');
  $('#playerLeft').innerHTML = others.slice(2, 3).map(p => tile(p)).join('');
  $('#playerRight').innerHTML = others.slice(3, 4).map(p => tile(p)).join('');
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

    return `<div class="die" style="left:${left}px;top:${top}px;--rot:${angle}deg;--i:${idx}">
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
