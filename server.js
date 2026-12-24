// ============================================================
// 骰盅大乱斗 · 联机服务端
// 零外部依赖：静态资源 + 房间 API + SSE 实时快照
// ============================================================
const http = require('node:http');
const { randomInt, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const GameCore = require('./public/game-core.js');

const PORT = Number(process.env.PORT || 3000);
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

function createRoom(player) {
  const room = {
    code: roomCode(),
    hostId: player.id,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: 'lobby',
    round: 0,
    players: [player],
    turnIndex: 0,
    bid: null,
    opened: false,
    settlement: [],
    rolled: new Set(),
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

function orderedPlayers(room, viewerId) {
  const viewer = room.players.find(player => player.id === viewerId);
  if (!viewer) return room.players.slice();
  return [viewer, ...room.players.filter(player => player.id !== viewerId)];
}

function snapshotFor(room, viewerId) {
  const viewer = room.players.find(player => player.id === viewerId);
  const ordered = orderedPlayers(room, viewerId);
  const allRolled = room.status === 'playing'
    && room.players.length > 0
    && room.players.every(player => room.rolled.has(player.id));
  return {
    code: room.code,
    status: room.status,
    hostId: room.hostId,
    selfId: viewerId,
    round: room.round,
    minPlayers: GameCore.MIN_PLAYERS,
    maxPlayers: GameCore.MAX_PLAYERS,
    players: ordered.map((player, index) => {
      const bonus = player.bonusSixes || 0;
      // 未摇骰不下发点数；盲者开盅前连自己也不能收到点数，避免前端或控制台泄露
      const canSeeDice = room.opened || (
        player.id === viewerId && room.rolled.has(player.id) && player.roleId !== 'BLIND'
      );
      const dice = canSeeDice ? [...player.dice, ...Array(bonus).fill(6)] : null;
      return {
        id: player.id,
        name: player.name,
        roleId: player.roleId,
        roleName: roleName(player.roleId),
        seat: index,
        ready: player.ready,
        connected: player.connected,
        host: player.id === room.hostId,
        diceCount: player.dice.length + bonus,
        bonusSixes: bonus,
        dice,
        rolled: room.rolled.has(player.id),
        score: player.score || 0,
        peeked: viewer && viewer.peek && viewer.peek.targetId === player.id ? viewer.peek.face : null,
        skillUsed: Boolean(player.skillUses[player.roleId]),
        grudge: Boolean(player.grudge)
      };
    }),
    turnPlayerId: null,
    bid: room.bid,
    opened: room.opened,
    settlement: room.settlement,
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
  if (room.round === 0) {
    ensureUniqueLobbyRoles(room);
  } else {
    // 每一局结束后重新随机分配角色，保证同一局内每个玩家角色不重复
    const roleIds = GameCore.randomUniqueRoles(room.players.length);
    room.players.forEach((player, index) => { player.roleId = roleIds[index]; });
  }
  room.round += 1;
  room.players.forEach(player => {
    player.dice = GameCore.createDice(GameCore.diceCountFor(player.roleId));
    player.bonusSixes = 0;
    player.skillUses = {};
    player.peek = null;
    player.privateResult = '';
    player.ready = true;
  });
  room.turnIndex = 0;
  room.bid = null;
  room.opened = false;
  room.settlement = [];
  room.rolled = new Set();
}

function findPlayer(room, playerId, token) {
  return room.players.find(player => player.id === playerId && player.token === token) || null;
}

function resetToLobby(room, text) {
  room.status = 'lobby';
  room.round = 0;
  room.turnIndex = 0;
  room.bid = null;
  room.opened = false;
  room.settlement = [];
  room.rolled = new Set();
  room.players.forEach(player => {
    player.ready = false;
    player.dice = [];
    player.bonusSixes = 0;
    player.skillUses = {};
    player.peek = null;
    player.privateResult = '';
  });
  if (text) pushNotice(room, text);
}

function useSkill(room, player, payload) {
  const role = GameCore.getRole(player.roleId);
  if (!role) return { error: '角色无效。' };
  if (!allPlayersRolled(room)) return { error: '等所有玩家都摇完骰子后才能发动技能。' };
  if (player.skillUses[player.roleId]) return { error: '这个技能本局已经用过了。' };
  const target = room.players.find(item => item.id === payload.targetId && item.id !== player.id);
  const needTarget = ['YAO_JI', 'MAGICIAN', 'PEEKER'].includes(player.roleId);
  if (needTarget && !target) return { error: '请选择一名对手。' };

  switch (player.roleId) {
    case 'GAMBLER': {
      player.dice = GameCore.createDice(player.dice.length || GameCore.diceCountFor(player.roleId));
      player.privateResult = '孤注一掷：你的骰子已全部重摇。';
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
      const allDice = room.players.flatMap(item => [
        ...item.dice,
        ...Array(item.bonusSixes || 0).fill(6)
      ]);
      const highest = allDice.length ? Math.max(...allDice) : 0;
      if (player.dice.length > 1) player.dice.pop();
      player.privateResult = `最大点数预知：全场最高骰点是 ${highest} 点；你少一颗骰子。`;
      break;
    }
    case 'PEEKER': {
      const visibleDice = [...target.dice, ...Array(target.bonusSixes || 0).fill(6)];
      if (GameCore.isStraight(target.dice)) {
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
    case 'AVENGER':
      return { error: '这个角色是被动技能，不需要发动。' };
    default:
      return { error: '这个角色没有主动技能。' };
  }

  player.skillUses[player.roleId] = true;
  pushNotice(room, `${player.name}（${role.name}）发动了技能「${role.ability}」`);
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
    const claims = Array.isArray(payload.claims) ? payload.claims : [];
    if (!claims.length) return { error: '请先选择要开的玩家。' };
    const seen = new Set();
    const cleaned = [];
    for (const claim of claims) {
      const target = room.players.find(item => item.id === claim.targetId);
      if (!target || target.id === player.id) return { error: '开盅目标无效。' };
      if (seen.has(target.id)) return { error: '同一个玩家不能重复开。' };
      if (player.peek && player.peek.targetId === target.id) return { error: `窥子限制：本局不能开 ${target.name}。` };
      const face = Number(claim.face);
      const count = Number(claim.count);
      if (!Number.isInteger(face) || face < 1 || face > 6) return { error: '请输入对方喊的点数。' };
      if (!Number.isInteger(count) || count < 1 || count > 60) return { error: '请输入对方的喊数个数。' };
      seen.add(target.id);
      cleaned.push({ targetId: target.id, face, count, zhai: Boolean(claim.zhai) });
    }
    const settlement = GameCore.settleOpen(room.players, player.id, cleaned, room.bid);
    room.settlement = settlement;
    room.opened = true;
    // 复仇者：上一局被记仇的人这一局若输掉，额外罚 1 杯（标记只存一局）
    for (const item of settlement) {
      if (!item.loserId) continue;
      const loser = room.players.find(p => p.id === item.loserId);
      if (!loser || !loser.grudge || loser.grudge.round >= room.round) continue;
      item.extraCups = (item.extraCups || 0) + 1;
      item.revengeCup = 1;
      item.penaltyNote = `${item.penaltyNote ? `${item.penaltyNote}；` : ''}复仇者的「仇」标记让 ${loser.name} 多罚 1 杯`;
      loser.grudge = null;
    }
    // 复仇者被开且输掉 → 给开他的人记仇，下一局生效
    for (const item of settlement) {
      if (!item.loserId || item.loserId !== item.targetId) continue;
      const loser = room.players.find(p => p.id === item.loserId);
      if (!loser || loser.roleId !== 'AVENGER') continue;
      const opener = room.players.find(p => p.id === item.openerId);
      if (!opener || opener.id === loser.id) continue;
      opener.grudge = { fromId: loser.id, fromName: loser.name, round: room.round };
    }
    // 过期没用掉的记仇标记清除
    for (const item of room.players) {
      if (item.grudge && item.grudge.round < room.round) item.grudge = null;
    }
    // 计分：每输一次罚 1 杯，酒鬼与复仇标记各自再额外 1 杯，累计成负数分数
    for (const item of settlement) {
      if (!item.loserId) continue;
      const loser = room.players.find(p => p.id === item.loserId);
      if (loser) loser.score = (loser.score || 0) - (1 + (item.extraCups || 0));
    }
    const summary = settlement.map(item => {
      const loser = room.players.find(p => p.id === item.loserId);
      const loserName = loser ? loser.name : '玩家';
      const tags = [
        item.zhai ? '斋' : '',
        item.straight ? `顺子${item.straightPlayers.length ? '·' + item.straightPlayers.join('/') : ''}` : '',
        item.leopard ? `豹子${item.leopardPlayers.length ? '·' + item.leopardPlayers.join('/') : ''}` : '',
        item.killjoyCut ? `扫兴-${item.killjoyCut}` : '',
        item.revengeCup ? '仇+1杯' : '',
        item.extraCups ? `酒鬼+${item.extraCups}杯` : ''
      ].filter(Boolean).join('，');
      return `开${item.name}：${item.count}个${item.face}点${tags ? `（${tags}）` : ''}，全场${item.total}个 → ${loserName}输`;
    }).join('；');
    pushNotice(room, `${player.name} 开盅：${summary}`);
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

const server = http.createServer(async (req, res) => {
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
        const player = createPlayer(name, body.roleId);
        const room = createRoom(player);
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
        if (room.status === 'playing') return send(res, 409, { error: '这局已经开始了，等下一局再加入。' });
        if (room.players.length >= GameCore.MAX_PLAYERS) return send(res, 409, { error: `房间已满，最多 ${GameCore.MAX_PLAYERS} 位玩家。` });
        const name = cleanName(body.name);
        if (!name) return send(res, 400, { error: '请先填写玩家昵称。' });
        if (body.roleId && !GameCore.isValidRole(body.roleId)) return send(res, 400, { error: '角色选择无效。' });
        if (room.players.some(item => item.name === name)) return send(res, 409, { error: '这个昵称已经有人用了，换一个吧。' });
        // 想选的角色被占用时自动换一个未使用的角色，保证大厅内角色不重复
        const player = createPlayer(name, body.roleId, room.players);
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
        pushNotice(room, `第 1 局开始，从 ${room.players[0].name} 开始喊数`);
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
        if (room.hostId !== player.id) return send(res, 403, { error: '只有房主可以开始下一局。' });
        if (room.status !== 'playing' || !room.opened) return send(res, 409, { error: '先完成本局开盅结算。' });
        deal(room);
        const roster = room.players.map(item => `${item.name}=${roleName(item.roleId)}`).join('、');
        pushNotice(room, `第 ${room.round} 局开始，角色已重新随机分配：${roster}`);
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
        room.players = room.players.filter(item => item.id !== player.id);
        if (!room.players.length) {
          rooms.delete(room.code);
          streams.delete(room.code);
          return send(res, 200, { ok: true });
        }
        if (room.hostId === player.id) room.hostId = room.players[0].id;
        if (room.status === 'playing') resetToLobby(room, `${player.name} 离开了房间，对局已重置`);
        else pushNotice(room, `${player.name} 离开了房间`);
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
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
    res.writeHead(200, headers);
    res.end(data);
  });
});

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
});
