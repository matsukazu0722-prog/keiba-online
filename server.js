const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const TRACK_LENGTH = 1000;
const INITIAL_MONEY = 10000;
const MAX_DEBT = 10000;
const ALLOWED_ROUNDS = [3, 5, 7, 10];

app.use(express.static(path.join(__dirname, 'public')));

const HORSE_NAMES = [
  'サンライズエッジ',
  'ミッドナイトアロー',
  'クリムゾンコメット',
  'サファイアウェーブ',
  'ゴールデンフラッシュ',
  'エメラルドストーム',
  'ブレイズサンダー',
  'ローズミラージュ',
];

const STYLES = ['逃げ', '先行', '差し', '追込'];
const CONDITIONS = ['絶好調', '好調', '普通', 'やや重'];
const APTITUDES = ['◎', '○', '△'];
const RANK_POOL = ['E', 'D', 'C', 'B', 'A', 'S'];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function rankToScore(rank) {
  const idx = RANK_POOL.indexOf(rank);
  return idx === -1 ? 2 : idx + 1;
}

function buildRace(raceNo) {
  const surface = Math.random() < 0.72 ? '芝' : 'ダート';
  const distanceType = pickRandom(['短距離', '中距離', '長距離']);
  const conditionTrack = pickRandom(['良', '稍重', '重']);

  const horses = HORSE_NAMES.map((name, idx) => {
    const id = idx + 1;
    const ranks = {
      speed: pickRandom(RANK_POOL),
      stamina: pickRandom(RANK_POOL),
      accel: pickRandom(RANK_POOL),
      guts: pickRandom(RANK_POOL),
    };
    const style = pickRandom(STYLES);
    const condition = pickRandom(CONDITIONS);
    const surfaceApt = pickRandom(APTITUDES);
    const distanceApt = pickRandom(APTITUDES);

    const power =
      rankToScore(ranks.speed) * 1.15 +
      rankToScore(ranks.stamina) * 1.0 +
      rankToScore(ranks.accel) * 1.05 +
      rankToScore(ranks.guts) * 0.95 +
      (condition === '絶好調' ? 1.8 : condition === '好調' ? 0.9 : condition === 'やや重' ? -0.9 : 0) +
      (surfaceApt === '◎' ? 1.2 : surfaceApt === '○' ? 0.5 : -0.4) +
      (distanceApt === '◎' ? 1.0 : distanceApt === '○' ? 0.4 : -0.3);

    return {
      id,
      name,
      style,
      condition,
      surfaceApt,
      distanceApt,
      ranks,
      power,
      progress: 0,
      finishedAt: null,
      stunt: null,
      backCooldown: 0,
      backCount: 0,
      odds: { win: 2.0, place: 1.2 },
    };
  });

  const weights = horses.map((h) => Math.pow(Math.max(1.2, h.power), 2.4));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  horses.forEach((h, i) => {
    const prob = weights[i] / totalWeight;
    const winOdds = Math.min(45.0, Math.max(1.3, Math.round((0.82 / prob) * 10) / 10));
    const placeOdds = Math.min(9.5, Math.max(1.1, Math.round((1 + (winOdds - 1) * 0.28) * 10) / 10));
    h.odds = { win: winOdds, place: placeOdds };
  });

  return {
    raceNo,
    surface,
    distanceType,
    conditionTrack,
    horses,
    bets: [],
    totalWinPool: 0,
    totalPlacePool: 0,
    finishOrder: [],
    logs: [
      `第${raceNo}R（${surface}・${distanceType}／馬場:${conditionTrack}）開始。全員が「完了」を押すと発走します。`,
    ],
  };
}

function calcQuinellaOdds(horses, ids) {
  const h1 = horses.find((h) => h.id === ids[0]);
  const h2 = horses.find((h) => h.id === ids[1]);
  const o1 = Number(h1?.odds?.win || 3);
  const o2 = Number(h2?.odds?.win || 4);
  return Math.max(2.0, Math.round(o1 * o2 * 0.42 * 10) / 10);
}

function calcTrioOdds(horses, ids) {
  const h1 = horses.find((h) => h.id === ids[0]);
  const h2 = horses.find((h) => h.id === ids[1]);
  const h3 = horses.find((h) => h.id === ids[2]);
  const o1 = Number(h1?.odds?.win || 3);
  const o2 = Number(h2?.odds?.win || 4);
  const o3 = Number(h3?.odds?.win || 5);
  return Math.max(3.5, Math.round(o1 * o2 * o3 * 0.16 * 10) / 10);
}

