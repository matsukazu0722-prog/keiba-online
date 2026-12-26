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
        // ① ゴール手前（820〜985）で1回だけ引き返す！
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
        }
        // ② 終盤（550〜990）でロケット加速して一気にゴールへ！
        else if (h.progress >= 550 && Math.random() < 0.075) {
          step = 160 + Math.random() * 200;
          h.stunt = 'rocket';
          room.race.logs.push(`🚀 ${h.id}番 ${h.name} がロケット噴射で一気に突っ込む！`);
        }
        // ③ 引き返しクールダウン中は少し足踏み
        else if (h.backCooldown > 0 && h.progress < 760 && Math.random() < 0.15) {
          step = -15;
          h.stunt = 'freeze';
        }
      } else {
        step = Math.max(28, step * 2.2);
        h.stunt = 'rocket';
      }

      h.progress = Math.max(0, Math.min(TRACK_LENGTH, h.progress + step));

      // ゴール到達判定（引き返しで戻ったフレームは未ゴール扱い）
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

      // 4着以下は現在地の高い順に並べて補完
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
