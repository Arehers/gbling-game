// ============================================================
// 骰盅大乱斗 · 联机服务端
// 零外部依赖：静态资源 + 房间 API + SSE 实时快照
// ============================================================
const http = require('node:http');
const { randomInt, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const GameCore = require('./public/game-core.js');

// 8080 是各类端口转发/云平台默认放行的常用端口；3000 作为兼容地址同时监听
const PORT = Number(process.env.PORT || 8080);
// 兼容旧地址，设为 0 可关闭
const LEGACY_PORT = Number(process.env.LEGACY_PORT ?? 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOM_TTL = 6 * 60 * 60 * 1000;
const rooms = new Map();
const streams = new Map();

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) reject(new Error('请求内容过大'));
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('请求格式无效')); }
    });
    req.on('error', reject);
  });
}

function roleName(roleId) {
  return GameCore.getRole(roleId)?.name || '待选角色';
}

function cleanName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 12);
}

function createPlayer(name, roleId, existing = []) {
  const used = new Set(existing.map(player => player.roleId));
  let finalRoleId = GameCore.isValidRole(roleId) && !used.has(roleId) ? roleId : null;
  if (!finalRoleId) {
    const pool = GameCore.ROLES.map(role => role.id).filter(id => !used.has(id));
    finalRoleId = pool.length
      ? pool[randomInt(pool.length)]
      : GameCore.ROLES[randomInt(GameCore.ROLES.length)].id;
  }
  return {
    id: randomUUID(),
    token: randomUUID(),
    name,
    roleId: finalRoleId,
    seat: 0,
    ready: false,
    dice: [],
    bonusSixes: 0,
    score: 0,
    skillUses: {},
    peek: null,
    privateResult: '',
    connected: false,
    joinedAt: Date.now()
  };
}

function roomCode() {
  let code;
  do { code = String(randomInt(100000, 1000000)); } while (rooms.has(code));
  return code;
}

function createRoom(player, mode = GameCore.MODES.ROLE) {
  const room = {
    code: roomCode(),
    hostId: player.id,
    mode: GameCore.isValidMode(mode) ? mode : GameCore.MODES.ROLE,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: 'lobby',
    round: 0,
    players: [player],
    turnIndex: 0,
    direction: 1,
    bid: null,
    opened: false,
    openedBy: null,
    openedByName: '',
    settlement: [],
    rolled: new Set(),
    seatRequests: [],
    seatReqSeq: 0,
    notices: [],
    noticeSeq: 0
  };
  rooms.set(room.code, room);
  return room;
}

function touch(room) {
  room.updatedAt = Date.now();
}

function pushNotice(room, text) {
  room.notices.push({ id: ++room.noticeSeq, text, at: Date.now() });
  if (room.notices.length > 30) room.notices.shift();
}

// 是否所有玩家都已摇完骰子：技能与开盅都必须等到这一刻
function allPlayersRolled(room) {
  return room.players.length > 0 && room.players.every(player => room.rolled.has(player.id));
}

// 座位顺序：按座位号从自己开始顺时针排列，保证对局落座顺序与大厅一致
function orderedPlayers(room, viewerId) {
  const total = room.players.length;
  const sorted = room.players.slice().sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0));
  const viewer = sorted.find(player => player.id === viewerId);
  if (!viewer || !total) return sorted;
  const viewerSeat = viewer.seat ?? 0;
  return sorted.slice().sort((a, b) => {
    const offsetA = ((a.seat ?? 0) - viewerSeat + total) % total;
    const offsetB = ((b.seat ?? 0) - viewerSeat + total) % total;
    return offsetA - offsetB;
  });
}

// 交换两人的座位：直接交换大厅顺序中的位置，再按新顺序重排座位号
function swapSeats(room, first, second) {
  const indexA = room.players.indexOf(first);
  const indexB = room.players.indexOf(second);
  if (indexA < 0 || indexB < 0) return false;
  room.players[indexA] = second;
  room.players[indexB] = first;
  room.players.forEach((player, index) => { player.seat = index; });
  return true;
}