function calcTrifectaOdds(horses, ids) {
  const h1 = horses.find((h) => h.id === ids[0]);
  const h2 = horses.find((h) => h.id === ids[1]);
  const h3 = horses.find((h) => h.id === ids[2]);
  const o1 = Number(h1?.odds?.win || 3);
  const o2 = Number(h2?.odds?.win || 4);
  const o3 = Number(h3?.odds?.win || 5);
  return Math.max(8.0, Math.round(o1 * o2 * o3 * 0.55 * 10) / 10);
}

const rooms = new Map();

function getOrCreateRoom(roomId) {
  const cleanId = String(roomId || '7222').replace(/[^0-9A-Za-z]/g, '').slice(0, 6) || '7222';
  if (!rooms.has(cleanId)) {
    rooms.set(cleanId, {
      id: cleanId,
      phase: 'betting',
      maxRounds: 5,
      players: new Map(),
      playerRecords: new Map(),
      race: buildRace(1),
      payouts: [],
      winners: [],
      raceTimer: null,
      nextRaceTimeout: null,
    });
  }
  return rooms.get(cleanId);
}

function computeWinners(players) {
  if (!players.length) return [];
  const maxMoney = Math.max(...players.map((p) => p.money));
  return players.filter((p) => p.money === maxMoney).map((p) => ({
    id: p.id,
    name: p.name,
    money: p.money,
  }));
}

function serializeRoom(room) {
  const players = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    money: p.money,
    ready: Boolean(p.ready),
    eliminated: false,
  }));

  return {
    id: room.id,
    phase: room.phase,
    maxRounds: room.maxRounds,
    maxDebt: MAX_DEBT,
    timer: null,
    players,
    payouts: room.payouts,
    winners: room.winners,
    race: {
      raceNo: room.race.raceNo,
      surface: room.race.surface,
      distanceType: room.race.distanceType,
      conditionTrack: room.race.conditionTrack,
      horses: room.race.horses,
      bets: room.race.bets,
      totalWinPool: room.race.totalWinPool,
      totalPlacePool: room.race.totalPlacePool,
      betsCount: room.race.bets.length,
      finishOrder: room.race.finishOrder,
      logs: room.race.logs.slice(-40),
    },
  };
}

function broadcastRoom(room) {
  io.to(room.id).emit('room:state', serializeRoom(room));
}

function getRoomOfSocket(socket) {
  const roomId = socket.data.roomId;
  if (!roomId) return null;
  return rooms.get(roomId) || null;
}

function settleRace(room) {
  const { horses, bets, finishOrder } = room.race;
  const firstId = finishOrder[0];
  const top2Sorted = finishOrder.slice(0, 2).slice().sort((a, b) => a - b).join('-');
  const top3Ids = finishOrder.slice(0, 3);
  const top3Sorted = top3Ids.slice().sort((a, b) => a - b).join('-');
  const trifectaKey = top3Ids.join('-');

  const wonByPlayer = new Map();
  const lostByPlayer = new Map();
  for (const player of room.players.values()) {
    wonByPlayer.set(player.id, 0);
    lostByPlayer.set(player.id, 0);
  }

  for (const bet of bets) {
    const horse = horses.find((h) => h.id === bet.horseId);
    let payout = 0;

    if (bet.type === 'win' && bet.horseId === firstId) {
      payout = Math.round(bet.amount * Number(horse?.odds?.win || 1));
    } else if (bet.type === 'place' && top3Ids.includes(bet.horseId)) {
      payout = Math.round(bet.amount * Number(horse?.odds?.place || 1));
    } else if (bet.type === 'quinella' && Array.isArray(bet.horses)) {
      const key = bet.horses.slice().sort((a, b) => a - b).join('-');
      if (key === top2Sorted) {
        payout = Math.round(bet.amount * calcQuinellaOdds(horses, bet.horses));
      }
    } else if (bet.type === 'trio' && Array.isArray(bet.horses)) {
      const key = bet.horses.slice().sort((a, b) => a - b).join('-');
      if (key === top3Sorted) {
        payout = Math.round(bet.amount * calcTrioOdds(horses, bet.horses));
      }
    } else if (bet.type === 'trifecta' && Array.isArray(bet.horses)) {
      if (bet.horses.join('-') === trifectaKey) {
        payout = Math.round(bet.amount * calcTrifectaOdds(horses, bet.horses));
      }
    }

    bet.payout = payout;
    bet.won = payout > 0;

    if (payout > 0) {
      const player = room.players.get(bet.playerId);
      if (player) {
        player.money += payout;
        if (player._rec) player._rec.money = player.money;
        wonByPlayer.set(player.id, (wonByPlayer.get(player.id) || 0) + payout);
      }
    } else {
      lostByPlayer.set(bet.playerId, (lostByPlayer.get(bet.playerId) || 0) + bet.amount);
    }
  }

  for (const player of room.players.values()) {
    player.eliminated = false;
    player.ready = false;
    if (player._rec) {
      player._rec.ready = false;
      player._rec.money = player.money;
    }
  }

  room.payouts = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    won: wonByPlayer.get(p.id) || 0,
    lost: lostByPlayer.get(p.id) || 0,
    money: p.money,
    eliminated: false,
  }));

  const top3Labels = top3Ids
    .map((id, i) => `${i + 1}着:${id}番${horses.find((h) => h.id === id)?.name || ''}`)
    .join(' / ');
  room.race.logs.push(`確定！ ${top3Labels}`);

  const playersList = Array.from(room.players.values());
  const isFinalRound = room.race.raceNo >= room.maxRounds;

  if (isFinalRound) {
    room.phase = 'finished';
    room.winners = computeWinners(playersList);
    const winnerNames = room.winners.map((w) => `${w.name}（${w.money.toLocaleString()} pts）`).join(' / ');
    room.race.logs.push(`🏆 最終結果！優勝：${winnerNames || 'なし'}`);
  } else {
    room.phase = 'result';
    room.winners = [];
  }
}

