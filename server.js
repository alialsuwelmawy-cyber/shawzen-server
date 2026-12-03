const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const telemetryStats = {
  totalMatchesEnded: 0,
  quickRematches: 0,
  totalRematchPrompts: 0,
  antiTiltTriggers: 0,
  rareDropsAwarded: 0
};

app.get('/', (req, res) => res.send('Shawzen Online Server is Running!'));
app.get('/stats', (req, res) => res.json({
  activeRooms: rooms.size,
  onlineUsers: onlineUsers.size,
  rematchRatePct: telemetryStats.totalRematchPrompts > 0
    ? Math.round((telemetryStats.quickRematches / telemetryStats.totalRematchPrompts) * 100)
    : 0,
  ...telemetryStats
}));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] }
});

const MAX_HEARTS = 5;
const MAX_SLOTS = 10;
const CHAOS_HEARTS = 3;
const CHAOS_TURN_DURATION = 12;
const ITEM_KEYS = [
  'glass', 'saw', 'drink', 'smoke', 'cuffs',
  'thief', 'swapper', 'flipper', 'shield', 'pillow'
];
const WEAPONS = ['shotgun', 'pistol', 'ak47', 'bazooka', 'cannon'];
const SKINS = ['classic', 'gold', 'crimson', 'carbon', 'sumerian', 'egyptian'];
const BOT_NAMES = ['Bot_Alpha', 'Bot_Sniper', 'Bot_Shadow', 'Bot_Viper', 'Bot_Ghost'];
const BOT_AVATARS = ['🤖', '🦾', '👾', '🎭', '💀'];
const ALLOWED_MAX_HEARTS = [5, 7, 9];
const ALLOWED_ENTRY_BETS = [0, 100, 250, 500, 1000, 2500, 5000, 10000];

function sanitizeEntryBet(val) {
  const n = Number(val);
  return ALLOWED_ENTRY_BETS.includes(n) ? n : 100;
}
const SURVIVAL_ITEMS = new Set(['smoke', 'pillow', 'shield']);

function sanitizeMaxHearts(val) {
  const n = Number(val);
  return ALLOWED_MAX_HEARTS.includes(n) ? n : MAX_HEARTS;
}

function generateStealthShells(aliveCount, round, gameMode = 'ffa') {
  const baseTotal = gameMode === 'chaos'
    ? Math.min(8, Math.max(5, aliveCount + 3))
    : Math.min(8, Math.max(4, aliveCount + 2 + (Math.random() < 0.45 ? 1 : 0)));
  let liveRatio;
  if (gameMode === 'chaos') {
    liveRatio = 0.48 + Math.random() * 0.20;
  } else if (round === 1) {
    // Mostly blank-leaning early on, with a ~18% chance of a spicier draw so it's never predictable
    liveRatio = Math.random() < 0.18
      ? (0.48 + Math.random() * 0.08)
      : (0.28 + Math.random() * 0.15);
  } else if (round === 2) {
    liveRatio = 0.34 + Math.random() * 0.17;
  } else {
    liveRatio = Math.min(0.66, 0.42 + (round - 3) * 0.03 + Math.random() * 0.18);
  }

  let liveCount = Math.round(baseTotal * liveRatio);
  liveCount = Math.max(1, Math.min(baseTotal - 1, liveCount));
  const blankCount = Math.max(1, baseTotal - liveCount);

  const shells = [];
  for (let i = 0; i < liveCount; i++) shells.push('live');
  for (let i = 0; i < blankCount; i++) shells.push('blank');
  for (let i = shells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shells[i], shells[j]] = [shells[j], shells[i]];
  }
  return { shells, liveCount, blankCount };
}

function pickWeightedItem(player, round, maxHearts, gameMode = 'ffa') {
  const weights = {};
  for (const key of ITEM_KEYS) {
    weights[key] = 1.0;
  }

  if (gameMode === 'chaos') {
    weights.saw = 2.2;
    weights.thief = 2.0;
    weights.swapper = 2.0;
    weights.flipper = 2.0;
    weights.cuffs = 1.8;
    weights.drink = 1.5;
  } else {
    // Subtle Saw suppression in early rounds (never 0% deterministic, just statistically rare in R1)
    if (round === 1) {
      weights.saw = 0.14;
    } else if (round === 2) {
      weights.saw = 0.60;
    }
  }

  // Opaque, probabilistic comeback bias when player is critically low on HP
  const lowHpThreshold = maxHearts >= 7 ? 2 : 1;
  const heldSurvivalCount = (player.items || []).filter((k) => SURVIVAL_ITEMS.has(k)).length;
  if (player.hearts > 0 && player.hearts <= lowHpThreshold && heldSurvivalCount < 2 && Math.random() < 0.65) {
    weights.smoke = 2.4;
    weights.pillow = 2.2;
    weights.shield = 1.6;
    weights.drink = 1.4;
    weights.glass = 1.3;
  }

  let totalWeight = 0;
  for (const key of ITEM_KEYS) totalWeight += weights[key];
  let roll = Math.random() * totalWeight;
  for (const key of ITEM_KEYS) {
    roll -= weights[key];
    if (roll <= 0) return key;
  }
  return ITEM_KEYS[Math.floor(Math.random() * ITEM_KEYS.length)];
}

function assignBalancedTeamAndSlot(room) {
  const blueSlots = new Set(room.players.filter((p) => p.team === 'blue').map((p) => p.teamSlot));
  const redSlots = new Set(room.players.filter((p) => p.team === 'red').map((p) => p.teamSlot));
  const blueCount = room.players.filter((p) => p.team === 'blue').length;
  const redCount = room.players.filter((p) => p.team === 'red').length;
  const team = blueCount <= redCount ? 'blue' : 'red';
  const taken = team === 'blue' ? blueSlots : redSlots;
  const teamSlot = taken.has(0) ? 1 : 0;
  return { team, teamSlot };
}

function assignBalancedTeam(room) {
  return assignBalancedTeamAndSlot(room).team;
}

function normalize2v2Slots(room) {
  const blues = room.players.filter((p) => p.team === 'blue');
  const reds = room.players.filter((p) => p.team === 'red');
  blues.forEach((p, idx) => { p.teamSlot = idx % 2; });
  reds.forEach((p, idx) => { p.teamSlot = idx % 2; });
}

function isSameTeam(room, p1, p2) {
  return Boolean(room && room.gameMode === '2v2' && p1 && p2 && p1.team && p2.team && p1.team === p2.team);
}

function getTeammate(room, player) {
  if (!room || room.gameMode !== '2v2' || !player || !player.team) return null;
  return room.players.find((p) => p.id !== player.id && p.team === player.team) || null;
}

function orderPlayersAlternatingTeams(room) {
  if (!room || room.gameMode !== '2v2') return;
  const blues = room.players.filter((p) => p.team === 'blue');
  const reds = room.players.filter((p) => p.team === 'red');
  const ordered = [];
  const maxLen = Math.max(blues.length, reds.length);
  for (let i = 0; i < maxLen; i++) {
    if (blues[i]) ordered.push(blues[i]);
    if (reds[i]) ordered.push(reds[i]);
  }
  if (ordered.length === room.players.length) {
    room.players = ordered;
  }
}

const rooms = new Map();
const onlineUsers = new Map(); // uid -> { socketId, uid, friendId, name, avatar }

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function isRoomHost(room, socket, payload = {}) {
  if (!room) return false;
  if (room.hostId === socket.id) return true;
  const token = payload.playerToken || socket.data.playerToken;
  if (token && room.hostToken && token === room.hostToken) {
    room.hostId = socket.id;
    const hostPlayer = room.players.find((p) => p.token === token);
    if (hostPlayer) {
      hostPlayer.id = socket.id;
      hostPlayer.socketId = socket.id;
    }
    return true;
  }
  return false;
}

function isCurrentTurnActor(room, socket, payload = {}) {
  if (!room || !room.started) return null;
  const current = room.players[room.turnIndex];
  if (!current || current.isBot) return null;
  if (current.id === socket.id) return current;
  const token = payload.playerToken || socket.data.playerToken;
  if (token && current.token && current.token === token) {
    current.id = socket.id;
    current.socketId = socket.id;
    if (room.hostToken === token) room.hostId = socket.id;
    socket.join(room.code);
    socket.data.roomCode = room.code;
    return current;
  }
  return null;
}

function createBotEntry(room, forcedTeam = null, forcedSlot = null) {
  const botIndex = room.players.filter((p) => p.isBot).length;
  const id = `bot_${Date.now()}_${botIndex}_${Math.floor(Math.random() * 1000)}`;
  const assigned = assignBalancedTeamAndSlot(room);
  return {
    id,
    token: null,
    socketId: null,
    name: BOT_NAMES[botIndex % BOT_NAMES.length],
    avatar: BOT_AVATARS[botIndex % BOT_AVATARS.length],
    isBot: true,
    hearts: room.maxHearts || MAX_HEARTS,
    maxHp: room.maxHearts || MAX_HEARTS,
    items: [],
    cuffed: false,
    hasShield: false,
    shieldTurns: 0,
    pillowTurns: 0,
    team: forcedTeam || assigned.team,
    teamSlot: typeof forcedSlot === 'number' ? forcedSlot : assigned.teamSlot,
    downed: false,
    downedTurns: 0,
    borrowedThisRound: false,
    weaponId: WEAPONS[Math.floor(Math.random() * WEAPONS.length)],
    skinId: SKINS[Math.floor(Math.random() * SKINS.length)]
  };
}