function snapshotFor(room, viewerId) {
  const viewer = room.players.find(player => player.id === viewerId);
  const ordered = orderedPlayers(room, viewerId);
  const plain = room.mode === GameCore.MODES.PLAIN;
  const allRolled = room.status === 'playing'
    && room.players.length > 0
    && room.players.every(player => room.rolled.has(player.id));
  return {
    code: room.code,
    status: room.status,
    mode: plain ? GameCore.MODES.PLAIN : GameCore.MODES.ROLE,
    hostId: room.hostId,
    selfId: viewerId,
    round: room.round,
    rotateEvery: plain ? null : Math.max(1, Number(room.rotateEvery) || 5),
    minPlayers: GameCore.MIN_PLAYERS,
    maxPlayers: GameCore.MAX_PLAYERS,
    players: ordered.map((player, index) => {
      const bonus = player.bonusSixes || 0;
      // 未摇骰不下发点数；盲者开盅前连自己也不能收到点数，避免前端或控制台泄露
      const canSeeDice = room.opened || (
        player.id === viewerId && room.rolled.has(player.id) && (plain || player.roleId !== 'BLIND')
      );
      const dice = canSeeDice ? [...player.dice, ...Array(bonus).fill(6)] : null;
      return {
        id: player.id,
        name: player.name,
        roleId: plain ? null : player.roleId,
        roleName: plain ? '' : roleName(player.roleId),
        // 座位号用大厅里的绝对位置，交换后大厅与对局都按新顺序落座
        seat: player.seat ?? index,
        ready: player.ready,
        connected: player.connected,
        host: player.id === room.hostId,
        diceCount: player.dice.length + bonus,
        bonusSixes: bonus,
        dice,
        rolled: room.rolled.has(player.id),
        score: player.score || 0,
        peeked: viewer && viewer.peek && viewer.peek.targetId === player.id ? viewer.peek.face : null,
        skillUsed: plain ? false : Boolean(player.skillUses[player.roleId])
      };
    }),
    turnPlayerId: null,
    bid: room.bid,
    opened: room.opened,
    openedBy: room.openedBy || null,
    openedByName: room.openedByName || '',
    settlement: room.settlement,
    seatRequests: (room.seatRequests || []).map(item => ({
      id: item.id,
      fromId: item.fromId,
      toId: item.toId
    })),
    notice: room.notices[room.notices.length - 1] || null,
    selfPeek: viewer ? viewer.peek : null,
    selfResult: viewer ? viewer.privateResult : '',
    selfRolled: viewer ? room.rolled.has(viewer.id) : false,
    allRolled,
    canStart: room.status === 'lobby'
      && room.hostId === viewerId
      && room.players.length >= GameCore.MIN_PLAYERS
      && room.players.every(player => player.ready)
  };
}

function writeEvent(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (_) { /* 连接已断开 */ }
}

function broadcast(room) {
  const clients = streams.get(room.code);
  if (!clients) return;
  for (const client of clients) {
    if (!client.playerId) continue;
    writeEvent(client.res, 'snapshot', snapshotFor(room, client.playerId));
  }
}

// 第一局沿用大厅里各自选好的角色；若因历史数据出现重复，随机补齐
function ensureUniqueLobbyRoles(room) {
  const used = new Set();
  const duplicates = [];
  for (const player of room.players) {
    if (!GameCore.isValidRole(player.roleId) || used.has(player.roleId)) duplicates.push(player);
    else used.add(player.roleId);
  }
  if (!duplicates.length) return;
  const pool = GameCore.randomUniqueRoles(GameCore.ROLES.length).filter(id => !used.has(id));
  duplicates.forEach((player, index) => {
    const roleId = pool[index];
    if (roleId) {
      player.roleId = roleId;
      used.add(roleId);
    }
  });
}

function deal(room) {
  const plain = room.mode === GameCore.MODES.PLAIN;
  const rotateEvery = Math.max(1, Number(room.rotateEvery) || 5);
  let rotated = false;
  if (plain) {
    // 不带角色玩法：不分配任何角色，全员 5 颗骰子
    room.players.forEach(player => { player.roleId = null; });
  } else if (room.round === 0) {
    ensureUniqueLobbyRoles(room);
  } else if (room.round % rotateEvery === 0) {
    // 每 N 局才重新随机分配角色，中间各局沿用上一局角色
    const roleIds = GameCore.randomUniqueRoles(room.players.length);
    room.players.forEach((player, index) => { player.roleId = roleIds[index]; });
    rotated = true;
  }
  room.round += 1;
  room.players.forEach(player => {
    player.dice = GameCore.createDice(GameCore.diceCountFor(plain ? null : player.roleId));
    player.bonusSixes = 0;
    player.skillUses = {};
    player.peek = null;
    player.guaranteeId = null;
    player.privateResult = '';
    player.ready = true;
  });
  room.turnIndex = 0;
  room.direction = 1;
  room.bid = null;
  room.opened = false;
  room.openedBy = null;
  room.openedByName = '';
  room.settlement = [];
  room.rolled = new Set();
  // 开局后座位固定，未处理的交换申请一并作废
  room.seatRequests = [];
  return rotated;
}

