const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const INITIAL_MONEY = 10000;
const TRACK_LENGTH = 1000;
const PAYOUT_RATE = 0.8;

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();

const HORSE_NAMES = [
  "キタノオーラ",
  "サクラインパルス",
  "メイショウダイヤ",
  "トウカイブレイズ",
  "シンザンノユメ",
  "カゼノハヤテ",
  "ミドリノカケハシ",
  "ヨゾラノキセキ",
];

const STYLES = ["逃げ", "先行", "差し", "追込"];
const CONDITIONS = ["絶好調", "好調", "普通", "やや不調"];
const SURFACES = ["芝", "ダート"];
const DISTANCES = ["短距離", "マイル", "中距離", "長距離"];

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function toRank(val) {
  if (val >= 90) return "S";
  if (val >= 80) return "A";
  if (val >= 70) return "B";
  if (val >= 55) return "C";
  if (val >= 40) return "D";
  return "E";
}

function generateRaceData(raceNo = 1) {
  const surface = SURFACES[randInt(0, SURFACES.length - 1)];
  const distanceType = DISTANCES[randInt(0, DISTANCES.length - 1)];
  const conditionTrack = ["良", "稍重", "重"][randInt(0, 2)];

  const horses = HORSE_NAMES.map((name, idx) => {
    const speed = randInt(55, 96);
    const stamina = randInt(55, 96);
    const power = randInt(55, 96);
    const accel = randInt(55, 96);
    const guts = randInt(55, 96);
    const style = STYLES[idx % STYLES.length];
    const condition = CONDITIONS[randInt(0, CONDITIONS.length - 1)];
    const surfaceApt = SURFACES[randInt(0, SURFACES.length - 1)];
    const distanceApt = DISTANCES[randInt(0, DISTANCES.length - 1)];

    return {
      id: idx + 1,
      name,
      style,
      condition,
      surfaceApt,
      distanceApt,
      stats: { speed, stamina, power, accel, guts },
      ranks: {
        speed: toRank(speed),
        stamina: toRank(stamina),
        power: toRank(power),
        accel: toRank(accel),
        guts: toRank(guts),
      },
      // 少人数でもオッズが破綻しないためのダミー票
      dummyWinPool: randInt(200, 1200),
      dummyPlacePool: randInt(400, 2000),
      progress: 0,
      lane: idx,
      staminaLeft: 100,
      finishedAt: null,
      currentSpeed: 0,
    };
  });

  return {
    raceNo,
    surface,
    distanceType,
    conditionTrack,
    horses,
    bets: [], // { playerId, playerName, type: 'win'|'place', horseId, amount }
    finishOrder: [],
    logs: [`第${raceNo}R：${surface}・${distanceType}（馬場:${conditionTrack}）の投票受付中`],
  };
}

function calcOdds(race) {
  const winTotals = new Map();
  const placeTotals = new Map();
  let totalWinPool = 0;
  let totalPlacePool = 0;

  for (const h of race.horses) {
    winTotals.set(h.id, h.dummyWinPool);
    placeTotals.set(h.id, h.dummyPlacePool);
    totalWinPool += h.dummyWinPool;
    totalPlacePool += h.dummyPlacePool;
  }

  for (const b of race.bets) {
    if (b.type === "win") {
      winTotals.set(b.horseId, (winTotals.get(b.horseId) || 0) + b.amount);
      totalWinPool += b.amount;
    } else if (b.type === "place") {
      placeTotals.set(b.horseId, (placeTotals.get(b.horseId) || 0) + b.amount);
      totalPlacePool += b.amount;
    }
  }

  const odds = {};
  for (const h of race.horses) {
    const wPool = winTotals.get(h.id) || 1;
    const pPool = placeTotals.get(h.id) || 1;
    const winOdds = Math.max(1.1, Number(((totalWinPool * PAYOUT_RATE) / wPool).toFixed(1)));
    const placeOdds = Math.max(1.0, Number((((totalPlacePool * PAYOUT_RATE) / 3) / pPool).toFixed(1)));
    odds[h.id] = { win: winOdds, place: placeOdds };
  }
  return { odds, totalWinPool, totalPlacePool };
}