function startNextRace(room) {
  if (!room) return;
  if (room.nextRaceTimeout) {
    clearTimeout(room.nextRaceTimeout);
    room.nextRaceTimeout = null;
  }
  const nextNo = room.race.raceNo + 1;
  room.phase = 'betting';
  room.payouts = [];
  room.winners = [];
  room.race = buildRace(nextNo);
  for (const player of room.players.values()) {
    player.ready = false;
    player.eliminated = false;
    if (player._rec) player._rec.ready = false;
  }
  broadcastRoom(room);
}

function resetSeries(room, maxRounds) {
  if (room.raceTimer) clearInterval(room.raceTimer);
  if (room.nextRaceTimeout) clearTimeout(room.nextRaceTimeout);
  room.raceTimer = null;
  room.nextRaceTimeout = null;

  if (ALLOWED_ROUNDS.includes(Number(maxRounds))) {
    room.maxRounds = Number(maxRounds);
  }
  room.phase = 'betting';
  room.payouts = [];
  room.winners = [];
  room.race = buildRace(1);

  for (const rec of room.playerRecords.values()) {
    rec.money = INITIAL_MONEY;
    rec.ready = false;
    rec.eliminated = false;
  }
  for (const player of room.players.values()) {
    player.money = INITIAL_MONEY;
    player.ready = false;
    player.eliminated = false;
  }
  room.race.logs.push(`新シリーズ開始（全${room.maxRounds}R・所持金 ${INITIAL_MONEY.toLocaleString()} pts）`);
  broadcastRoom(room);
}