function findPlayer(room, playerId, token) {
  return room.players.find(player => player.id === playerId && player.token === token) || null;
}

function resetToLobby(room, text) {
  room.status = 'lobby';
  room.round = 0;
  room.turnIndex = 0;
  room.direction = 1;
  room.bid = null;
  room.opened = false;
  room.openedBy = null;
  room.openedByName = '';
  room.settlement = [];
  room.rolled = new Set();
  room.seatRequests = [];
  room.players.forEach(player => {
    player.ready = false;
    player.dice = [];
    player.bonusSixes = 0;
    player.skillUses = {};
    player.peek = null;
    player.guaranteeId = null;
    player.privateResult = '';
  });
  if (text) pushNotice(room, text);
}

function useSkill(room, player, payload) {
  if (room.mode === GameCore.MODES.PLAIN || !player.roleId) {
    return { error: '不带角色玩法不能发动技能。' };
  }
  const role = GameCore.getRole(player.roleId);
  if (!role) return { error: '角色无效。' };
  if (!allPlayersRolled(room)) return { error: '等所有玩家都摇完骰子后才能发动技能。' };
  if (player.skillUses[player.roleId]) return { error: '这个技能本局已经用过了。' };
  const target = room.players.find(item => item.id === payload.targetId && item.id !== player.id);
  const needTarget = ['YAO_JI', 'MAGICIAN', 'PEEKER', 'GUARANTOR'].includes(player.roleId);
  if (needTarget && !target) return { error: '请选择一名对手。' };
  let extraNotice = '';

  switch (player.roleId) {
    case 'GAMBLER': {
      player.dice = GameCore.createDice(player.dice.length || GameCore.diceCountFor(player.roleId));
      player.privateResult = '孤注一掷：你的骰子已全部重摇。';
      break;
    }
    case 'MIRROR': {
      if (!player.dice.length) return { error: '没有可以翻转的骰子。' };
      const before = player.dice.slice();
      player.dice = player.dice.map(die => 7 - die);
      player.privateResult = `镜面翻转：${before.join('、')} → ${player.dice.join('、')}，按新点数结算。`;
      break;
    }
    case 'COACH': {
      const order = room.players;
      const index = order.findIndex(item => item.id === player.id);
      room.direction = -(room.direction || 1);
      const step = room.direction;
      const next = order.length > 1 ? order[(index + step + order.length) % order.length] : player;
      player.privateResult = `方向反转：现在${step > 0 ? '顺时针' : '逆时针'}，从 ${next.name} 继续。`;
      extraNotice = `${player.name} 打起转向灯：方向反了，从 ${next.name} 继续`;
      break;
    }
    case 'GUARANTOR': {
      // 线上只做公开背书提示，罚酒按桌规线下结算
      player.guaranteeId = target.id;
      player.privateResult = `义气背书：你公开为 ${target.name} 担保到本局结束。`;
      extraNotice = `${player.name} 为 ${target.name} 的喊数公开担保：出了事我兜着`;
      break;
    }
    case 'JESTER': {
      if (!player.dice.length) return { error: '没有可以变化的骰子。' };
      const index = randomInt(player.dice.length);
      const oldFace = player.dice[index];
      let nextFace = oldFace;
      while (nextFace === oldFace) nextFace = randomInt(1, 7);
      player.dice[index] = nextFace;
      player.privateResult = `骰运变色：一颗骰子从 ${oldFace} 点变成 ${nextFace} 点。`;
      break;
    }
    case 'SIX_KING': {
      player.bonusSixes = 2;
      player.privateResult = '王者加二：你的骰盅默认多出两颗 6 点骰子。';
      break;
    }
    case 'ORACLE': {
      // 代价先扣：少一颗骰子后，再统计全场各点数，保证告知结果与实际亮出的骰子一致
      if (player.dice.length > 1) player.dice.pop();
      const allDice = room.players.flatMap(item => [
        ...item.dice,
        ...Array(item.bonusSixes || 0).fill(6)
      ]);
      const tally = GameCore.faceTally(allDice);
      if (!tally.total) {
        player.privateResult = '最多点数预知：全场还没有骰子。';
        break;
      }
      const faceText = tally.faces.map(face => `${face} 点`).join('、');
      player.privateResult = tally.faces.length > 1
        ? `最多点数预知：全场 ${faceText} 并列出现最多，各 ${tally.max} 颗；你少一颗骰子。`
        : `最多点数预知：全场 ${faceText} 出现最多，共 ${tally.max} 颗；你少一颗骰子。`;
      break;
    }
    case 'PEEKER': {
      const visibleDice = [...target.dice, ...Array(target.bonusSixes || 0).fill(6)];
      if (GameCore.isStraight(target.dice, target.roleId)) {
        player.peek = { targetId: target.id, face: 0 };
        player.privateResult = `窥骰：${target.name} 是顺子，什么都不算；本局不能开他/她。`;
        break;
      }
      const face = GameCore.mostCommonFace(visibleDice);
      player.peek = { targetId: target.id, face };
      player.privateResult = `窥骰：${target.name} 的骰子里 ${face} 点最多；本局不能开他/她。`;
      break;
    }
    case 'YAO_JI': {
      const ones = target.dice.filter(die => die === 1).length;
      const removed = Math.min(2, ones);
      let keptOnes = 0;
      target.dice = target.dice.filter(die => {
        if (die !== 1) return true;
        keptOnes += 1;
        return keptOnes > removed;
      });
      player.privateResult = `偷骰废骰：废掉 ${target.name} ${removed} 颗一点。`;
      break;
    }
    case 'MAGICIAN': {
      if (!player.dice.length || !target.dice.length) return { error: '双方都要有骰子才能换位。' };
      const mine = Number(payload.selfDie);
      if (!Number.isInteger(mine) || mine < 0 || mine >= player.dice.length) {
        return { error: '请先选择你要换出的那颗骰子。' };
      }
      const theirs = randomInt(target.dice.length);
      [player.dice[mine], target.dice[theirs]] = [target.dice[theirs], player.dice[mine]];
      player.privateResult = `盅中换位：你的第 ${mine + 1} 颗骰子与 ${target.name} 随机互换了一颗。`;
      break;
    }
    case 'DRUNKARD':
    case 'ALCHEMIST':
    case 'GIANTBABY':
    case 'KILLJOY':
      return { error: '这个角色是被动技能，不需要发动。' };
    default:
      return { error: '这个角色没有主动技能。' };
  }

  player.skillUses[player.roleId] = true;
  pushNotice(room, `${player.name}（${role.name}）发动了技能「${role.ability}」`);
  if (extraNotice) pushNotice(room, extraNotice);
  return { ok: true };
}