function createRoom(roomId) {
  const room = {
    id: roomId,
    phase: "betting", // betting | racing | result
    timer: 45,
    players: new Map(), // socketId -> { id, name, money, ready }
    race: generateRaceData(1),
    interval: null,
    payouts: [],
  };
  rooms.set(roomId, room);
  return room;
}

function serializeRoom(room) {
  const { odds, totalWinPool, totalPlacePool } = calcOdds(room.race);
  return {
    id: room.id,
    phase: room.phase,
    timer: room.timer,
    players: Array.from(room.players.values()),
    race: {
      raceNo: room.race.raceNo,
      surface: room.race.surface,
      distanceType: room.race.distanceType,
      conditionTrack: room.race.conditionTrack,
      horses: room.race.horses.map((h) => ({
        id: h.id,
        name: h.name,
        style: h.style,
        condition: h.condition,
        surfaceApt: h.surfaceApt,
        distanceApt: h.distanceApt,
        ranks: h.ranks,
        progress: h.progress,
        lane: h.lane,
        finishedAt: h.finishedAt,
        odds: odds[h.id],
      })),
      finishOrder: room.race.finishOrder,
      logs: room.race.logs.slice(-20),
      totalWinPool,
      totalPlacePool,
      betsCount: room.race.bets.length,
    },
    payouts: room.payouts,
  };
}

function startRace(room) {
  if (room.phase === "racing") return;
  room.phase = "racing";
  room.race.finishOrder = [];
  room.race.logs.push("ゲートオープン！レーススタート！");

  const tickMs = 100;
  let elapsed = 0;

  room.interval = setInterval(() => {
    elapsed += tickMs;
    const race = room.race;

    for (const h of race.horses) {
      if (h.finishedAt !== null) continue;

      const ratio = h.progress / TRACK_LENGTH;
      const condBonus =
        h.condition === "絶好調" ? 1.05 : h.condition === "好調" ? 1.02 : h.condition === "やや不調" ? 0.96 : 1.0;
      const aptBonus =
        (h.surfaceApt === race.surface ? 1.04 : 0.97) *
        (h.distanceApt === race.distanceType ? 1.04 : 0.97);

      let paceFactor = 1.0;
      if (h.style === "逃げ") paceFactor = ratio < 0.65 ? 1.12 : 0.9;
      if (h.style === "先行") paceFactor = ratio < 0.75 ? 1.06 : 0.98;
      if (h.style === "差し") paceFactor = ratio < 0.55 ? 0.95 : 1.1;
      if (h.style === "追込") paceFactor = ratio < 0.7 ? 0.89 : 1.18;

      const base = (h.stats.speed * 0.042 + h.stats.power * 0.018 + 2.2) * condBonus * aptBonus * paceFactor;
      const burst = ratio > 0.72 ? (h.stats.accel + h.stats.guts) * 0.008 : 0;
      const noise = (Math.random() - 0.5) * 1.4;

      const drain = (1.15 - h.stats.stamina * 0.007) * (h.style === "逃げ" ? 1.25 : 1.0);
      h.staminaLeft = Math.max(20, h.staminaLeft - drain * 0.25);
      const fatigue = h.staminaLeft < 40 ? 0.88 : 1.0;

      h.currentSpeed = Math.max(1.5, (base + burst + noise) * fatigue);
      h.progress = Math.min(TRACK_LENGTH, h.progress + h.currentSpeed);

      if (h.progress >= TRACK_LENGTH) {
        h.finishedAt = elapsed;
        race.finishOrder.push(h.id);
        if (race.finishOrder.length === 1) {
          race.logs.push(`1着でゴールしたのは ${h.id}番 ${h.name}！`);
        }
      }
    }

    if (race.finishOrder.length === race.horses.length || elapsed > 25000) {
      for (const h of race.horses) {
        if (!race.finishOrder.includes(h.id)) race.finishOrder.push(h.id);
      }
      clearInterval(room.interval);
      room.interval = null;
      settleRace(room);
    } else {
      io.to(room.id).emit("room:state", serializeRoom(room));
    }
  }, tickMs);
}