function buildLobbyPayload(room) {
  return {
    roomId: room.code,
    code: room.code,
    hostId: room.hostId,
    hostToken: room.hostToken,
    started: room.started,
    turnDuration: room.turnDuration,
    maxPlayers: room.maxPlayers,
    maxHearts: room.maxHearts || MAX_HEARTS,
    entryBet: typeof room.entryBet === 'number' ? room.entryBet : 100,
    gameMode: room.gameMode || 'ffa',
    openToGlobalFill: Boolean(room.openToGlobalFill),
    players: room.players.map((p) => ({
      id: p.id,
      token: p.token,
      name: p.name,
      avatar: p.avatar,
      isBot: p.isBot,
      team: p.team || 'blue',
      teamSlot: typeof p.teamSlot === 'number' ? p.teamSlot : 0,
      uid: p.uid || null,
      friendId: p.friendId || '',
      bio: p.bio || '',
      wins: p.wins || 0,
      matches: p.matches || 0,
      level: p.level || 1,
      streak: p.streak || 0,
      title: p.title || '',
      weaponId: p.weaponId,
      skinId: p.skinId,
      effectId: p.effectId || null,
      voiceActive: Boolean(p.voiceActive),
      voiceMuted: Boolean(p.voiceMuted)
    }))
  };
}

function emitLobbyUpdate(room) {
  io.to(room.code).emit('room_updated', buildLobbyPayload(room));
}

function broadcastGameState(room, logMsg = null, highlight = 'neutral', roundReveal = null, eventName = 'game_state') {
  if (logMsg) room.lastLog = logMsg;

  const currentTurnPlayer = room.players[room.turnIndex] || null;
  const currentTurnPlayerId = currentTurnPlayer ? currentTurnPlayer.id : null;

  room.players.forEach((viewer) => {
    if (viewer.isBot || !viewer.socketId) return;

    const playersState = room.players.map((p) => {
      const isSelf = p.id === viewer.id;
      const isTeammate = isSameTeam(room, p, viewer) && !isSelf;
      return {
        id: p.id,
        token: p.token,
        name: p.name,
        avatar: p.avatar,
        isBot: p.isBot,
        team: p.team || 'blue',
        hp: p.hearts,
        maxHp: room.maxHearts || MAX_HEARTS,
      entryBet: typeof room.entryBet === 'number' ? room.entryBet : 100,
      potAmount: (typeof room.entryBet === 'number' ? room.entryBet : 100) * room.players.length,
        eliminated: p.hearts <= 0 && !p.downed,
        downed: Boolean(p.downed),
        downedTurns: p.downedTurns || 0,
        borrowedThisRound: Boolean(p.borrowedThisRound),
        cuffed: p.cuffed,
        hasShield: p.hasShield,
        shieldTurns: p.shieldTurns || 0,
        pillowTurns: (isSelf || isTeammate) ? p.pillowTurns : 0,
        uid: p.uid || null,
        friendId: p.friendId || '',
        bio: p.bio || '',
        wins: p.wins || 0,
        matches: p.matches || 0,
        level: p.level || 1,
        streak: p.streak || 0,
        title: p.title || '',
        weaponId: p.weaponId,
        skinId: p.skinId,
        effectId: p.effectId || null,
        voiceActive: Boolean(p.voiceActive),
        voiceMuted: Boolean(p.voiceMuted),
        itemsCount: p.items.length,
        items: (isSelf || isTeammate) ? [...p.items] : []
      };
    });

    io.to(viewer.socketId).emit(eventName, {
      roomId: room.code,
      code: room.code,
      hostId: room.hostId,
      started: room.started,
      gameMode: room.gameMode || 'ffa',
      round: room.round,
      maxHp: room.maxHearts || MAX_HEARTS,
      turnIndex: room.turnIndex,
      currentTurnPlayerId,
      remainingShells: room.chamber.length,
      doubleDamage: room.sawed,
      busy: Boolean(room.busy),
      turnDuration: room.turnDuration,
      timeLeft: room.timerLeft,
      lastLog: room.lastLog,
      roundReveal,
      players: playersState
    });
  });
}

function startNewRound(room, isFirstRound = false) {
  clearInterval(room.timerInterval);
  clearTimeout(room.botTimeout);
  clearTimeout(room.roundRevealTimeout);
  room.busy = true;
  room.timerLeft = room.turnDuration;

  const alivePlayers = room.players.filter((p) => p.hearts > 0);
  const roomMaxHp = room.maxHearts || MAX_HEARTS;
  const mode = room.gameMode || 'ffa';
  const { shells, liveCount, blankCount } = generateStealthShells(alivePlayers.length, room.round, mode);

  room.chamber = shells;
  room.sawed = false;
  room.players.forEach((p) => {
    p.cuffed = false;
    p.borrowedThisRound = false;
  });

  // Chaos mode gives 4 items per round; normal modes vary between 3 (~72%) and 2 (~28%)
  const itemsThisRound = mode === 'chaos' ? 4 : (Math.random() < 0.72 ? 3 : 2);
  alivePlayers.forEach((p) => {
    for (let k = 0; k < itemsThisRound; k++) {
      if (p.items.length < MAX_SLOTS) {
        p.items.push(pickWeightedItem(p, room.round, roomMaxHp, mode));
      }
    }
  });

  const reveal = { live: liveCount, blank: blankCount };
  const log = `جولة ${room.round}: تم شحن ${liveCount} طلقات حية و ${blankCount} فارغة!`;
  if (isFirstRound) {
    broadcastGameState(room, log, 'gold', reveal, 'match_started');
  }
  broadcastGameState(room, log, 'gold', reveal, 'game_state');

  room.roundRevealTimeout = setTimeout(() => {
    if (!room.started) return;
    beginTurn(room);
  }, 2300);
}

function beginTurn(room) {
  clearInterval(room.timerInterval);
  clearTimeout(room.botTimeout);

  const current = room.players[room.turnIndex];
  if (!current || current.hearts <= 0) {
    advanceTurn(room);
    return;
  }

  if (current.pillowTurns > 0) {
    current.pillowTurns--;
  }

  if (current.shieldTurns > 0) {
    current.shieldTurns--;
    if (current.shieldTurns <= 0) {
      current.shieldTurns = 0;
      current.hasShield = false;
    }
  }

  if (current.cuffed) {
    current.cuffed = false;
    advanceTurn(room);
    return;
  }

  room.busy = false;
  room.timerLeft = room.turnDuration;
  broadcastGameState(
    room,
    current.isBot ? `دور ${current.name} الآن...` : 'دورك الآن! اختر خصماً أو أداة للعب 🎯',
    'neutral'
  );

  room.timerInterval = setInterval(() => {
    if (!room.started || room.busy) return;
    room.timerLeft = Math.max(0, room.timerLeft - 1);
    io.to(room.code).emit('timer_tick', { timeLeft: room.timerLeft });
    if (room.timerLeft <= 0) {
      clearInterval(room.timerInterval);
      if (!current.isBot) {
        const aliveOpps = room.players.filter((p) => p.id !== current.id && p.hearts > 0 && !isSameTeam(room, p, current));
        if (aliveOpps.length > 0) {
          performShot(room, current.id, aliveOpps[0].id, false, '⌛ انتهى وقت دورك! تم الإطلاق تلقائياً.');
        }
      }
    }
  }, 1000);

  if (current.isBot) {
    room.busy = true;
    room.botTimeout = setTimeout(() => executeBotTurn(room, current), 850);
  }
}

function checkMatchEndCondition(room) {
  const alivePlayers = room.players.filter((p) => p.hearts > 0);
  if (room.gameMode === '2v2') {
    const blueAlive = alivePlayers.some((p) => p.team === 'blue');
    const redAlive = alivePlayers.some((p) => p.team === 'red');
    if (blueAlive && redAlive) return null;
    const winTeam = blueAlive ? 'blue' : (redAlive ? 'red' : null);
    return {
      winTeam,
      winnerName: winTeam === 'blue' ? 'الفريق الأزرق 🔵' : (winTeam === 'red' ? 'الفريق الأحمر 🔴' : 'لا أحد')
    };
  }
  if (alivePlayers.length <= 1) {
    const winner = alivePlayers[0] || null;
    return {
      winnerId: winner ? winner.id : null,
      winnerName: winner ? winner.name : 'لا أحد'
    };
  }
  return null;
}

function advanceTurn(room) {
  const endResult = checkMatchEndCondition(room);
  if (endResult) {
    clearInterval(room.timerInterval);
    clearTimeout(room.botTimeout);
    clearTimeout(room.roundRevealTimeout);
    room.started = false;
    telemetryStats.totalMatchesEnded += 1;
    const humanCount = room.players.filter((x) => !x.isBot).length;
    room.players.forEach((p) => {
      if (!p.isBot && p.socketId) {
        const isWinner = room.gameMode === '2v2'
          ? Boolean(endResult.winTeam && p.team === endResult.winTeam)
          : Boolean(endResult.winnerId && endResult.winnerId === p.id);
        io.to(p.socketId).emit('match_ended', {
          winnerId: endResult.winnerId || null,
          winTeam: endResult.winTeam || null,
          winnerName: endResult.winnerName,
          won: isWinner,
          entryBet: typeof room.entryBet === 'number' ? room.entryBet : 100,
          potAmount: (typeof room.entryBet === 'number' ? room.entryBet : 100) * room.players.length,
          itemsUsed: p.itemsUsedInMatch || 0,
          clutchSurvived: Boolean(p.clutchSurvived || (isWinner && p.hearts === 1)),
          decisiveMove: room.lastDecisiveEvent || room.lastLog || '',
          hadHumanFriend: humanCount >= 2,
          roundsPlayed: room.round || 1
        });
      }
    });
    return;
  }

  const total = room.players.length;
  let nextIdx = room.turnIndex;
  let skippedMsg = '';
  for (let step = 1; step <= total * 2; step++) {
    const candidateIdx = (room.turnIndex + step) % total;
    const candidate = room.players[candidateIdx];
    if (candidate.hearts <= 0) {
      if (candidate.downed) {
        candidate.downedTurns = Math.max(0, (candidate.downedTurns || 0) - 1);
        if (candidate.downedTurns <= 0) {
          candidate.downed = false;
        }
      }
      continue;
    }
    if (candidate.cuffed) {
      candidate.cuffed = false;
      if (candidate.pillowTurns > 0) candidate.pillowTurns--;
      if (candidate.shieldTurns > 0) {
        candidate.shieldTurns--;
        if (candidate.shieldTurns <= 0) {
          candidate.shieldTurns = 0;
          candidate.hasShield = false;
        }
      }
      skippedMsg = `⛓️ ${candidate.name} مقيد وتخطى دوره مباشرة!`;
      io.to(room.code).emit('action_event', {
        type: 'item',
        isOpponentItem: true,
        ejectedShell: null,
        message: skippedMsg,
        highlight: 'gold'
      });
      continue;
    }
    nextIdx = candidateIdx;
    break;
  }
  room.turnIndex = nextIdx;

  if (room.chamber.length === 0) {
    room.round++;
    startNewRound(room, false);
    return;
  }

  beginTurn(room);
}

