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
    { id: 'SIX_KING', name: '6子王', title: '六六大顺本人', ability: '王者加二', img: 'cards/opt/sixking-human.jpg', icon: '🤵', mark: '+2', effect: '喊 6 时可选择让计数额外增加 2。' },
    { id: 'MAGICIAN', name: '魔术师', title: '骰子去哪儿了', ability: '盅中换位', img: 'cards/opt/magician-human.jpg', icon: '🎩', mark: '换', effect: '选择一名玩家，随机互换双方各一颗骰子。' },
    { id: 'JESTER', name: '小丑', title: '运气说变就变', ability: '骰运变色', img: 'cards/opt/jester-human.jpg', icon: '🎭', mark: '代', effect: '随机改变自己一颗骰子的点数；失去豹子规则。' },
    { id: 'ORACLE', name: '先知', title: '我看见六了', ability: '最大点数预知', img: 'cards/opt/oracle-human.jpg', icon: '🔮', mark: '知', effect: '知晓全场最高点数；代价是自己永久少一颗骰子。' },
    { id: 'ECHO', name: '回音', title: '照着上家喊', ability: '回音跟喊', img: 'cards/opt/echo-human.jpg', icon: '🗣️', mark: '回', effect: '每局一次：保持上家喊数，或减一并换点；不能减一同点。' },
    { id: 'BLIND', name: '盲目者', title: '只在开盅见分晓', ability: '盲骰', img: 'cards/opt/blind-human.jpg', icon: '🎲', mark: '盲', effect: '固定六骰；开盅前隐藏。纯豹子九个，其他豹子八个。' },
    { id: 'PEEKER', name: '窥子', title: '暗中窥得一眼', ability: '窥骰', img: 'cards/opt/peeker-human.jpg', icon: '🕵️', mark: '窥', effect: '查看目标骰子众数；并列随机。本局不能开该玩家。' },
    { id: 'GAMBLER', name: '赌徒', title: '再摇一次定输赢', ability: '孤注一掷', img: 'cards/opt/gambler-human.jpg', icon: '🎲', mark: '摇', effect: '主动重摇全部骰子，结果随机；每局一次。' }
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

  // 开盅结算：统计全场该点数的实际个数（与现有玩法一致，不把 1 点当万能）
  // 够数 → 开盅者输；不够 → 被开者输
  function settleOpen(players, openerId, claims) {
    return claims.map(claim => {
      const target = players.find(player => player.id === claim.targetId);
      const total = players.reduce((sum, player) => {
        return sum + (player.dice || []).filter(die => die === claim.face).length;
      }, 0);
      const claimTrue = total >= claim.count;
      return {
        targetId: claim.targetId,
        name: target ? target.name : '对手',
        face: claim.face,
        count: claim.count,
        total,
        claimTrue,
        loserId: claimTrue ? openerId : claim.targetId
      };
    });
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
    settleOpen
  };
});