function settleRace(room) {
  const race = room.race;
  const { odds } = calcOdds(race);
  const firstId = race.finishOrder[0];
  const top3Ids = new Set(race.finishOrder.slice(0, 3));

  const payoutMap = new Map();
  for (const bet of race.bets) {
    let won = 0;
    if (bet.type === "win" && bet.horseId === firstId) {
      won = Math.round(bet.amount * odds[bet.horseId].win);
    } else if (bet.type === "place" && top3Ids.has(bet.horseId)) {
      won = Math.round(bet.amount * odds[bet.horseId].place);
    }
    if (won > 0) {
      const player = room.players.get(bet.playerId);
      if (player) player.money += won;
      payoutMap.set(bet.playerId, (payoutMap.get(bet.playerId) || 0) + won);
    }
  }

  room.payouts = Array.from(room.players.values()).map((p) => ({
    playerId: p.id,
    name: p.name,
    won: payoutMap.get(p.id) || 0,
    money: p.money,
  }));

  room.phase = "result";
  room.timer = 15;
  race.logs.push(`確定：1着 ${firstId}番 / 2着 ${race.finishOrder[1]}番 / 3着 ${race.finishOrder[2]}番`);
  io.to(room.id).emit("room:state", serializeRoom(room));

  room.interval = setInterval(() => {
    room.timer -= 1;
    if (room.timer <= 0) {
      clearInterval(room.interval);
      room.interval = null;
      room.race = generateRaceData(room.race.raceNo + 1);
      room.payouts = [];
      room.phase = "betting";
      room.timer = 45;
      io.to(room.id).emit("room:state", serializeRoom(room));
      startBettingTimer(room);
    } else {
      io.to(room.id).emit("room:timer", room.timer);
    }
  }, 1000);
}

function startBettingTimer(room) {
  if (room.interval) clearInterval(room.interval);
  room.interval = setInterval(() => {
    if (room.phase !== "betting") {
      clearInterval(room.interval);
      return;
    }
    room.timer -= 1;
    if (room.timer <= 0) {
      clearInterval(room.interval);
      room.interval = null;
      startRace(room);
    } else {
      io.to(room.id).emit("room:timer", room.timer);
    }
  }, 1000);
}

io.on("connection", (socket) => {
  let currentRoomId = null;

  socket.on("room:join", ({ roomId, name }) => {
    const cleanRoom = String(roomId || "1234").replace(/[^0-9A-Za-z]/g, "").slice(0, 6) || "1234";
    const cleanName = String(name || "プレイヤー").trim().slice(0, 12) || "プレイヤー";

    if (currentRoomId) socket.leave(currentRoomId);
    currentRoomId = cleanRoom;
    socket.join(cleanRoom);

    const room = rooms.get(cleanRoom) || createRoom(cleanRoom);
    if (!room.players.has(socket.id)) {
      room.players.set(socket.id, { id: socket.id, name: cleanName, money: INITIAL_MONEY });
      if (!room.interval && room.phase === "betting") {
        startBettingTimer(room);
      }
    }

    io.to(cleanRoom).emit("room:state", serializeRoom(room));
  });

  socket.on("bet:place", ({ type, horseId, amount }) => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room || room.phase !== "betting") return;

    const player = room.players.get(socket.id);
    const betAmount = Math.floor(Number(amount) || 0);
    const horse = room.race.horses.find((h) => h.id === Number(horseId));
    if (!player || !horse || betAmount < 100 || player.money < betAmount) return;
    if (type !== "win" && type !== "place") return;

    player.money -= betAmount;
    room.race.bets.push({
      playerId: socket.id,
      playerName: player.name,
      type,
      horseId: horse.id,
      amount: betAmount,
    });

    io.to(room.id).emit("room:state", serializeRoom(room));
  });

  socket.on("race:startNow", () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room || room.phase !== "betting") return;
    if (room.interval) clearInterval(room.interval);
    room.interval = null;
    startRace(room);
  });

  socket.on("disconnect", () => {
    if (!currentRoomId) return;
    const room = rooms.get(currentRoomId);
    if (!room) return;
    room.players.delete(socket.id);
    if (room.players.size === 0) {
      if (room.interval) clearInterval(room.interval);
      rooms.delete(currentRoomId);
    } else {
      io.to(currentRoomId).emit("room:state", serializeRoom(room));
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
