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

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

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
      odds: { win: 2.0, place: 1.2 },
    };
  });

  // 能力スコアから初期オッズを算出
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
      `第${raceNo}R（${surface}・${distanceType}／馬場:${conditionTrack}）の投票を開始しました。全員が「完了」を押すと発走します。`,
    ],
  };
}

const rooms = new Map();

function getOrCreateRoom(roomId) {
  const cleanId = String(roomId || '7222').replace(/[^0-9A-Za-z]/g, '').slice(0, 6) || '7222';
  if (!rooms.has(cleanId)) {
    rooms.set(cleanId, {
      id: cleanId,
      phase: 'betting', // 'betting' | 'racing' | 'result'
      players: new Map(), // socketId -> { id, name, money, ready }
      race: buildRace(1),
      payouts: [],
      raceTimer: null,
      nextRaceTimeout: null,
    });
  }
  return rooms.get(cleanId);
}

function serializeRoom(room) {
  const players = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    money: p.money,
    ready: Boolean(p.ready),
  }));

  return {
    id: room.id,
    phase: room.phase,
    timer: null,
    players,
    payouts: room.payouts,
    race: {
      raceNo: room.race.raceNo,
      surface: room.race.surface,
      distanceType: room.race.distanceType,
      conditionTrack: room.race.conditionTrack,
      horses: room.race.horses,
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
  const top3Ids = finishOrder.slice(0, 3);
  const trifectaKey = top3Ids.join('-');

  const wonByPlayer = new Map();
  for (const player of room.players.values()) {
    wonByPlayer.set(player.id, 0);
  }

  for (const bet of bets) {
    const horse = horses.find((h) => h.id === bet.horseId);
    let payout = 0;

    if (bet.type === 'win' && bet.horseId === firstId) {
      payout = Math.round(bet.amount * Number(horse?.odds?.win || 1));
    } else if (bet.type === 'place' && top3Ids.includes(bet.horseId)) {
      payout = Math.round(bet.amount * Number(horse?.odds?.place || 1));
    } else if (bet.type === 'trifecta' && Array.isArray(bet.horses)) {
      if (bet.horses.join('-') === trifectaKey) {
        const h1 = horses.find((h) => h.id === bet.horses[0]);
        const h2 = horses.find((h) => h.id === bet.horses[1]);
        const h3 = horses.find((h) => h.id === bet.horses[2]);
        const mult = Math.max(
          8,
          Math.round(
            Number(h1?.odds?.win || 3) *
              Number(h2?.odds?.win || 4) *
              Number(h3?.odds?.win || 5) *
              0.55 *
              10
          ) / 10
        );
        payout = Math.round(bet.amount * mult);
      }
    }

    if (payout > 0) {
      const player = room.players.get(bet.playerId);
      if (player) {
        player.money += payout;
        wonByPlayer.set(player.id, (wonByPlayer.get(player.id) || 0) + payout);
      }
    }
  }

  room.payouts = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    won: wonByPlayer.get(p.id) || 0,
    money: p.money,
  }));

  const top3Labels = top3Ids
    .map((id, i) => `${i + 1}着:${id}番${horses.find((h) => h.id === id)?.name || ''}`)
    .join(' / ');
  room.race.logs.push(`確定！ ${top3Labels}`);
}

