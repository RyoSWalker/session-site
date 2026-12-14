// ヒント：やり方は教えず、見るべき場所だけを示す（体験が先、用語は後）

const has = (carry, k) => (carry[k] ?? 0) > 0;

/**
 * @param {import("../core/sim.js").Simulation} sim
 * @param {{ lastDeliveryAt: number, buildOpened: boolean }} ui
 * @returns {string|null}
 */
export function hintFor(sim, ui) {
  const p = sim.player;
  const t = sim.timeSec;
  const delivered = sim.counters.delivered;

  if (sim.finished) return null;

  // 故障中の設備があれば最優先
  if (sim.equipment.some((e) => e.state === "down")) {
    return "✕ が点いた設備がある。止まった設備は、そばに行くと直せる。";
  }

  // ステージ 1 の最初の数個は、次の一歩だけを示す
  if (sim.stage.tutorial && p && delivered < 1) {
    const at = p.atEq && sim.byId.get(p.atEq);
    if (at && at.typeId === "manualBench" && (at.working || Object.keys(at.inBuffer).length)) {
      return "そばにいる間だけ作業が進む。できたものは自動で持つ。全部できるまで待とう。";
    }
    if (has(p.carry, "unit")) return "製品（ひし形）ができた。納品口まで運ぼう。";
    if (has(p.carry, "part")) return "部品（丸）ができた。組立の手作業台へ運ぼう。";
    if (has(p.carry, "plate")) {
      return "板材（四角）を持った。加工の手作業台をクリックして運ぼう。";
    }
    return "資材置き場をクリックして、板材を取りに行こう。";
  }

  const order = sim.orderProgress();
  if (sim.stage.tutorial && order && order.index >= 1 && !ui.buildOpened) {
    return "注文が増えてきた。手で運ぶのは大変？「建設」から設備を買うと、ラインが自分の手を離れて動き出す。";
  }

  // 長く納品が止まっているとき
  if (sim.stage.mission && t - ui.lastDeliveryAt > 180 && t > 180) {
    return "しばらく納品が止まっている。部品や製品がどこで溜まっているか見てみよう。";
  }
  return null;
}

// ---------- 進捗の保存 ----------

const PROGRESS_KEY = "session.progress";

export function loadProgress() {
  try {
    return JSON.parse(localStorage.getItem(PROGRESS_KEY)) ?? {};
  } catch {
    return {};
  }
}

/**
 * クリアしたことと、そのときの利益を記録する。
 * 利益はステージごとの最高を残す（全ステージをクリアしたときの総合スコアに使う）
 */
export function markCleared(stageId, timeSec, profit) {
  const all = loadProgress();
  const prev = all[stageId];
  all[stageId] = {
    cleared: true,
    clears: (prev?.clears ?? 0) + 1,
    lastTimeSec: timeSec,
    bestProfit: Math.max(profit, prev?.bestProfit ?? -Infinity),
  };
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {}
}

/**
 * 総合スコア：すべてのミッションをクリアしたら、各ステージの最高利益の合計。
 * まだなら null と、残りのステージ数
 */
export function campaignScore(missionStageIds) {
  const all = loadProgress();
  const left = missionStageIds.filter((id) => !all[id]?.cleared);
  if (left.length) return { score: null, left: left.length };
  return { score: missionStageIds.reduce((a, id) => a + (all[id].bestProfit ?? 0), 0), left: 0 };
}