function runAction(room, player, payload) {
  if (room.status !== 'playing') return { error: '对局还没开始。' };
  if (room.opened) return { error: '本局已经开盅结算了。' };

  player.privateResult = '';

  if (payload.type === 'roll') {
    if (room.rolled.has(player.id)) return { error: '本局已经摇过骰子了。' };
    const count = player.dice.length || GameCore.diceCountFor(player.roleId);
    player.dice = GameCore.createDice(count);
    room.rolled.add(player.id);
    return { ok: true };
  }

  if (payload.type === 'open') {
    if (!allPlayersRolled(room)) return { error: '等所有玩家都摇完骰子后才能开盅。' };
    // 规则调整：点「开」直接亮出全场骰子，不再选择开谁；本阶段只做展示，不结算输赢
    room.opened = true;
    room.openedBy = player.id;
    room.openedByName = player.name;
    room.settlement = [];
    pushNotice(room, `${player.name} 点开：全场骰子已亮出`);
    return { ok: true };
  }

  if (payload.type === 'skill') {
    return useSkill(room, player, payload);
  }

  return { error: '未知操作。' };
}

function removeStream(res) {
  for (const [code, clients] of streams) {
    for (const client of clients) {
      if (client.res === res) {
        clients.delete(client);
        if (!clients.size) streams.delete(code);
        return client;
      }
    }
  }
  return null;
}