function startRace(room) {
  if (!room || room.phase !== 'betting') return;
  if (room.raceTimer) clearInterval(room.raceTimer);
  if (room.nextRaceTimeout) clearTimeout(room.nextRaceTimeout);

  room.phase = 'racing';
  room.payouts = [];
  room.race.finishOrder = [];
  room.race.horses.forEach((h) => {
    h.progress = 0;
    h.finishedAt = null;
    h.stunt = null;
    h.backCooldown = 0;
    h.backCount = 0;
  });
  room.race.logs.push(`第${room.race.raceNo}/${room.maxRounds}R 発走！上位3頭がゴールしたら終了！`);
  broadcastRoom(room);

  const startTime = Date.now();
  let tickCount = 0;

  room.raceTimer = setInterval(() => {
    tickCount++;
    const wrapUpPhase = tickCount >= 220;

    for (const h of room.race.horses) {
      if (h.finishedAt !== null) {
        h.progress = TRACK_LENGTH;
        h.stunt = null;
        continue;
      }

      if (h.backCooldown > 0) h.backCooldown--;
      h.stunt = null;

      const ratio = h.progress / TRACK_LENGTH;
      let styleBoost = 0;
      if (h.style === '逃げ' && ratio < 0.55) styleBoost = 0.8;
      if (h.style === '先行' && ratio >= 0.25 && ratio < 0.8) styleBoost = 0.6;
      if (h.style === '差し' && ratio >= 0.55) styleBoost = 1.1;
      if (h.style === '追込' && ratio >= 0.7) styleBoost = 1.6;

      let step = 3.2 + (h.power - 12) * 0.05 + styleBoost + (Math.random() - 0.45) * 4.2;

      if (!wrapUpPhase) {
        if (
          h.progress >= 820 &&
          h.progress <= 985 &&
          h.backCooldown === 0 &&
          (h.backCount || 0) < 1 &&
          Math.random() < 0.08
        ) {
          step = -(120 + Math.random() * 140);
          h.stunt = 'back';
          h.backCount = (h.backCount || 0) + 1;
          h.backCooldown = 18;
          room.race.logs.push(`↩ ${h.id}番 ${h.name} がゴール手前で引き返した！！`);
        } else if (h.progress >= 550 && Math.random() < 0.075) {
          step = 160 + Math.random() * 200;
          h.stunt = 'rocket';
          room.race.logs.push(`🚀 ${h.id}番 ${h.name} がロケット噴射で一気に突っ込む！`);
        } else if (h.backCooldown > 0 && h.progress < 760 && Math.random() < 0.15) {
          step = -15;
          h.stunt = 'freeze';
        }
      } else {
        step = Math.max(28, step * 2.2);
        h.stunt = 'rocket';
      }

      h.progress = Math.max(0, Math.min(TRACK_LENGTH, h.progress + step));

      if (h.progress >= TRACK_LENGTH && h.stunt !== 'back') {
        h.progress = TRACK_LENGTH;
        h.finishedAt = Date.now() - startTime;
        h.stunt = null;
        if (!room.race.finishOrder.includes(h.id)) {
          room.race.finishOrder.push(h.id);
        }
        if (room.race.finishOrder.length >= 3) {
          break;
        }
      }
    }

    if (room.race.finishOrder.length >= 3) {
      clearInterval(room.raceTimer);
      room.raceTimer = null;

      const remaining = room.race.horses
        .filter((h) => !room.race.finishOrder.includes(h.id))
        .sort((a, b) => b.progress - a.progress)
        .map((h) => h.id);
      room.race.finishOrder.push(...remaining);

      settleRace(room);
      broadcastRoom(room);

      if (room.phase === 'result') {
        room.nextRaceTimeout = setTimeout(() => {
          startNextRace(room);
        }, 15000);
      }
      return;
    }

    broadcastRoom(room);
  }, 120);
}

function checkAllReadyAndStart(room) {
  if (!room || room.phase !== 'betting') return;
  const activePlayers = Array.from(room.players.values());
  if (activePlayers.length > 0 && activePlayers.every((p) => Boolean(p.ready))) {
    startRace(room);
  }
}