function performShot(room, shooterId, targetId, selfShot = false, prefixLog = '') {
  room.busy = true;
  clearInterval(room.timerInterval);

  const shooter = room.players.find((p) => p.id === shooterId);
  const target = room.players.find((p) => p.id === targetId);
  if (!shooter || !target || room.chamber.length === 0) {
    room.busy = false;
    advanceTurn(room);
    return;
  }

  const shell = room.chamber.shift();
  const damage = room.sawed ? 2 : 1;
  room.sawed = false;

  let blockedByPillow = false;
  let logMessage = '';
  let highlight = 'neutral';

  if (shell === 'live') {
    if (target.pillowTurns > 0) {
      target.pillowTurns = 0;
      blockedByPillow = true;
      logMessage = `${prefixLog ? prefixLog + ' ' : ''}🛏️ مفاجأة! وسادة ${target.name} السرية امتصت الرصاصة الحية بالكامل!`.trim();
      highlight = 'safe';
    } else {
      target.hearts = Math.max(0, target.hearts - damage);
      let elimText = '';
      if (target.hearts === 0) {
        const mate = getTeammate(room, target);
        if (room.gameMode === '2v2' && mate && mate.hearts > 0) {
          target.downed = true;
          target.downedTurns = 2;
          elimText = ` (سقط ${target.name} — يمكن إنعاشه بالبراسيتول 💊!)`;
        } else {
          target.downed = false;
          target.downedTurns = 0;
          elimText = ` (تم إقصاء ${target.name} 💀)`;
        }
      }
      logMessage = `${prefixLog ? prefixLog + ' ' : ''}💥 طلق حي! ${shooter.name} أصاب ${target.name} (-${damage} ❤️)${elimText}`.trim();
      highlight = 'danger';
    }
  } else {
    logMessage = `${prefixLog ? prefixLog + ' ' : ''}💨 *تك!* رصاصة فارغة على ${selfShot ? 'نفسه' : target.name}.`.trim();
    highlight = 'safe';
  }

  room.lastDecisiveEvent = logMessage;
  if (target.hearts === 1) {
    target.clutchSurvived = true;
  }

  io.to(room.code).emit('action_event', {
    type: 'shot',
    shooterId: shooter.id,
    shooterEffect: shooter.effectId || null,
    shooterSkin: shooter.skinId || 'classic',
    shooterWeapon: shooter.weaponId || 'shotgun',
    targetId: target.id,
    selfShot,
    shell,
    damage,
    blockedByPillow,
    message: logMessage,
    highlight
  });

  broadcastGameState(room, logMessage, highlight);

  setTimeout(() => {
    if (checkMatchEndCondition(room)) {
      advanceTurn(room);
      return;
    }

    const keepTurn = selfShot && shell === 'blank' && shooter.hearts > 0;
    if (keepTurn) {
      if (room.chamber.length === 0) {
        room.round++;
        startNewRound(room, false);
      } else {
        broadcastGameState(room, `🔥 ${shooter.name} أطلق فارغة على نفسه واحتفظ بدوره!`, 'gold');
        beginTurn(room);
      }
      return;
    }

    advanceTurn(room);
  }, 1150);
}

function botConsumeTargetShield(room, bot, victim, itemName) {
  if (!victim.hasShield) return false;
  victim.hasShield = false;
  victim.shieldTurns = 0;
  const msg = `🛡️ درع ${victim.name} تصدّى لـ (${itemName}) من ${bot.name} وتحطّم الدرع!`;
  room.lastDecisiveEvent = msg;
  io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'safe' });
  broadcastGameState(room, msg, 'safe');
  return true;
}

function executeBotTurn(room, bot, knownNextShell = null) {
  if (!room.started || !bot || bot.hearts <= 0) return;
  const aliveTargets = room.players.filter((p) => p.id !== bot.id && p.hearts > 0 && !isSameTeam(room, p, bot));
  const botMate = getTeammate(room, bot);
  if (aliveTargets.length === 0) {
    advanceTurn(room);
    return;
  }

  if (room.chamber.length === 0) {
    room.round++;
    startNewRound(room, false);
    return;
  }

  const liveLeft = room.chamber.filter((s) => s === 'live').length;
  const blankLeft = room.chamber.filter((s) => s === 'blank').length;
  const botMaxHp = room.maxHearts || MAX_HEARTS;

  // 1. Shield (الدرع)
  const shieldIdx = bot.items.indexOf('shield');
  if (shieldIdx !== -1 && !bot.hasShield) {
    bot.items.splice(shieldIdx, 1);
    bot.hasShield = true;
    bot.shieldTurns = 3;
    const msg = `🛡️ ${bot.name} فعّل الدرع الواقي (3 أدوار)!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'safe' });
    broadcastGameState(room, msg, 'safe');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 620);
    return;
  }

  // 2. Secret Pillow (الوسادة السرية — تفعيل صامت دون كشفها للاعبين)
  const pillowIdx = bot.items.indexOf('pillow');
  if (pillowIdx !== -1 && bot.pillowTurns <= 0 && liveLeft > 0) {
    bot.items.splice(pillowIdx, 1);
    bot.pillowTurns = 2;
    broadcastGameState(room, `🛏️ ${bot.name} جهّز أداة سرية.`, 'neutral');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 450);
    return;
  }

  // 3a. Revive downed teammate with Paracetamol if available
  const smokeIdx = bot.items.indexOf('smoke');
  if (smokeIdx !== -1 && botMate && botMate.downed) {
    bot.items.splice(smokeIdx, 1);
    botMate.downed = false;
    botMate.downedTurns = 0;
    botMate.hearts = 1;
    const msg = `💊 ${bot.name} أنعش زميله ${botMate.name} بالبراسيتول (+1 ❤️)!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'safe' });
    broadcastGameState(room, msg, 'safe');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
    return;
  }

  // 3b. Borrow once per round from teammate if bot needs smoke or saw
  if (room.gameMode === '2v2' && !bot.borrowedThisRound && botMate && botMate.hearts > 0 && botMate.items.length > 0 && bot.items.length < MAX_SLOTS) {
    let wantIdx = -1;
    if (bot.hearts <= 2) wantIdx = botMate.items.indexOf('smoke');
    if (wantIdx === -1 && (knownNextShell === 'live' || liveLeft > blankLeft) && !room.sawed) wantIdx = botMate.items.indexOf('saw');
    if (wantIdx !== -1) {
      const borrowedKey = botMate.items.splice(wantIdx, 1)[0];
      bot.items.push(borrowedKey);
      bot.borrowedThisRound = true;
      const msg = `🤝 ${bot.name} استعار أداة من زميله ${botMate.name}!`;
      io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'gold' });
      broadcastGameState(room, msg, 'gold');
      room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 620);
      return;
    }
  }

  // 3c. Paracetamol / Smoke (براسيتول) for self
  if (smokeIdx !== -1 && bot.hearts < botMaxHp) {
    bot.items.splice(smokeIdx, 1);
    bot.hearts = Math.min(botMaxHp, bot.hearts + 1);
    const msg = `💊 ${bot.name} تناول البراسيتول واستعاد +1 قلب (${bot.hearts}/${botMaxHp})!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'gold' });
    broadcastGameState(room, msg, 'gold');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 620);
    return;
  }

  // 4. Thief (السارق)
  const thiefIdx = bot.items.indexOf('thief');
  const victimsWithItems = aliveTargets.filter((p) => p.items.length > 0);
  if (thiefIdx !== -1 && victimsWithItems.length > 0 && bot.items.length <= MAX_SLOTS - 1) {
    bot.items.splice(thiefIdx, 1);
    const victim = victimsWithItems[Math.floor(Math.random() * victimsWithItems.length)];
    if (botConsumeTargetShield(room, bot, victim, 'السارق 🦝')) {
      room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
      return;
    }
    const sIdx = Math.floor(Math.random() * victim.items.length);
    const stolenKey = victim.items.splice(sIdx, 1)[0];
    bot.items.push(stolenKey);
    const msg = `🦝 ${bot.name} استخدم السارق وسرق أداة من ${victim.name}!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'danger' });
    broadcastGameState(room, msg, 'danger');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
    return;
  }

  // 5. Swapper (المبادل)
  const swapperIdx = bot.items.indexOf('swapper');
  const richerTargets = aliveTargets.filter((p) => p.items.length > bot.items.length);
  if (swapperIdx !== -1 && richerTargets.length > 0 && bot.items.length <= 2) {
    bot.items.splice(swapperIdx, 1);
    const victim = richerTargets[Math.floor(Math.random() * richerTargets.length)];
    if (botConsumeTargetShield(room, bot, victim, 'المبادل 🔄')) {
      room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
      return;
    }
    const botOld = [...bot.items];
    const vicOld = [...victim.items];
    bot.items = vicOld.slice(0, MAX_SLOTS);
    victim.items = botOld.slice(0, MAX_SLOTS);
    const msg = `🔄 ${bot.name} استخدم المبادل وبدّل جميع أدواته مع ${victim.name}!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'danger' });
    broadcastGameState(room, msg, 'danger');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
    return;
  }

  // 6. Magnifying Glass (العدسة المكبرة)
  const glassIdx = bot.items.indexOf('glass');
  if (glassIdx !== -1 && knownNextShell === null && liveLeft > 0 && blankLeft > 0) {
    bot.items.splice(glassIdx, 1);
    const peeked = room.chamber[0];
    const msg = `🔍 ${bot.name} استخدم العدسة المكبرة لفحص الطلقة...`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'gold' });
    broadcastGameState(room, msg, 'gold');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, peeked), 650);
    return;
  }

  // 7. Energy Drink (شراب الطاقة)
  const drinkIdx = bot.items.indexOf('drink');
  if (drinkIdx !== -1 && room.chamber.length > 1 && knownNextShell === null && liveLeft === blankLeft && Math.random() < 0.4) {
    bot.items.splice(drinkIdx, 1);
    const ejected = room.chamber.shift();
    const msg = `🥤 ${bot.name} شرب الطاقة وأخرج رصاصة (${ejected === 'live' ? 'حية 🔴' : 'فارغة ⚪'}).`;
    const hl = ejected === 'live' ? 'danger' : 'safe';
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, ejectedShell: ejected, message: msg, highlight: hl });
    broadcastGameState(room, msg, hl);
    if (room.chamber.length === 0) {
      room.botTimeout = setTimeout(() => {
        room.round++;
        startNewRound(room, false);
      }, 1100);
      return;
    }
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, null), 680);
    return;
  }

  // 8. Flipper (القلّاب)
  const flipperIdx = bot.items.indexOf('flipper');
  if (flipperIdx !== -1 && room.chamber.length > 0 && (knownNextShell === 'blank' || (knownNextShell === null && Math.random() < 0.35))) {
    bot.items.splice(flipperIdx, 1);
    room.chamber[0] = room.chamber[0] === 'live' ? 'blank' : 'live';
    const updatedKnown = knownNextShell !== null ? room.chamber[0] : null;
    const msg = `🔁 ${bot.name} استخدم القلّاب وعكس الرصاصة في بيت النار!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'gold' });
    broadcastGameState(room, msg, 'gold');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, updatedKnown), 650);
    return;
  }

  // 9. Handcuffs (القيود الحديدية)
  const cuffsIdx = bot.items.indexOf('cuffs');
  const cuffCandidates = aliveTargets.filter((p) => !p.cuffed);
  if (cuffsIdx !== -1 && cuffCandidates.length > 0 && room.chamber.length > 1) {
    bot.items.splice(cuffsIdx, 1);
    const victim = cuffCandidates[Math.floor(Math.random() * cuffCandidates.length)];
    if (botConsumeTargetShield(room, bot, victim, 'القيود الحديدية ⛓️')) {
      room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
      return;
    }
    victim.cuffed = true;
    const msg = `⛓️ ${bot.name} قيّد ${victim.name}! سيتخطى دوره القادم`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'danger' });
    broadcastGameState(room, msg, 'danger');
    room.botTimeout = setTimeout(() => executeBotTurn(room, bot, knownNextShell), 650);
    return;
  }

  // 10. Decide Shot (based on peeked knowledge or live/blank odds)
  const shootOther = knownNextShell !== null
    ? knownNextShell === 'live'
    : liveLeft >= blankLeft;

  if (!shootOther) {
    io.to(room.code).emit('aim_updated', { shooterId: bot.id, targetId: bot.id });
    room.botTimeout = setTimeout(() => performShot(room, bot.id, bot.id, true), 480);
    return;
  }

  const chosen = aliveTargets[Math.floor(Math.random() * aliveTargets.length)];
  io.to(room.code).emit('aim_updated', { shooterId: bot.id, targetId: chosen.id });

  // 11. Hand Saw (المنشار) before shooting opponent
  const sawIdx = bot.items.indexOf('saw');
  if (sawIdx !== -1 && !room.sawed && (knownNextShell === 'live' || liveLeft > blankLeft)) {
    bot.items.splice(sawIdx, 1);
    room.sawed = true;
    const msg = `🪚 ${bot.name} قصّ الفوهة بالمنشار نحو ${chosen.name} (ضرر x2)!`;
    io.to(room.code).emit('action_event', { type: 'item', actorId: bot.id, message: msg, highlight: 'danger' });
    broadcastGameState(room, msg, 'danger');
    room.botTimeout = setTimeout(() => performShot(room, bot.id, chosen.id, false), 620);
    return;
  }

  room.botTimeout = setTimeout(() => performShot(room, bot.id, chosen.id, false), 480);
}