function addStream(room, player, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');

  if (!streams.has(room.code)) streams.set(room.code, new Set());
  const client = { res, playerId: player.id };
  streams.get(room.code).add(client);

  player.connected = true;
  touch(room);
  writeEvent(res, 'snapshot', snapshotFor(room, player.id));
  broadcast(room);

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) { /* 已断开 */ }
  }, 25000);

  const cleanup = () => {
    clearInterval(heartbeat);
    const removed = removeStream(res);
    if (!removed) return;
    const currentRoom = rooms.get(room.code);
    const currentPlayer = currentRoom?.players.find(item => item.id === removed.playerId);
    if (currentPlayer) {
      const stillOnline = [...(streams.get(room.code) || [])]
        .some(item => item.playerId === currentPlayer.id);
      currentPlayer.connected = stillOnline;
      if (currentRoom) broadcast(currentRoom);
    }
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    try {
      if (req.method === 'GET' && pathname === '/api/roles') {
        return send(res, 200, { roles: GameCore.ROLES });
      }

      if (req.method === 'POST' && pathname === '/api/rooms') {
        const body = await readBody(req);
        const name = cleanName(body.name);
        if (!name) return send(res, 400, { error: '请先填写玩家昵称。' });
        if (body.roleId && !GameCore.isValidRole(body.roleId)) return send(res, 400, { error: '角色选择无效。' });
        if (body.mode !== undefined && !GameCore.isValidMode(body.mode)) return send(res, 400, { error: '玩法选择无效。' });
        const player = createPlayer(name, body.roleId);
        const room = createRoom(player, body.mode);
        return send(res, 201, {
          code: room.code,
          playerId: player.id,
          token: player.token,
          snapshot: snapshotFor(room, player.id)
        });
      }

      const joinMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/join$/);
      if (req.method === 'POST' && joinMatch) {
        const room = rooms.get(joinMatch[1]);
        if (!room) return send(res, 404, { error: '找不到这个房间，检查一下房间码。' });
        const body = await readBody(req);
        if (body.playerId && body.token) {
          const existing = findPlayer(room, body.playerId, body.token);
          if (existing) {
            touch(room);
            return send(res, 200, {
              code: room.code,
              playerId: existing.id,
              token: existing.token,
              snapshot: snapshotFor(room, existing.id)
            });
          }
        }
        // 断线/误退出的玩家凭「昵称 + 房间码」找回原座位（角色、分数、骰子、对局进度都保留）
        const name = cleanName(body.name);
        const seat = name ? room.players.find(item => item.name === name && !item.connected) : null;
        if (seat) {
          touch(room);
          return send(res, 200, {
            code: room.code,
            playerId: seat.id,
            token: seat.token,
            rejoin: true,
            snapshot: snapshotFor(room, seat.id)
          });
        }
        if (room.status === 'playing') return send(res, 409, { error: '这局已经开始了，等下一局再加入。' });
        if (room.players.length >= GameCore.MAX_PLAYERS) return send(res, 409, { error: `房间已满，最多 ${GameCore.MAX_PLAYERS} 位玩家。` });
        if (!name) return send(res, 400, { error: '请先填写玩家昵称。' });
        if (body.roleId && !GameCore.isValidRole(body.roleId)) return send(res, 400, { error: '角色选择无效。' });
        if (room.players.some(item => item.name === name)) return send(res, 409, { error: '这个昵称已经有人用了，换一个吧。' });
        // 想选的角色被占用时自动换一个未使用的角色，保证大厅内角色不重复
        const player = createPlayer(name, body.roleId, room.players);
        player.seat = room.players.length;
        room.players.push(player);
        touch(room);
        pushNotice(room, `${name} 加入了房间`);
        broadcast(room);
        return send(res, 201, {
          code: room.code,
          playerId: player.id,
          token: player.token,
          snapshot: snapshotFor(room, player.id)
        });
      }

      const roomMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})$/);
      if (req.method === 'GET' && roomMatch) {
        const room = rooms.get(roomMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const player = findPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const eventMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/events$/);
      if (req.method === 'GET' && eventMatch) {
        const room = rooms.get(eventMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const player = findPlayer(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        return addStream(room, player, res);
      }

      const readyMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/ready$/);
      if (req.method === 'POST' && readyMatch) {
        const room = rooms.get(readyMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局已经开始了。' });
        player.ready = Boolean(body.ready);
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const roleMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/role$/);
      if (req.method === 'POST' && roleMatch) {
        const room = rooms.get(roleMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.mode === GameCore.MODES.PLAIN) return send(res, 409, { error: '当前是不带角色玩法，不能选择角色。' });
        if (!GameCore.isValidRole(body.roleId)) return send(res, 400, { error: '角色选择无效。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局中不能更换角色，本局结束后会重新随机分配。' });
        if (room.players.some(item => item.id !== player.id && item.roleId === body.roleId)) {
          return send(res, 409, { error: '这个角色已经被其他玩家选择了，换一个吧。' });
        }
        player.roleId = body.roleId;
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const modeMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/mode$/);
      if (req.method === 'POST' && modeMatch) {
        const room = rooms.get(modeMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.hostId !== player.id) return send(res, 403, { error: '只有房主可以切换玩法。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局开始后不能切换玩法。' });
        if (!GameCore.isValidMode(body.mode)) return send(res, 400, { error: '玩法选择无效。' });
        if (room.mode !== body.mode) {
          room.mode = body.mode;
          touch(room);
          broadcast(room);
        }
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const rotateMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/rotate$/);
      if (req.method === 'POST' && rotateMatch) {
        const room = rooms.get(rotateMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.hostId !== player.id) return send(res, 403, { error: '只有房主可以设置换角色频率。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局开始后不能修改换角色频率。' });
        const every = Number(body.rotateEvery);
        if (!Number.isInteger(every) || every < 1 || every > 20) {
          return send(res, 400, { error: '换角色频率无效。' });
        }
        room.rotateEvery = every;
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const swapMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/seat-swap$/);
      if (req.method === 'POST' && swapMatch) {
        const room = rooms.get(swapMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局开始后不能再交换座位。' });
        const target = room.players.find(item => item.id === body.targetId);
        if (!target || target.id === player.id) return send(res, 400, { error: '找不到可以交换座位的玩家。' });
        if (!target.connected) return send(res, 409, { error: `${target.name} 不在线，等他回到房间再申请交换。` });
        const mine = (room.seatRequests || []).filter(item => item.fromId === player.id);
        const same = mine.find(item => item.toId === target.id);
        // 先把本人的旧申请清掉：点同一个人就是取消申请
        room.seatRequests = room.seatRequests.filter(item => item.fromId !== player.id);
        if (same) {
          touch(room);
          broadcast(room);
          return send(res, 200, { cancelled: true, snapshot: snapshotFor(room, player.id) });
        }
        room.seatRequests.push({ id: (room.seatReqSeq = (room.seatReqSeq || 0) + 1), fromId: player.id, toId: target.id });
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const swapReplyMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/seat-swap\/respond$/);
      if (req.method === 'POST' && swapReplyMatch) {
        const room = rooms.get(swapReplyMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        const request = (room.seatRequests || []).find(item => item.id === Number(body.requestId));
        if (!request) return send(res, 404, { error: '这个交换申请已经失效了。' });
        if (request.toId !== player.id) return send(res, 403, { error: '这条交换申请不是发给你的。' });
        const from = room.players.find(item => item.id === request.fromId);
        room.seatRequests = room.seatRequests.filter(item => item.id !== request.id
          && item.fromId !== request.fromId && item.toId !== request.fromId
          && item.fromId !== request.toId && item.toId !== request.toId);
        if (room.status !== 'lobby') {
          touch(room);
          broadcast(room);
          return send(res, 409, { error: '对局已经开始了，交换申请已失效。' });
        }
        if (body.accept && from) {
          if (swapSeats(room, from, player)) {
            pushNotice(room, `${player.name} 与 ${from.name} 交换了座位`);
          }
        } else if (from) {
          pushNotice(room, `${player.name} 拒绝了 ${from.name} 的座位交换申请`);
        }
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const startMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/start$/);
      if (req.method === 'POST' && startMatch) {
        const room = rooms.get(startMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        if (room.hostId !== player.id) return send(res, 403, { error: '只有房主可以开始对局。' });
        if (room.status !== 'lobby') return send(res, 409, { error: '对局已经开始了。' });
        if (room.players.length < GameCore.MIN_PLAYERS) return send(res, 409, { error: `至少要 ${GameCore.MIN_PLAYERS} 位玩家才能开始。` });
        if (!room.players.every(item => item.ready)) return send(res, 409, { error: '还有玩家没有准备。' });
        room.status = 'playing';
        room.round = 0;
        deal(room);
        const startNotice = `第 1 局开始，从 ${room.players[0].name} 开始喊数`;
        pushNotice(room, startNotice);
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const nextMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/next-round$/);
      if (req.method === 'POST' && nextMatch) {
        const room = rooms.get(nextMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        // 任意已入座玩家都能开下一局（findPlayer 已校验身份）
        if (room.status !== 'playing' || !room.opened) return send(res, 409, { error: '先完成本局开盅结算。' });
        const rotated = deal(room);
        if (room.mode === GameCore.MODES.PLAIN) {
          pushNotice(room, `第 ${room.round} 局开始`);
        } else if (rotated) {
          const roster = room.players.map(item => `${item.name}=${roleName(item.roleId)}`).join('、');
          pushNotice(room, `第 ${room.round} 局开始，角色已重新随机分配：${roster}`);
        } else {
          const every = Math.max(1, Number(room.rotateEvery) || 5);
          const nextAt = (Math.floor((room.round - 1) / every) + 1) * every + 1;
          pushNotice(room, `第 ${room.round} 局开始，角色沿用上一局，第 ${nextAt} 局再换角色`);
        }
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      const leaveMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/leave$/);
      if (req.method === 'POST' && leaveMatch) {
        const room = rooms.get(leaveMatch[1]);
        if (!room) return send(res, 200, { ok: true });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 200, { ok: true });
        // 不再直接删座位：断线/误退出后靠「昵称 + 房间码」就能回来，对局不丢
        player.connected = false;
        room.seatRequests = (room.seatRequests || [])
          .filter(item => item.fromId !== player.id && item.toId !== player.id);
        const stillHere = room.players.some(item => item.id !== player.id && item.connected);
        if (!stillHere) {
          // 所有人都离开这个房间了，才彻底回收
          rooms.delete(room.code);
          streams.delete(room.code);
          return send(res, 200, { ok: true, roomClosed: true });
        }
        if (room.hostId === player.id) {
          const heir = room.players.find(item => item.connected && item.id !== player.id);
          if (heir) room.hostId = heir.id;
        }
        pushNotice(room, `${player.name} 暂时离开，座位保留`);
        touch(room);
        broadcast(room);
        return send(res, 200, { ok: true });
      }

      const actionMatch = pathname.match(/^\/api\/rooms\/([0-9]{6})\/action$/);
      if (req.method === 'POST' && actionMatch) {
        const room = rooms.get(actionMatch[1]);
        if (!room) return send(res, 404, { error: '房间不存在或服务刚重启。' });
        const body = await readBody(req);
        const player = findPlayer(room, body.playerId, body.token);
        if (!player) return send(res, 403, { error: '身份已失效，请重新加入房间。' });
        const result = runAction(room, player, body);
        if (result.error) return send(res, 400, { error: result.error });
        touch(room);
        broadcast(room);
        return send(res, 200, { snapshot: snapshotFor(room, player.id) });
      }

      return send(res, 404, { error: '没有这个接口。' });
    } catch (error) {
      return send(res, 400, { error: error.message || '请求失败。' });
    }
  }

  const requested = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.resolve(PUBLIC_DIR, requested);
  if (!file.startsWith(`${PUBLIC_DIR}${path.sep}`) && file !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (error, data) => {
    if (error) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const type = mimeTypes[path.extname(file).toLowerCase()] || 'application/octet-stream';
    // 本地联调频繁改样式/脚本：静态资源一律不缓存，避免浏览器拿着旧 CSS/JS
    const headers = {
      'Content-Type': type,
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache',
      Expires: '0'
    };
    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer(handleRequest);

// 定期清理长期没人活动的房间
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updatedAt > ROOM_TTL) {
      for (const client of streams.get(code) || []) {
        try { client.res.end(); } catch (_) { /* 忽略 */ }
      }
      streams.delete(code);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`骰盅大乱斗已启动：http://localhost:${PORT}`);
  if (LEGACY_PORT && LEGACY_PORT !== PORT) startLegacyPort(LEGACY_PORT);
});

// 旧的 3000 端口继续可用，方便书签和局域网里已经打开的地址
function startLegacyPort(port) {
  const legacy = http.createServer(handleRequest);
  legacy.on('error', (error) => {
    const hint = error.code === 'EADDRINUSE' ? '该端口已被占用，已跳过' : error.message;
    console.log(`兼容地址 ${port} 未启用：${hint}（不影响 http://localhost:${PORT}）`);
  });
  legacy.listen(port, '0.0.0.0', () => {
    console.log(`兼容地址可用：http://localhost:${port}`);
  });
}