io.on('connection', (socket) => {
  socket.on('room:join', ({ roomId, name } = {}) => {
    const prevRoom = getRoomOfSocket(socket);
    if (prevRoom) {
      socket.leave(prevRoom.id);
      prevRoom.players.delete(socket.id);
      broadcastRoom(prevRoom);
      checkAllReadyAndStart(prevRoom);
    }

    const room = getOrCreateRoom(roomId);
    const cleanName = String(name || '騎手').trim().slice(0, 12) || '騎手';

    socket.join(room.id);
    socket.data.roomId = room.id;

    let rec = room.playerRecords.get(cleanName);
    if (!rec) {
      rec = {
        name: cleanName,
        money: INITIAL_MONEY,
        ready: false,
        eliminated: false,
      };
      room.playerRecords.set(cleanName, rec);
    } else {
      const oldId = rec.lastSocketId;
      if (oldId) {
        room.race.bets.forEach((b) => {
          if (b.playerId === oldId) b.playerId = socket.id;
        });
      }
    }

    rec.lastSocketId = socket.id;
    const playerObj = {
      id: socket.id,
      name: rec.name,
      money: rec.money,
      ready: rec.ready,
      eliminated: false,
      _rec: rec,
    };
    room.players.set(socket.id, playerObj);

    room.race.logs.push(`${cleanName} が入室しました（残高 ${rec.money.toLocaleString()} pts）。`);
    broadcastRoom(room);
  });

  socket.on('room:setMaxRounds', ({ maxRounds } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room) return;
    const rounds = Number(maxRounds);
    if (!ALLOWED_ROUNDS.includes(rounds)) return;
    room.maxRounds = rounds;
    room.race.logs.push(`総ラウンド数が ${rounds}R に設定されました。`);
    broadcastRoom(room);
  });

  socket.on('room:nextRace', () => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'result') return;
    startNextRace(room);
  });

  socket.on('room:resetSeries', ({ maxRounds } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room) return;
    resetSeries(room, maxRounds);
  });

  socket.on('bet:place', ({ type, horseId, horses, amount } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;

    const player = room.players.get(socket.id);
    if (!player) return;

    const betAmount = Math.floor(Number(amount || 0));
    const minAllowedMoney = -MAX_DEBT;
    if (betAmount < 100 || player.money - betAmount < minAllowedMoney) return;

    const allowedTypes = ['win', 'place', 'quinella', 'trio', 'trifecta'];
    const betType = allowedTypes.includes(type) ? type : 'win';
    let targetHorseId = Number(horseId) || 1;
    let targetHorses = null;
    let estOdds = 1;

    if (betType === 'quinella') {
      if (!Array.isArray(horses) || horses.length !== 2) return;
      const nums = horses.map((n) => Number(n));
      if (nums.some((n) => n < 1 || n > 8) || new Set(nums).size !== 2) return;
      targetHorses = nums.sort((a, b) => a - b);
      targetHorseId = targetHorses[0];
      estOdds = calcQuinellaOdds(room.race.horses, targetHorses);
    } else if (betType === 'trio') {
      if (!Array.isArray(horses) || horses.length !== 3) return;
      const nums = horses.map((n) => Number(n));
      if (nums.some((n) => n < 1 || n > 8) || new Set(nums).size !== 3) return;
      targetHorses = nums.sort((a, b) => a - b);
      targetHorseId = targetHorses[0];
      estOdds = calcTrioOdds(room.race.horses, targetHorses);
    } else if (betType === 'trifecta') {
      if (!Array.isArray(horses) || horses.length !== 3) return;
      const nums = horses.map((n) => Number(n));
      if (nums.some((n) => n < 1 || n > 8) || new Set(nums).size !== 3) return;
      targetHorses = nums;
      targetHorseId = nums[0];
      estOdds = calcTrifectaOdds(room.race.horses, targetHorses);
    } else {
      if (targetHorseId < 1 || targetHorseId > 8) return;
      const h = room.race.horses.find((x) => x.id === targetHorseId);
      estOdds = Number(betType === 'win' ? h?.odds?.win : h?.odds?.place) || 1;
    }

    player.money -= betAmount;
    if (player._rec) player._rec.money = player.money;

    const betId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    room.race.bets.push({
      id: betId,
      playerId: player.id,
      type: betType,
      horseId: targetHorseId,
      horses: targetHorses,
      amount: betAmount,
      odds: estOdds,
      payout: null,
      won: null,
    });

    if (betType === 'win') room.race.totalWinPool += betAmount;
    if (betType === 'place') room.race.totalPlacePool += betAmount;

    const betLabel =
      betType === 'quinella'
        ? `馬連 ${targetHorses.join('-')}`
        : betType === 'trio'
          ? `三連複 ${targetHorses.join('-')}`
          : betType === 'trifecta'
            ? `三連単 ${targetHorses.join('→')}`
            : `${targetHorseId}番 ${betType === 'win' ? '単勝' : '複勝'}`;
    room.race.logs.push(`${player.name} が ${betLabel} に ${betAmount.toLocaleString()} pts 投票`);

    broadcastRoom(room);
    checkAllReadyAndStart(room);
  });

  socket.on('bet:cancel', ({ betId } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;

    const player = room.players.get(socket.id);
    if (!player) return;

    const idx = room.race.bets.findIndex((b) => b.id === betId && b.playerId === socket.id);
    if (idx === -1) return;

    const [removed] = room.race.bets.splice(idx, 1);
    player.money += Number(removed.amount || 0);
    if (player._rec) player._rec.money = player.money;

    if (removed.type === 'win') room.race.totalWinPool = Math.max(0, room.race.totalWinPool - removed.amount);
    if (removed.type === 'place') room.race.totalPlacePool = Math.max(0, room.race.totalPlacePool - removed.amount);

    room.race.logs.push(`${player.name} が投票（${Number(removed.amount).toLocaleString()} pts）を取り消しました。`);
    broadcastRoom(room);
  });

  socket.on('player:setReady', ({ ready } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;

    const player = room.players.get(socket.id);
    if (!player) return;

    player.ready = Boolean(ready);
    if (player._rec) player._rec.ready = player.ready;

    room.race.logs.push(
      `${player.name} が${player.ready ? '完了しました' : '完了を解除しました'}`
    );
    broadcastRoom(room);
    checkAllReadyAndStart(room);
  });

  socket.on('race:startNow', () => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;
    startRace(room);
  });

  socket.on('disconnect', () => {
    const room = getRoomOfSocket(socket);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (player?._rec) {
      player._rec.money = player.money;
      player._rec.ready = player.ready;
    }
    room.players.delete(socket.id);
    if (player) {
      room.race.logs.push(`${player.name} が退出しました（データは保持されます）。`);
    }
    broadcastRoom(room);
    checkAllReadyAndStart(room);
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