function startNextRace(room) {
  const nextNo = room.race.raceNo + 1;
  room.phase = 'betting';
  room.payouts = [];
  room.race = buildRace(nextNo);
  for (const player of room.players.values()) {
    player.ready = false;
  }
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
  });
  room.race.logs.push(`第${room.race.raceNo}R ゲートイン完了！発走しました！`);
  broadcastRoom(room);

  const startTime = Date.now();
  room.raceTimer = setInterval(() => {
    let allFinished = true;

    for (const h of room.race.horses) {
      if (h.finishedAt !== null) continue;
      allFinished = false;

      const ratio = h.progress / TRACK_LENGTH;
      let styleBoost = 0;
      if (h.style === '逃げ' && ratio < 0.55) styleBoost = 1.6;
      if (h.style === '先行' && ratio >= 0.25 && ratio < 0.8) styleBoost = 1.1;
      if (h.style === '差し' && ratio >= 0.55) styleBoost = 1.8;
      if (h.style === '追込' && ratio >= 0.72) styleBoost = 2.8;

      const baseSpeed = 5.4 + (h.power - 12) * 0.22 + styleBoost;
      const noise = (Math.random() - 0.45) * 4.4;
      const step = Math.max(1.2, baseSpeed + noise);

      h.progress = Math.min(TRACK_LENGTH, h.progress + step);
      if (h.progress >= TRACK_LENGTH) {
        h.finishedAt = Date.now() - startTime;
        room.race.finishOrder.push(h.id);
      }
    }

    if (allFinished || room.race.finishOrder.length >= room.race.horses.length) {
      clearInterval(room.raceTimer);
      room.raceTimer = null;

      // 未着順馬を現在進捗順に補完
      const remaining = room.race.horses
        .filter((h) => !room.race.finishOrder.includes(h.id))
        .sort((a, b) => b.progress - a.progress)
        .map((h) => h.id);
      room.race.finishOrder.push(...remaining);

      settleRace(room);
      room.phase = 'result';
      broadcastRoom(room);

      // 結果表示後、自動的に次レースの準備へ戻す
      room.nextRaceTimeout = setTimeout(() => {
        startNextRace(room);
      }, 9000);
      return;
    }

    broadcastRoom(room);
  }, 100);
}

function checkAllReadyAndStart(room) {
  if (!room || room.phase !== 'betting') return;
  const players = Array.from(room.players.values());
  if (players.length > 0 && players.every((p) => Boolean(p.ready))) {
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

    room.players.set(socket.id, {
      id: socket.id,
      name: cleanName,
      money: INITIAL_MONEY,
      ready: false,
    });

    room.race.logs.push(`${cleanName} が入室しました。`);
    broadcastRoom(room);
  });

  socket.on('bet:place', ({ type, horseId, horses, amount } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;

    const player = room.players.get(socket.id);
    if (!player) return;

    const betAmount = Math.floor(Number(amount || 0));
    if (betAmount < 100 || player.money < betAmount) return;

    const betType = type === 'place' || type === 'trifecta' ? type : 'win';
    let targetHorseId = Number(horseId) || 1;
    let targetHorses = null;

    if (betType === 'trifecta') {
      if (!Array.isArray(horses) || horses.length !== 3) return;
      const nums = horses.map((n) => Number(n));
      if (nums.some((n) => n < 1 || n > 8) || new Set(nums).size !== 3) return;
      targetHorses = nums;
      targetHorseId = nums[0];
    } else if (targetHorseId < 1 || targetHorseId > 8) {
      return;
    }

    player.money -= betAmount;
    room.race.bets.push({
      playerId: player.id,
      type: betType,
      horseId: targetHorseId,
      horses: targetHorses,
      amount: betAmount,
    });

    if (betType === 'win') room.race.totalWinPool += betAmount;
    if (betType === 'place') room.race.totalPlacePool += betAmount;

    const betLabel =
      betType === 'trifecta'
        ? `三連単 ${targetHorses.join('→')}`
        : `${targetHorseId}番 ${betType === 'win' ? '単勝' : '複勝'}`;
    room.race.logs.push(`${player.name} が ${betLabel} に ${betAmount.toLocaleString()} pts 投票`);

    broadcastRoom(room);
  });

  socket.on('player:setReady', ({ ready } = {}) => {
    const room = getRoomOfSocket(socket);
    if (!room || room.phase !== 'betting') return;

    const player = room.players.get(socket.id);
    if (!player) return;

    player.ready = Boolean(ready);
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
    room.players.delete(socket.id);
    if (player) {
      room.race.logs.push(`${player.name} が退出しました。`);
    }
    broadcastRoom(room);
    checkAllReadyAndStart(room);
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
