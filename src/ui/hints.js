// ヒント：やり方は教えず、見るべき場所だけを示す（体験が先、用語は後）
import { TAP } from "./format.js";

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
    if (has(p.carry, "unit")) return "モーター（軸つきの丸）ができた。納品口まで運ぼう。";
    if (has(p.carry, "part")) return "コイル（しまの四角）ができた。組立の手作業台へ運ぼう。";
    if (has(p.carry, "plate")) {
      return `銅線（輪）を持った。巻線の手作業台を${TAP}して運ぼう。`;
    }
    return `資材置き場を${TAP}して、銅線を取りに行こう。`;
  }

  // お題（生産量）：結果を見てから、見る場所を示す
  const m = sim.measurement();
  if (m) {
    if (m.phase === "failed") {
      return ui.buildOpened && ui.fails > 1
        ? `この配置では ${Math.round(m.ratePerHour)} 個/時。${sim.stage.hint ?? ""}`
        : `目標に届かなかった（${Math.round(m.ratePerHour)} 個/時）。${sim.stage.hint ?? "どこで待ちや詰まりが起きているか見てみよう。"}`;
    }
    if (m.phase === "warmup") return "ラインが落ち着くのを待っている。速度を上げると早く結果が出る（上の 4×・16×・32×）。";
    if (m.phase === "measuring") return "生産量を測っている。ランプの色を見比べながら待とう。";
    return null;
  }

  const order = sim.orderProgress();
  if (sim.stage.tutorial && order && order.index >= 1 && !ui.buildOpened) {
    return "注文が増えてきた。手で運ぶのは大変？「建設」から設備を買うと、ラインが自分の手を離れて動き出す。";
  }

  // 長く納品が止まっているとき
  if (sim.orderProgress() && t - ui.lastDeliveryAt > 180 && t > 180) {
    return "しばらく納品が止まっている。コイルやモーターがどこで溜まっているか見てみよう。";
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
 * クリアしたことと、そのときの成績を記録する。成績はステージごとの最高を残す
 * （全ステージをクリアしたときの総合スコアに使う）
 * - 注文のステージ：利益
 * - お題（予算）のステージ：残した予算。少ない手で解くほど高い（詰将棋の「短手数」）
 */
export function stageScore(sim) {
  return sim.economy === "budget" ? sim.money : sim.money - sim.stage.startMoney;
}

export function markCleared(stageId, timeSec, score) {
  const all = loadProgress();
  const prev = all[stageId];
  all[stageId] = {
    cleared: true,
    clears: (prev?.clears ?? 0) + 1,
    lastTimeSec: timeSec,
    bestScore: Math.max(score, prev?.bestScore ?? prev?.bestProfit ?? -Infinity),
  };
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {}
}

/**
 * 総合スコア：すべてのミッションをクリアしたら、各ステージの最高成績（利益・残した予算）の合計。
 * まだなら null と、残りのステージ数
 */
export function campaignScore(missionStageIds) {
  const all = loadProgress();
  const left = missionStageIds.filter((id) => !all[id]?.cleared);
  if (left.length) return { score: null, left: left.length };
  return { score: missionStageIds.reduce((a, id) => a + (all[id].bestScore ?? all[id].bestProfit ?? 0), 0), left: 0 };
}
