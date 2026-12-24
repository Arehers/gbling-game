// ============================================================
// 骰盅大乱斗 · 共享规则模块
// 浏览器与 Node 服务端共用：角色目录、骰子生成、喊数校验、开盅结算
// ============================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GameCore = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  const MIN_PLAYERS = 2;
  const MAX_PLAYERS = 5;

  const ROLES = [
    { id: 'YAO_JI', name: '幺鸡', title: '骰盅小克星', ability: '偷骰废骰', img: 'cards/opt/yaoji-human.jpg', icon: '🤠', mark: '偷', effect: '指定一位对手，废掉其两颗一点骰子；每局一次。' },
    { id: 'SIX_KING', name: '6子王', title: '六六大顺本人', ability: '王者加二', img: 'cards/opt/sixking-human.jpg', icon: '🤵', mark: '+2', effect: '每局一次：发动后骰盅默认多出两颗 6 点，与喊什么点数无关。' },
    { id: 'MAGICIAN', name: '魔术师', title: '骰子去哪儿了', ability: '盅中换位', img: 'cards/opt/magician-human.jpg', icon: '🎩', mark: '换', effect: '选择一名玩家，随机互换双方各一颗骰子。' },
    { id: 'JESTER', name: '小丑', title: '运气说变就变', ability: '骰运变色', img: 'cards/opt/jester-human.jpg', icon: '🎭', mark: '代', effect: '随机改变自己一颗骰子的点数；失去豹子规则。' },
    { id: 'ORACLE', name: '先知', title: '我看见六了', ability: '最大点数预知', img: 'cards/opt/oracle-human.jpg', icon: '🔮', mark: '知', effect: '知晓全场最高点数；代价是自己永久少一颗骰子。' },
    { id: 'ECHO', name: '回音', title: '照着上家喊', ability: '回音跟喊', img: 'cards/opt/echo-human.jpg', icon: '🗣️', mark: '回', effect: '每局一次：保持上家喊数，或减一并换点；不能减一同点。' },
    { id: 'BLIND', name: '盲目者', title: '只在开盅见分晓', ability: '盲骰', img: 'cards/opt/blind-human.jpg', icon: '🎲', mark: '盲', effect: '固定六骰；开盅前隐藏。纯豹子九个，其他豹子八个。' },
    { id: 'PEEKER', name: '窥子', title: '暗中窥得一眼', ability: '窥骰', img: 'cards/opt/peeker-human.jpg', icon: '🕵️', mark: '窥', effect: '查看目标骰子众数；并列随机。本局不能开该玩家。' },
    { id: 'GAMBLER', name: '赌徒', title: '再摇一次定输赢', ability: '孤注一掷', img: 'cards/opt/gambler-human.jpg', icon: '🎲', mark: '摇', effect: '主动重摇全部骰子，结果随机；每局一次。' },
    { id: 'DRUNKARD', name: '酒鬼', title: '越喝越上头', ability: '千杯不醉', img: 'cards/opt/drunkard-human.jpg', avatar: 'cards/opt/drunkard-avatar.jpg', icon: '🍺', mark: '酒', passive: true, effect: '被动：你参与的开盅结算，输家额外罚 1 杯酒。' },
    { id: 'ALCHEMIST', name: '炼金术士', title: '以六代一', ability: '点石成金', img: 'cards/opt/alchemist-human.jpg', icon: '⚗️', mark: '炼', passive: true, effect: '被动：6 点可以当 1 点使用（等同万能）。代价：永远不会出现豹子。' },
    { id: 'GIANTBABY', name: '巨婴', title: '哭给你看', ability: '巨婴索抱', img: 'cards/opt/giantbaby-human.jpg', icon: '🍼', mark: '婴', passive: true, effect: '被动：你输掉本局时，可以拉一位玩家一起喝下同等杯数（线下结算）。' },
    { id: 'KILLJOY', name: '扫兴大王', title: '一盆冷水', ability: '扫兴一减', img: 'cards/opt/killjoy-human.jpg', icon: '👑', mark: '扫', passive: true, effect: '被动：全场 1 点数量达到「玩家人数+2」时，该次结算总数减 2。' },
    { id: 'AVENGER', name: '复仇者', title: '这账我记下了', ability: '记仇一击', img: 'cards/opt/avenger-human.jpg', icon: '🩸', mark: '仇', passive: true, effect: '被动：被开且输掉后，开你的人头像旁出现「仇」标记；该玩家下一局输掉时多罚 1 杯。' }
  ];

  const ROLE_MAP = Object.fromEntries(ROLES.map(role => [role.id, role]));

  function getRole(roleId) {
    return ROLE_MAP[roleId] || null;
  }

  function isValidRole(roleId) {
    return Boolean(ROLE_MAP[roleId]);
  }

  // 盲目者固定 6 颗，其余角色 5 颗
  function diceCountFor(roleId) {
    return roleId === 'BLIND' ? 6 : 5;
  }

  function createDice(count) {
    return Array.from({ length: count }, () => Math.floor(Math.random() * 6) + 1);
  }

  // 校验新喊数是否高于上家：个数变大，或个数相同点数变大
  // 回音例外：保持上家喊数，或个数减一并更换点数
  function validateBid(previous, next, roleId) {
    const count = Number(next?.count);
    const face = Number(next?.face);
    if (!Number.isInteger(count) || count < 1 || count > 30) return { ok: false, error: '喊的个数不合法。' };
    if (!Number.isInteger(face) || face < 1 || face > 6) return { ok: false, error: '喊的点数不合法。' };
    if (!previous) return { ok: true };

    if (roleId === 'ECHO') {
      const keep = count === previous.count && face === previous.face;
      const lowerAndChange = count === previous.count - 1 && face !== previous.face;
      if (keep || lowerAndChange) return { ok: true };
      return { ok: false, error: '回音被动：只能保持上家喊数，或个数减一并更换点数。' };
    }

    const higher = count > previous.count || (count === previous.count && face > previous.face);
    return higher ? { ok: true } : { ok: false, error: '喊数必须比上家大：个数更多，或个数相同点数更大。' };
  }

  // 目标骰子里数量最多的点数；并列随机取一个
  function mostCommonFace(dice) {
    const counts = Array(6).fill(0);
    (dice || []).forEach(face => { if (face >= 1 && face <= 6) counts[face - 1]++; });
    const max = Math.max(...counts);
    if (!max) return 0;
    const candidates = counts.flatMap((count, index) => (count === max ? [index + 1] : []));
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  // 豹子：整盅骰子点数完全相同才算
  // 5 颗：普通豹子算 6 个，全 6 算 7 个
  // 6 颗（盲目者）：普通豹子算 8 个，全 6 算 9 个
  function leopardScore(diceCount, allSix) {
    if (diceCount >= 6) return allSix ? 9 : 8;
    if (diceCount === 5) return allSix ? 7 : 6;
    return diceCount + 1;
  }

  // 顺子：5 颗或 6 颗点数全不相同（如 12345、23456、123456），整手按 0 计算
  function isStraight(dice) {
    const list = dice || [];
    if (list.length < 5) return false;
    return new Set(list).size === list.length;
  }

  // 单个玩家在某个点数上贡献的个数
  // - 顺子（全不同）：本手什么都不算，0 个
  // - 不斋且喊的不是 1：1 点当万能骰
  // - 斋：只算实际点数，1 不再万能
  // - 豹子只在整盅完全相同时成立，且只按基础骰判断
  // - 6子王技能追加的 6 点单独计入，不参与豹子判断
  function countPlayerForFace(player, face, zhai) {
    const base = (player?.dice || []).slice();
    const bonus = Math.max(0, Number(player?.bonusSixes) || 0);
    const alchemist = player?.roleId === 'ALCHEMIST';
    const wildEnabled = !zhai && face !== 1;
    // 炼金术士的 6 点等同于万能 1；斋喊 1 时也当 1 点算
    const sixAsWild = alchemist && (wildEnabled || face === 1);
    if (isStraight(base)) {
      return { total: 0, leopard: false, wild: 0, bonus, straight: true };
    }
    // 炼金术士没有豹子
    const allSame = !alchemist && base.length > 0 && base.every(die => die === base[0]);
    let total = 0;
    let leopard = false;
    let wild = 0;

    if (allSame) {
      const sameFace = base[0];
      const sameAsBid = sameFace === face;
      const wildMatch = wildEnabled && sameFace === 1;
      if (sameAsBid || wildMatch) {
        leopard = true;
        total = leopardScore(base.length, sameFace === 6 && face === 6);
        if (wildMatch) wild = base.length;
      }
    }

    if (!leopard) {
      for (const die of base) {
        if (die === face) total += 1;
        else if (sixAsWild && die === 6) { total += 1; wild += 1; }
        else if (wildEnabled && die === 1) { total += 1; wild += 1; }
      }
    }

    if (face === 6) total += bonus;
    return { total, leopard, wild, bonus, straight: false };
  }

  // 开盅结算：统计全场该点数的实际个数
  // 够数 → 开盅者输；不够 → 被开者输
  // bid 用来判断被开者喊数时是否喊了“斋”
  function settleOpen(players, openerId, claims, bid) {
    const opener = players.find(player => player.id === openerId);
    // 扫兴大王：统计全场真实 1 点数量
    const onesOnTable = players.reduce(
      (sum, player) => sum + (player.dice || []).filter(die => die === 1).length, 0
    );
    const killjoy = players.find(player => player.roleId === 'KILLJOY');
    return claims.map(claim => {
      const target = players.find(player => player.id === claim.targetId);
      const zhai = Boolean(claim.zhai !== undefined
        ? claim.zhai
        : (bid && bid.playerId === claim.targetId && Number(bid.face) === Number(claim.face) && bid.zhai));
      const parts = players.map(player => countPlayerForFace(player, Number(claim.face), zhai));
      const rawTotal = parts.reduce((sum, part) => sum + part.total, 0);
      // 扫兴大王：1 点数量达到「人数+2」时本次结算总数减 2（斋喊 1 也生效）
      const killjoyActive = Boolean(killjoy)
        && onesOnTable >= players.length + 2
        && (!zhai || Number(claim.face) === 1);
      const killjoyCut = killjoyActive ? 2 : 0;
      const total = Math.max(0, rawTotal - killjoyCut);
      const leopardPlayers = players
        .filter((player, index) => parts[index].leopard)
        .map(player => player.name);
      const straightPlayers = players
        .filter((player, index) => parts[index].straight)
        .map(player => player.name);
      const claimTrue = total >= Number(claim.count);
      const loserId = claimTrue ? openerId : claim.targetId;
      const loser = players.find(player => player.id === loserId);
      const drunkards = [];
      if (opener && opener.roleId === 'DRUNKARD') drunkards.push(opener.name);
      if (target && target.roleId === 'DRUNKARD' && target.id !== openerId) drunkards.push(target.name);
      return {
        targetId: claim.targetId,
        openerId,
        name: target ? target.name : '对手',
        face: Number(claim.face),
        count: Number(claim.count),
        total,
        rawTotal,
        killjoyCut,
        onesOnTable,
        zhai,
        wild: parts.reduce((sum, part) => sum + part.wild, 0),
        leopard: leopardPlayers.length > 0,
        leopardPlayers,
        straight: straightPlayers.length > 0,
        straightPlayers,
        claimTrue,
        loserId,
        extraCups: drunkards.length,
        penaltyNote: drunkards.length ? `${drunkards.join('、')}（酒鬼）让输家额外罚 ${drunkards.length} 杯` : ''
      };
    });
  }

  function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  // 随机抽取互不重复的角色 ID
  function randomUniqueRoles(count) {
    return shuffle(ROLES).slice(0, Math.max(0, count)).map(role => role.id);
  }

  return {
    MIN_PLAYERS,
    MAX_PLAYERS,
    ROLES,
    ROLE_MAP,
    getRole,
    isValidRole,
    diceCountFor,
    createDice,
    validateBid,
    mostCommonFace,
    countPlayerForFace,
    leopardScore,
    isStraight,
    settleOpen,
    randomUniqueRoles
  };
});