io.on('connection', (socket) => {
  // ==================== ONLINE PRESENCE & FRIEND INVITES ====================
  socket.on('register_user', (payload = {}) => {
    const uid = String(payload.uid || '').trim();
    if (!uid) return;
    socket.data.uid = uid;
    onlineUsers.set(uid, {
      socketId: socket.id,
      uid,
      friendId: String(payload.friendId || '').trim().toUpperCase(),
      name: (payload.name || 'لاعب').toString().trim().slice(0, 14),
      avatar: (payload.avatar || '😎').toString().trim().slice(0, 4)
    });
    socket.broadcast.emit('friend_presence_changed', { uid, online: true });
  });

  socket.on('unregister_user', () => {
    const uid = socket.data.uid;
    if (!uid) return;
    const entry = onlineUsers.get(uid);
    if (entry && entry.socketId === socket.id) {
      onlineUsers.delete(uid);
      socket.broadcast.emit('friend_presence_changed', { uid, online: false });
    }
    socket.data.uid = null;
  });

  socket.on('get_online_friends', (payload = {}, ack) => {
    const list = Array.isArray(payload.friendUids) ? payload.friendUids : [];
    const onlineUids = [];
    list.forEach((uid) => {
      const entry = onlineUsers.get(uid);
      if (entry && io.sockets.sockets.has(entry.socketId)) {
        onlineUids.push(uid);
      } else if (entry) {
        onlineUsers.delete(uid);
      }
    });
    if (typeof ack === 'function') {
      ack({ onlineUids });
    }
    socket.emit('online_friends_list', { onlineUids });
  });

  socket.on('send_room_invite', (payload = {}, ack) => {
    const targetUid = String(payload.targetUid || '').trim();
    const roomCode = normalizeCode(payload.roomCode || payload.roomId || payload.code || socket.data.roomCode);
    if (!targetUid || !roomCode) {
      if (typeof ack === 'function') ack({ ok: false, message: 'بيانات الدعوة غير مكتملة.' });
      return;
    }
    const target = onlineUsers.get(targetUid);
    if (!target || !io.sockets.sockets.has(target.socketId)) {
      if (target) onlineUsers.delete(targetUid);
      if (typeof ack === 'function') ack({ ok: false, message: 'الصديق غير متصل حالياً.' });
      return;
    }
    io.to(target.socketId).emit('room_invite_received', {
      roomCode,
      hostName: (payload.hostName || 'صديقك').toString().trim().slice(0, 14),
      hostAvatar: (payload.hostAvatar || '😎').toString().trim().slice(0, 4),
      fromUid: payload.fromUid || socket.data.uid || null
    });
    if (typeof ack === 'function') ack({ ok: true, targetUid, message: 'تم إرسال الدعوة ✓' });
  });

  socket.on('decline_room_invite', (payload = {}) => {
    const fromUid = String(payload.fromUid || '').trim();
    if (!fromUid) return;
    const inviter = onlineUsers.get(fromUid);
    if (inviter && io.sockets.sockets.has(inviter.socketId)) {
      io.to(inviter.socketId).emit('invite_declined', {
        guestName: (payload.guestName || 'صديقك').toString().trim().slice(0, 14)
      });
    }
  });

  socket.on('create_room', (payload = {}, ack) => {
    const requestedCode = normalizeCode(payload.roomId || payload.code || payload.roomCode);
    const playerToken = payload.playerToken || socket.id;
    socket.data.playerToken = playerToken;

    if (requestedCode && rooms.has(requestedCode)) {
      const existing = rooms.get(requestedCode);
      if (existing.hostToken === playerToken) {
        existing.hostId = socket.id;
        const hp = existing.players.find((p) => p.token === playerToken);
        if (hp) {
          hp.id = socket.id;
          hp.socketId = socket.id;
          if (payload.name || payload.playerName) hp.name = (payload.name || payload.playerName).toString().trim().slice(0, 14);
          if (payload.avatar) hp.avatar = payload.avatar.toString().trim().slice(0, 4);
          if (payload.effectId !== undefined) hp.effectId = payload.effectId || null;
          if (payload.uid) hp.uid = payload.uid;
          if (payload.friendId) hp.friendId = payload.friendId;
          if (payload.bio !== undefined) hp.bio = payload.bio.toString().trim().slice(0, 40);
          if (payload.level) hp.level = Math.max(1, Number(payload.level) || 1);
          if (payload.streak !== undefined) hp.streak = Math.max(0, Number(payload.streak) || 0);
          if (payload.title !== undefined) hp.title = (payload.title || '').toString().trim().slice(0, 24);
        }
        socket.join(requestedCode);
        socket.data.roomCode = requestedCode;
        if (existing.started) {
          broadcastGameState(existing);
          if (typeof ack === 'function') ack({ ok: true, started: true });
          return;
        }
        const res = buildLobbyPayload(existing);
        socket.emit('room_created', res);
        emitLobbyUpdate(existing);
        if (typeof ack === 'function') ack({ ok: true, ...res });
        return;
      }
    }

    const code = requestedCode && !rooms.has(requestedCode) ? requestedCode : generateRoomCode();
    const gameMode = ['2v2', 'chaos'].includes(payload.gameMode) ? payload.gameMode : 'ffa';
    const maxPlayers = gameMode === '2v2' ? 4 : Math.min(6, Math.max(2, Number(payload.maxPlayers) || 6));
    const turnDuration = gameMode === 'chaos'
      ? CHAOS_TURN_DURATION
      : ([30, 45, 60].includes(Number(payload.turnDuration)) ? Number(payload.turnDuration) : 30);
    const maxHearts = gameMode === 'chaos' ? CHAOS_HEARTS : sanitizeMaxHearts(payload.maxHearts);
    const entryBet = sanitizeEntryBet(payload.entryBet);

    const hostPlayer = {
      id: socket.id,
      token: playerToken,
      socketId: socket.id,
      name: (payload.name || payload.playerName || 'المضيف').toString().trim().slice(0, 14),
      avatar: (payload.avatar || '😎').toString().trim().slice(0, 4),
      isBot: false,
      team: 'blue',
      teamSlot: 0,
      downed: false,
      downedTurns: 0,
      borrowedThisRound: false,
      hearts: maxHearts,
      maxHp: maxHearts,
      items: [],
      cuffed: false,
      hasShield: false,
      shieldTurns: 0,
      pillowTurns: 0,
      uid: payload.uid || null,
      friendId: payload.friendId || '',
      bio: (payload.bio || '').toString().trim().slice(0, 40),
      wins: Number(payload.wins) || 0,
      matches: Number(payload.matches) || 0,
      level: Math.max(1, Number(payload.level) || 1),
      streak: Math.max(0, Number(payload.streak) || 0),
      title: (payload.title || '').toString().trim().slice(0, 24),
      itemsUsedInMatch: 0,
      clutchSurvived: false,
      weaponId: payload.weaponId || 'shotgun',
      skinId: payload.skinId || 'classic',
      effectId: payload.effectId || null,
      voiceActive: false,
      voiceMuted: false
    };

    const room = {
      code,
      hostId: socket.id,
      hostToken: playerToken,
      started: false,
      maxPlayers: gameMode === '2v2' ? 4 : maxPlayers,
      maxHearts,
      entryBet,
      gameMode,
      openToGlobalFill: Boolean(payload.openToGlobalFill),
      turnDuration,
      timerLeft: turnDuration,
      round: 1,
      turnIndex: 0,
      chamber: [],
      sawed: false,
      busy: false,
      lastLog: 'بانتظار انضمام اللاعبين...',
      players: [hostPlayer],
      timerInterval: null,
      botTimeout: null,
      roundRevealTimeout: null
    };

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    const responseData = buildLobbyPayload(room);
    socket.emit('room_created', responseData);
    emitLobbyUpdate(room);
    if (typeof ack === 'function') ack({ ok: true, ...responseData });
  });

  socket.on('join_room', (payload = {}, ack) => {
    const cleanCode = normalizeCode(payload.roomId || payload.code || payload.roomCode || payload.id);
    const playerToken = payload.playerToken || socket.id;
    socket.data.playerToken = playerToken;

    const room = rooms.get(cleanCode);
    if (!room) {
      const errMsg = 'رمز الغرفة غير صحيح أو انتهت صلاحيتها!';
      socket.emit('room_error', { message: errMsg });
      if (typeof ack === 'function') return ack({ ok: false, error: errMsg });
      return;
    }

    const existingByToken = room.players.find((p) => p.token && p.token === playerToken);
    if (existingByToken) {
      existingByToken.id = socket.id;
      existingByToken.socketId = socket.id;
      if (payload.name || payload.playerName) existingByToken.name = (payload.name || payload.playerName).toString().trim().slice(0, 14);
      if (payload.avatar) existingByToken.avatar = payload.avatar.toString().trim().slice(0, 4);
      if (payload.effectId !== undefined) existingByToken.effectId = payload.effectId || null;
      if (payload.uid) existingByToken.uid = payload.uid;
      if (payload.friendId) existingByToken.friendId = payload.friendId;
      if (payload.bio !== undefined) existingByToken.bio = payload.bio.toString().trim().slice(0, 40);
      if (payload.level) existingByToken.level = Math.max(1, Number(payload.level) || 1);
      if (payload.streak !== undefined) existingByToken.streak = Math.max(0, Number(payload.streak) || 0);
      if (payload.title !== undefined) existingByToken.title = (payload.title || '').toString().trim().slice(0, 24);
      if (room.hostToken === playerToken) room.hostId = socket.id;
      socket.join(cleanCode);
      socket.data.roomCode = cleanCode;
      if (room.started) {
        broadcastGameState(room);
        if (typeof ack === 'function') ack({ ok: true, started: true });
        return;
      }
      const res = buildLobbyPayload(room);
      socket.emit('room_joined', res);
      emitLobbyUpdate(room);
      if (typeof ack === 'function') ack({ ok: true, ...res });
      return;
    }

    if (room.started) {
      const errMsg = 'المباراة بدأت بالفعل في هذه الغرفة!';
      socket.emit('room_error', { message: errMsg });
      if (typeof ack === 'function') return ack({ ok: false, error: errMsg });
      return;
    }
    if (room.players.length >= room.maxPlayers) {
      const errMsg = `الغرفة ممتلئة (${room.players.length}/${room.maxPlayers})!`;
      socket.emit('room_error', { message: errMsg });
      if (typeof ack === 'function') return ack({ ok: false, error: errMsg });
      return;
    }

    room.players.push({
      id: socket.id,
      token: playerToken,
      socketId: socket.id,
      name: (payload.name || payload.playerName || `لاعب ${room.players.length + 1}`).toString().trim().slice(0, 14),
      avatar: (payload.avatar || '🧑🏻').toString().trim().slice(0, 4),
      isBot: false,
      ...assignBalancedTeamAndSlot(room),
      downed: false,
      downedTurns: 0,
      borrowedThisRound: false,
      hearts: room.maxHearts || MAX_HEARTS,
      maxHp: room.maxHearts || MAX_HEARTS,
      items: [],
      cuffed: false,
      hasShield: false,
      shieldTurns: 0,
      pillowTurns: 0,
      uid: payload.uid || null,
      friendId: payload.friendId || '',
      bio: (payload.bio || '').toString().trim().slice(0, 40),
      wins: Number(payload.wins) || 0,
      matches: Number(payload.matches) || 0,
      level: Math.max(1, Number(payload.level) || 1),
      streak: Math.max(0, Number(payload.streak) || 0),
      title: (payload.title || '').toString().trim().slice(0, 24),
      itemsUsedInMatch: 0,
      clutchSurvived: false,
      weaponId: payload.weaponId || 'shotgun',
      skinId: payload.skinId || 'classic',
      effectId: payload.effectId || null,
      voiceActive: false,
      voiceMuted: false
    });

    socket.join(cleanCode);
    socket.data.roomCode = cleanCode;

    const responseData = buildLobbyPayload(room);
    socket.emit('room_joined', responseData);
    emitLobbyUpdate(room);
    if (typeof ack === 'function') ack({ ok: true, ...responseData });
  });

  socket.on('update_settings', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !isRoomHost(room, socket, payload) || room.started) return;

    if ([30, 45, 60].includes(Number(payload.turnDuration))) {
      room.turnDuration = Number(payload.turnDuration);
      room.timerLeft = room.turnDuration;
    }
    if (Number(payload.maxPlayers) >= 2 && Number(payload.maxPlayers) <= 6) {
      room.maxPlayers = Number(payload.maxPlayers);
      while (room.players.length > room.maxPlayers && room.players[room.players.length - 1].isBot) {
        room.players.pop();
      }
    }
    if (ALLOWED_MAX_HEARTS.includes(Number(payload.maxHearts))) {
      room.maxHearts = Number(payload.maxHearts);
      room.players.forEach((p) => {
        p.hearts = room.maxHearts;
        p.maxHp = room.maxHearts;
      });
    }
    if (['2v2', 'ffa', 'chaos'].includes(payload.gameMode)) {
      const prevMode = room.gameMode;
      room.gameMode = payload.gameMode;
      if (room.gameMode === '2v2') {
        room.maxPlayers = 4;
        if (prevMode === 'chaos') {
          room.maxHearts = MAX_HEARTS;
          room.turnDuration = 30;
          room.timerLeft = 30;
        }
        while (room.players.length > 4 && room.players[room.players.length - 1].isBot) {
          room.players.pop();
        }
        room.players.forEach((p, idx) => {
          p.team = idx % 2 === 0 ? 'blue' : 'red';
        });
        normalize2v2Slots(room);
      } else if (room.gameMode === 'chaos') {
        room.maxHearts = CHAOS_HEARTS;
        room.turnDuration = CHAOS_TURN_DURATION;
        room.timerLeft = CHAOS_TURN_DURATION;
      } else if (prevMode === 'chaos') {
        room.maxHearts = MAX_HEARTS;
        room.turnDuration = 30;
        room.timerLeft = 30;
      }
      room.players.forEach((p) => {
        p.hearts = room.maxHearts;
        p.maxHp = room.maxHearts;
      });
    }
    if (typeof payload.openToGlobalFill === 'boolean') {
      room.openToGlobalFill = payload.openToGlobalFill;
    }
    if (ALLOWED_ENTRY_BETS.includes(Number(payload.entryBet))) {
      room.entryBet = Number(payload.entryBet);
    }
    emitLobbyUpdate(room);
  });

  socket.on('switch_team', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || room.started || room.gameMode !== '2v2') return;
    const token = payload.playerToken || socket.data.playerToken;
    const player = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!player) return;
    const desiredTeam = player.team === 'blue' ? 'red' : 'blue';
    const targetCount = room.players.filter((p) => p.team === desiredTeam).length;
    if (targetCount >= 2) {
      socket.emit('lobby_notice', { message: `الفريق ${desiredTeam === 'blue' ? 'الأزرق' : 'الأحمر'} ممتلئ (2/2)!` });
      return;
    }
    player.team = desiredTeam;
    const taken = new Set(room.players.filter((p) => p.team === desiredTeam && p.id !== player.id).map((p) => p.teamSlot));
    player.teamSlot = taken.has(0) ? 1 : 0;
    emitLobbyUpdate(room);
  });

  socket.on('select_seat', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || room.started || room.gameMode !== '2v2') return;
    const team = payload.team === 'red' ? 'red' : 'blue';
    const teamSlot = Number(payload.teamSlot) === 1 ? 1 : 0;

    const token = payload.playerToken || socket.data.playerToken;
    const player = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!player) return;

    const occupied = room.players.find((p) => p.team === team && p.teamSlot === teamSlot && p.id !== player.id);
    if (occupied) {
      socket.emit('lobby_notice', { message: 'هذا المقعد محجوز بالفعل!' });
      return;
    }
    player.team = team;
    player.teamSlot = teamSlot;
    emitLobbyUpdate(room);
  });

  socket.on('fill_bots_2v2', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || room.started || !isRoomHost(room, socket, payload)) return;

    const targetMax = room.gameMode === '2v2' ? 4 : room.maxPlayers;
    if (room.gameMode === '2v2') {
      const slots = [
        { team: 'blue', teamSlot: 0 },
        { team: 'blue', teamSlot: 1 },
        { team: 'red', teamSlot: 0 },
        { team: 'red', teamSlot: 1 }
      ];
      for (const s of slots) {
        if (room.players.length >= 4) break;
        const exists = room.players.some((p) => p.team === s.team && p.teamSlot === s.teamSlot);
        if (!exists) {
          room.players.push(createBotEntry(room, s.team, s.teamSlot));
        }
      }
    } else {
      while (room.players.length < targetMax) {
        room.players.push(createBotEntry(room));
      }
    }
    emitLobbyUpdate(room);
  });

  socket.on('toggle_global_fill', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || room.started || !isRoomHost(room, socket, payload)) return;
    room.openToGlobalFill = typeof payload.enabled === 'boolean' ? payload.enabled : !room.openToGlobalFill;
    emitLobbyUpdate(room);
  });

  socket.on('quick_match', (payload = {}) => {
    const playerToken = payload.playerToken || socket.id;
    socket.data.playerToken = playerToken;
    const preferredMode = ['2v2', 'chaos', 'ffa'].includes(payload.gameMode) ? payload.gameMode : null;

    // Look for an open global-fill room with available seats
    let matchedRoom = null;
    for (const [, r] of rooms.entries()) {
      if (r.started) continue;
      if (!r.openToGlobalFill) continue;
      if (r.players.length >= r.maxPlayers) continue;
      if (preferredMode && r.gameMode !== preferredMode) continue;
      matchedRoom = r;
      break;
    }

    if (matchedRoom) {
      const alreadyIn = matchedRoom.players.find((p) => p.id === socket.id || (p.token && p.token === playerToken));
      if (!alreadyIn) {
        const assigned = assignBalancedTeamAndSlot(matchedRoom);
        matchedRoom.players.push({
          id: socket.id,
          token: playerToken,
          socketId: socket.id,
          name: (payload.name || payload.playerName || `لاعب ${matchedRoom.players.length + 1}`).toString().trim().slice(0, 14),
          avatar: (payload.avatar || '🧑🏻').toString().trim().slice(0, 4),
          isBot: false,
          team: assigned.team,
          teamSlot: assigned.teamSlot,
          downed: false,
          downedTurns: 0,
          borrowedThisRound: false,
          hearts: matchedRoom.maxHearts || MAX_HEARTS,
          maxHp: matchedRoom.maxHearts || MAX_HEARTS,
          items: [],
          cuffed: false,
          hasShield: false,
          shieldTurns: 0,
          pillowTurns: 0,
          uid: payload.uid || null,
          friendId: payload.friendId || '',
          bio: (payload.bio || '').toString().trim().slice(0, 40),
          wins: Number(payload.wins) || 0,
          matches: Number(payload.matches) || 0,
          level: Math.max(1, Number(payload.level) || 1),
          streak: Math.max(0, Number(payload.streak) || 0),
          title: (payload.title || '').toString().trim().slice(0, 24),
          itemsUsedInMatch: 0,
          clutchSurvived: false,
          weaponId: payload.weaponId || 'shotgun',
          skinId: payload.skinId || 'classic',
          effectId: payload.effectId || null,
          voiceActive: false,
          voiceMuted: false
        });
      }
      socket.join(matchedRoom.code);
      socket.data.roomCode = matchedRoom.code;
      const res = buildLobbyPayload(matchedRoom);
      socket.emit('room_joined', res);
      emitLobbyUpdate(matchedRoom);
      return;
    }

    // Otherwise create a new public global-fill room waiting for players
    const code = generateRoomCode();
    const gMode = preferredMode || 'ffa';
    const mHearts = gMode === 'chaos' ? CHAOS_HEARTS : MAX_HEARTS;
    const tDur = gMode === 'chaos' ? CHAOS_TURN_DURATION : 30;
    const hostP = {
      id: socket.id,
      token: playerToken,
      socketId: socket.id,
      name: (payload.name || payload.playerName || 'لاعب').toString().trim().slice(0, 14),
      avatar: (payload.avatar || '😎').toString().trim().slice(0, 4),
      isBot: false,
      team: 'blue',
      teamSlot: 0,
      downed: false,
      downedTurns: 0,
      borrowedThisRound: false,
      hearts: mHearts,
      maxHp: mHearts,
      items: [],
      cuffed: false,
      hasShield: false,
      shieldTurns: 0,
      pillowTurns: 0,
      uid: payload.uid || null,
      friendId: payload.friendId || '',
      bio: (payload.bio || '').toString().trim().slice(0, 40),
      wins: Number(payload.wins) || 0,
      matches: Number(payload.matches) || 0,
      level: Math.max(1, Number(payload.level) || 1),
      streak: Math.max(0, Number(payload.streak) || 0),
      title: (payload.title || '').toString().trim().slice(0, 24),
      itemsUsedInMatch: 0,
      clutchSurvived: false,
      weaponId: payload.weaponId || 'shotgun',
      skinId: payload.skinId || 'classic',
      effectId: payload.effectId || null,
      voiceActive: false,
      voiceMuted: false
    };
    const newRoom = {
      code,
      hostId: socket.id,
      hostToken: playerToken,
      started: false,
      maxPlayers: gMode === '2v2' ? 4 : 4,
      maxHearts: mHearts,
      gameMode: gMode,
      openToGlobalFill: true,
      turnDuration: tDur,
      timerLeft: tDur,
      round: 1,
      turnIndex: 0,
      chamber: [],
      sawed: false,
      busy: false,
      lastLog: 'جاري البحث عن لاعبين من حول العالم...',
      players: [hostP],
      timerInterval: null,
      botTimeout: null,
      roundRevealTimeout: null
    };
    rooms.set(code, newRoom);
    socket.join(code);
    socket.data.roomCode = code;
    const res = buildLobbyPayload(newRoom);
    socket.emit('room_created', res);
    emitLobbyUpdate(newRoom);
  });

  socket.on('add_bot', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return socket.emit('lobby_notice', { message: 'الغرفة غير موجودة، أعد إنشاء الغرفة.' });
    }
    if (!isRoomHost(room, socket, payload)) {
      return socket.emit('lobby_notice', { message: 'فقط مضيف الغرفة يمكنه إضافة بوتات.' });
    }
    if (room.started) return;
    if (room.players.length >= room.maxPlayers) {
      return socket.emit('lobby_notice', {
        message: `الغرفة ممتلئة (${room.players.length}/${room.maxPlayers})! ارفع الحد الأقصى للاعبين أولاً.`
      });
    }

    room.players.push(createBotEntry(room));
    emitLobbyUpdate(room);
  });

  socket.on('remove_bot', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !isRoomHost(room, socket, payload) || room.started) return;

    for (let i = room.players.length - 1; i >= 0; i--) {
      if (room.players[i].isBot) {
        room.players.splice(i, 1);
        emitLobbyUpdate(room);
        return;
      }
    }
    socket.emit('lobby_notice', { message: 'لا يوجد بوت في المقاعد لحذفه.' });
  });

  socket.on('start_match', (payload = {}, ack) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) {
      const msg = 'انتهت جلسة الغرفة على السيرفر، ارجع وأنشئ غرفة جديدة.';
      socket.emit('lobby_notice', { message: msg });
      if (typeof ack === 'function') ack({ ok: false, error: msg });
      return;
    }
    if (!isRoomHost(room, socket, payload)) {
      const msg = 'فقط مضيف الغرفة يمكنه بدء المواجهة.';
      socket.emit('lobby_notice', { message: msg });
      if (typeof ack === 'function') ack({ ok: false, error: msg });
      return;
    }
    if (room.started) {
      if (typeof ack === 'function') ack({ ok: true });
      return;
    }

    socket.join(code);
    socket.data.roomCode = code;

    if ([30, 45, 60].includes(Number(payload.turnDuration))) {
      room.turnDuration = Number(payload.turnDuration);
    }
    if (room.gameMode === 'chaos') {
      room.maxHearts = CHAOS_HEARTS;
      room.turnDuration = CHAOS_TURN_DURATION;
    } else if (ALLOWED_MAX_HEARTS.includes(Number(payload.maxHearts))) {
      room.maxHearts = Number(payload.maxHearts);
    }

    if (room.gameMode === '2v2') {
      if (room.players.length !== 4) {
        const msg = 'طور (2 ضد 2) يتطلب 4 لاعبين بالضبط! أضف بوتات لإكمال الفريقين.';
        socket.emit('lobby_notice', { message: msg });
        if (typeof ack === 'function') ack({ ok: false, error: msg });
        return;
      }
      const blues = room.players.filter((p) => p.team === 'blue').length;
      const reds = room.players.filter((p) => p.team === 'red').length;
      if (blues !== 2 || reds !== 2) {
        room.players.forEach((p, idx) => { p.team = idx % 2 === 0 ? 'blue' : 'red'; });
      }
      orderPlayersAlternatingTeams(room);
    } else if (room.players.length < 2) {
      const msg = 'أضف بوتاً أو انتظر لاعباً آخر لبدء المباراة (2 على الأقل).';
      socket.emit('lobby_notice', { message: msg });
      if (typeof ack === 'function') ack({ ok: false, error: msg });
      return;
    }

    room.started = true;
    room.round = 1;
    room.turnIndex = 0;
    room.players.forEach((p) => {
      p.hearts = room.maxHearts || MAX_HEARTS;
      p.maxHp = room.maxHearts || MAX_HEARTS;
      p.downed = false;
      p.downedTurns = 0;
      p.borrowedThisRound = false;
      p.items = [];
      p.cuffed = false;
      p.hasShield = false;
      p.shieldTurns = 0;
      p.pillowTurns = 0;
      p.itemsUsedInMatch = 0;
      p.clutchSurvived = false;
    });

    if (typeof ack === 'function') ack({ ok: true });
    startNewRound(room, true);
  });

  socket.on('send_emote', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender) return;

    sender.id = socket.id;
    sender.socketId = socket.id;
    socket.join(room.code);
    socket.data.roomCode = room.code;

    const emoteId = String(payload.emoteId || payload.emoji || '').trim().slice(0, 16);
    if (!emoteId) return;

    const emotePayload = {
      playerId: sender.id,
      playerToken: sender.token,
      playerName: sender.name,
      emoteId
    };

    room.players.forEach((p) => {
      if (!p.isBot && p.socketId) {
        io.to(p.socketId).emit('player_emote', emotePayload);
      }
    });
  });

  socket.on('chat_message', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender) return;

    sender.id = socket.id;
    sender.socketId = socket.id;
    socket.join(room.code);
    socket.data.roomCode = room.code;

    const text = String(payload.text || '').trim().slice(0, 220);
    if (!text) return;

    const chatPayload = {
      senderId: sender.id,
      senderToken: sender.token,
      senderName: sender.name,
      text,
      timestamp: Date.now()
    };

    room.players.forEach((p) => {
      if (!p.isBot && p.socketId) {
        io.to(p.socketId).emit('chat_message', chatPayload);
      }
    });
  });

  // ==================== WEBRTC VOICE CHAT SIGNALING ====================
  socket.on('voice_join', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender || sender.isBot) return;

    sender.id = socket.id;
    sender.socketId = socket.id;
    sender.voiceActive = true;
    sender.voiceMuted = Boolean(payload.muted);
    socket.join(room.code);
    socket.data.roomCode = room.code;

    const existingVoicePeers = room.players
      .filter((p) => !p.isBot && p.socketId && p.socketId !== socket.id && p.voiceActive)
      .map((p) => ({
        socketId: p.socketId,
        token: p.token,
        name: p.name,
        muted: Boolean(p.voiceMuted)
      }));

    socket.emit('voice_peers', { peers: existingVoicePeers });

    room.players.forEach((p) => {
      if (!p.isBot && p.socketId && p.socketId !== socket.id) {
        if (p.voiceActive) {
          io.to(p.socketId).emit('voice_peer_joined', {
            socketId: sender.socketId,
            token: sender.token,
            name: sender.name,
            muted: Boolean(sender.voiceMuted)
          });
        }
        io.to(p.socketId).emit('voice_status_updated', {
          playerId: sender.id,
          playerToken: sender.token,
          voiceActive: true,
          voiceMuted: Boolean(sender.voiceMuted)
        });
      }
    });
  });

  socket.on('voice_leave', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender) return;

    sender.voiceActive = false;
    sender.voiceMuted = false;

    room.players.forEach((p) => {
      if (!p.isBot && p.socketId && p.socketId !== socket.id) {
        io.to(p.socketId).emit('voice_peer_left', {
          socketId: sender.id,
          token: sender.token
        });
        io.to(p.socketId).emit('voice_status_updated', {
          playerId: sender.id,
          playerToken: sender.token,
          voiceActive: false,
          voiceMuted: false
        });
      }
    });
  });

  socket.on('voice_mute_state', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender) return;

    sender.voiceMuted = Boolean(payload.muted);
    room.players.forEach((p) => {
      if (!p.isBot && p.socketId) {
        io.to(p.socketId).emit('voice_status_updated', {
          playerId: sender.id,
          playerToken: sender.token,
          voiceActive: Boolean(sender.voiceActive),
          voiceMuted: Boolean(sender.voiceMuted)
        });
      }
    });
  });

  socket.on('voice_signal', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !payload.signal) return;

    const token = payload.playerToken || socket.data.playerToken;
    const sender = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (!sender) return;

    const targetPlayer = room.players.find(
      (p) => !p.isBot && (p.socketId === payload.targetSocketId || (payload.targetToken && p.token === payload.targetToken))
    );
    const destSocketId = (targetPlayer && targetPlayer.socketId) || payload.targetSocketId;
    if (!destSocketId) return;

    io.to(destSocketId).emit('voice_signal', {
      fromSocketId: socket.id,
      fromToken: sender.token,
      fromName: sender.name,
      signal: payload.signal
    });
  });

  socket.on('aim_target', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started || room.busy) return;

    const current = isCurrentTurnActor(room, socket, payload);
    if (!current) return;

    const target = room.players.find((p) => p.id === payload.targetId && p.hearts > 0);
    if (!target) return;

    io.to(room.code).emit('aim_updated', {
      shooterId: current.id,
      targetId: target.id
    });
  });

  socket.on('thief_inspect', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started || room.busy) return;

    const actor = isCurrentTurnActor(room, socket, payload);
    if (!actor) return;

    const slotIndex = Number(payload.slotIndex);
    if (actor.items[slotIndex] !== 'thief') return;

    const target = room.players.find((p) => p.id === payload.targetId && p.hearts > 0 && p.id !== actor.id && !isSameTeam(room, p, actor));
    if (!target) return;

    if (target.hasShield) {
      actor.items.splice(slotIndex, 1);
      target.hasShield = false;
        target.shieldTurns = 0;
      const msg = `🛡️ درع ${target.name} تصدّى للسارق وتحطّم!`;
      socket.emit('thief_blocked');
      io.to(room.code).emit('action_event', {
        type: 'item',
        ejectedShell: null,
        message: msg,
        highlight: 'safe'
      });
      broadcastGameState(room, msg, 'safe');
      return;
    }

    socket.emit('thief_reveal', {
      targetId: target.id,
      targetName: target.name,
      items: [...target.items]
    });
  });

  socket.on('shoot', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started || room.busy) return;

    const current = isCurrentTurnActor(room, socket, payload);
    if (!current) return;

    const selfShot = Boolean(payload.selfShot) || payload.targetId === current.id;
    const target = selfShot
      ? current
      : room.players.find((p) => p.id === payload.targetId && p.hearts > 0 && !isSameTeam(room, p, current));
    if (!target) return;

    performShot(room, current.id, target.id, selfShot);
  });

  socket.on('use_item', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started || room.busy) return;

    const actor = isCurrentTurnActor(room, socket, payload);
    if (!actor) return;

    const slotIndex = Number(payload.slotIndex);
    const itemKey = actor.items[slotIndex];
    if (!itemKey) return;

    let ejectedShell = null;
    let msg = '';
    let highlight = 'neutral';

    if (itemKey === 'glass') {
      const topShell = room.chamber[0];
      actor.items.splice(slotIndex, 1);
      socket.emit('peek_result', { shell: topShell });
      msg = `🔍 ${actor.name} استخدم العدسة المكبرة لفحص بيت النار.`;
    } else if (itemKey === 'saw') {
      if (room.sawed) return;
      actor.items.splice(slotIndex, 1);
      room.sawed = true;
      msg = `🪚 ${actor.name} قص الفوهة! الطلقة القادمة ضرر x2.`;
      highlight = 'danger';
    } else if (itemKey === 'drink') {
      ejectedShell = room.chamber.shift();
      actor.items.splice(slotIndex, 1);
      msg = `🥤 ${actor.name} شرب الطاقة وأخرج رصاصة (${ejectedShell === 'live' ? 'حية 🔴' : 'فارغة ⚪'}).`;
      highlight = ejectedShell === 'live' ? 'danger' : 'safe';
    } else if (itemKey === 'smoke') {
      const rMaxHp = room.maxHearts || MAX_HEARTS;
      const mate = getTeammate(room, actor);
      if (payload.reviveTeammate && mate && mate.downed) {
        actor.items.splice(slotIndex, 1);
        mate.downed = false;
        mate.downedTurns = 0;
        mate.hearts = 1;
        msg = `💊 ${actor.name} أنعش زميله ${mate.name} بالبراسيتول (+1 ❤️)!`;
        highlight = 'safe';
      } else if (mate && mate.downed && actor.hearts >= rMaxHp) {
        actor.items.splice(slotIndex, 1);
        mate.downed = false;
        mate.downedTurns = 0;
        mate.hearts = 1;
        msg = `💊 ${actor.name} أنعش زميله ${mate.name} بالبراسيتول (+1 ❤️)!`;
        highlight = 'safe';
      } else {
        if (actor.hearts >= rMaxHp) return;
        actor.items.splice(slotIndex, 1);
        actor.hearts = Math.min(rMaxHp, actor.hearts + 1);
        msg = `💊 ${actor.name} تناول البراسيتول واستعاد +1 قلب.`;
        highlight = 'gold';
      }
    } else if (itemKey === 'flipper') {
      if (room.chamber.length === 0) return;
      actor.items.splice(slotIndex, 1);
      room.chamber[0] = room.chamber[0] === 'live' ? 'blank' : 'live';
      msg = `🔁 ${actor.name} استخدم القلّاب وعكس الرصاصة الحالية!`;
      highlight = 'gold';
    } else if (itemKey === 'shield') {
      if (actor.hasShield) return;
      actor.items.splice(slotIndex, 1);
      actor.hasShield = true;
      actor.shieldTurns = 3;
      msg = `🛡️ ${actor.name} فعّل الدرع الواقي (3 أدوار)!`;
      highlight = 'safe';
    } else if (itemKey === 'pillow') {
      actor.items.splice(slotIndex, 1);
      actor.pillowTurns = 2;
      msg = `🛏️ ${actor.name} جهّز أداة سرية.`;
    } else if (itemKey === 'cuffs') {
      const target = room.players.find((p) => p.id === payload.targetId && p.hearts > 0 && p.id !== actor.id && !isSameTeam(room, p, actor));
      if (!target) return;
      actor.items.splice(slotIndex, 1);
      if (target.hasShield) {
        target.hasShield = false;
        target.shieldTurns = 0;
        msg = `🛡️ درع ${target.name} تصدّى للقيود وتحطّم!`;
        highlight = 'safe';
      } else {
        target.cuffed = true;
        msg = `⛓️ ${actor.name} قيّد ${target.name}!`;
        highlight = 'gold';
      }
    } else if (itemKey === 'swapper') {
      const target = room.players.find((p) => p.id === payload.targetId && p.hearts > 0 && p.id !== actor.id && !isSameTeam(room, p, actor));
      if (!target) return;
      actor.items.splice(slotIndex, 1);
      if (target.hasShield) {
        target.hasShield = false;
        target.shieldTurns = 0;
        msg = `🛡️ درع ${target.name} منع التبادل وتحطّم!`;
        highlight = 'safe';
      } else {
        const temp = [...actor.items];
        actor.items = [...target.items];
        target.items = temp;
        msg = `🔄 ${actor.name} بدّل جميع أدواته مع ${target.name}!`;
        highlight = 'gold';
      }
    } else if (itemKey === 'thief') {
      const target = room.players.find((p) => p.id === payload.targetId && p.hearts > 0 && p.id !== actor.id && !isSameTeam(room, p, actor));
      if (!target) return;
      actor.items.splice(slotIndex, 1);
      if (target.hasShield) {
        target.hasShield = false;
        target.shieldTurns = 0;
        msg = `🛡️ درع ${target.name} تصدّى للسارق وتحطّم!`;
        highlight = 'safe';
      } else if (target.items.length > 0) {
        const sIdx = Number.isInteger(Number(payload.stealIndex)) && Number(payload.stealIndex) >= 0 && Number(payload.stealIndex) < target.items.length
          ? Number(payload.stealIndex)
          : target.items.length - 1;
        const stolen = target.items.splice(sIdx, 1)[0];
        if (actor.items.length < MAX_SLOTS) actor.items.push(stolen);
        msg = `🦝 ${actor.name} سرق أداة من ${target.name}!`;
        highlight = 'gold';
      } else {
        msg = `🦝 ${actor.name} حاول السرقة من ${target.name} لكن مخزونه فارغ!`;
      }
    }

    actor.itemsUsedInMatch = (actor.itemsUsedInMatch || 0) + 1;
    room.lastDecisiveEvent = msg;

    io.to(room.code).emit('action_event', {
      type: 'item',
      actorId: actor.id,
      ejectedShell,
      message: msg,
      highlight
    });

    if (room.chamber.length === 0) {
      broadcastGameState(room, msg, highlight);
      setTimeout(() => {
        room.round++;
        startNewRound(room, false);
      }, 1100);
      return;
    }

    broadcastGameState(room, msg, highlight);
  });

  socket.on('borrow_item', (payload = {}) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room || !room.started || room.busy || room.gameMode !== '2v2') return;

    const actor = isCurrentTurnActor(room, socket, payload);
    if (!actor || actor.borrowedThisRound || actor.items.length >= MAX_SLOTS) return;

    const mate = getTeammate(room, actor);
    if (!mate || mate.hearts <= 0) return;

    const mateSlotIdx = Number(payload.mateSlotIndex);
    if (!Number.isInteger(mateSlotIdx) || mateSlotIdx < 0 || mateSlotIdx >= mate.items.length) return;

    const borrowedKey = mate.items.splice(mateSlotIdx, 1)[0];
    actor.items.push(borrowedKey);
    actor.borrowedThisRound = true;

    const msg = `🤝 ${actor.name} استعار أداة من زميله ${mate.name}!`;
    room.lastDecisiveEvent = msg;
    io.to(room.code).emit('action_event', {
      type: 'item',
      actorId: actor.id,
      isOpponentItem: true,
      ejectedShell: null,
      message: msg,
      highlight: 'gold'
    });
    broadcastGameState(room, msg, 'gold');
  });

  socket.on('return_to_lobby', (payload = {}, ack) => {
    const code = normalizeCode(payload.roomId || payload.code || socket.data.roomCode);
    const room = rooms.get(code);
    if (!room) {
      if (typeof ack === 'function') ack({ ok: false, error: 'الغرفة لم تعد موجودة.' });
      return;
    }
    const token = payload.playerToken || socket.data.playerToken;
    const player = room.players.find((p) => p.id === socket.id || (token && p.token && p.token === token));
    if (player) {
      player.id = socket.id;
      player.socketId = socket.id;
      if (payload.weaponId) player.weaponId = payload.weaponId;
      if (payload.skinId) player.skinId = payload.skinId;
      if (payload.effectId !== undefined) player.effectId = payload.effectId || null;
      if (payload.level) player.level = Math.max(1, Number(payload.level) || 1);
      if (payload.streak !== undefined) player.streak = Math.max(0, Number(payload.streak) || 0);
      if (payload.title !== undefined) player.title = (payload.title || '').toString().trim().slice(0, 24);
      if (room.hostToken === token) room.hostId = socket.id;
    }
    socket.join(room.code);
    socket.data.roomCode = room.code;
    const lobbyPayload = buildLobbyPayload(room);
    socket.emit('room_updated', lobbyPayload);
    emitLobbyUpdate(room);
    if (typeof ack === 'function') ack({ ok: true, ...lobbyPayload });
  });

  socket.on('telemetry_event', (payload = {}) => {
    const evType = String(payload.type || '');
    if (evType === 'quick_rematch') {
      telemetryStats.quickRematches += 1;
      telemetryStats.totalRematchPrompts += 1;
    } else if (evType === 'rematch_declined') {
      telemetryStats.totalRematchPrompts += 1;
    } else if (evType === 'anti_tilt_triggered') {
      telemetryStats.antiTiltTriggers += 1;
    } else if (evType === 'rare_drop') {
      telemetryStats.rareDropsAwarded += 1;
    }
  });

  socket.on('leave_room', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    const leavingPlayer = room.players.find((p) => p.id === socket.id);
    if (leavingPlayer) {
      io.to(room.code).emit('voice_peer_left', { socketId: leavingPlayer.id, token: leavingPlayer.token });
    }
    room.players = room.players.filter((p) => p.id !== socket.id);
    socket.leave(code);
    socket.data.roomCode = null;

    const humans = room.players.filter((p) => !p.isBot);
    if (humans.length === 0) {
      clearInterval(room.timerInterval);
      clearTimeout(room.botTimeout);
      clearTimeout(room.roundRevealTimeout);
      rooms.delete(code);
      return;
    }
    if (room.hostId === socket.id) {
      room.hostId = humans[0].id;
      room.hostToken = humans[0].token;
    }
    emitLobbyUpdate(room);
  });

  socket.on('disconnect', () => {
    const uid = socket.data.uid;
    if (uid) {
      const entry = onlineUsers.get(uid);
      if (entry && entry.socketId === socket.id) {
        onlineUsers.delete(uid);
        socket.broadcast.emit('friend_presence_changed', { uid, online: false });
      }
    }
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;

    // Keep players for 10s in case of quick mobile reconnect
    setTimeout(() => {
      const currentRoom = rooms.get(code);
      if (!currentRoom) return;
      const stillDisconnected = currentRoom.players.find((p) => p.id === socket.id);
      if (!stillDisconnected) return;

      io.to(currentRoom.code).emit('voice_peer_left', { socketId: stillDisconnected.id, token: stillDisconnected.token });
      currentRoom.players = currentRoom.players.filter((p) => p.id !== socket.id);
      const humans = currentRoom.players.filter((p) => !p.isBot);
      if (humans.length === 0) {
        clearInterval(currentRoom.timerInterval);
        clearTimeout(currentRoom.botTimeout);
        clearTimeout(currentRoom.roundRevealTimeout);
        rooms.delete(code);
        return;
      }
      if (currentRoom.hostId === socket.id) {
        currentRoom.hostId = humans[0].id;
        currentRoom.hostToken = humans[0].token;
      }
      emitLobbyUpdate(currentRoom);
    }, 45000);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Shawzen server running on port ${PORT}`));