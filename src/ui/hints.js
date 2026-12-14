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
    if (has(p.carry, "part")) {
      // 納品口がコイルを受け取るライン（テーマ 1）なら納品口へ、そうでなければ組立へ
      const dockTakesPart = sim.equipment.some((e) => sim.typeOf(e).category === "sink" && "part" in sim.processOf(e).inputs);
      return dockTakesPart ? "コイル（しまの四角）ができた。納品口まで運ぼう。" : "コイル（しまの四角）ができた。組立の手作業台へ運ぼう。";
    }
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
    if (m.phase === "warmup") return "ラインが落ち着くのを待っている。待つ間に、ずっと緑の設備と、黄色や赤になる設備を見比べよう。";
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

/** クリアしたことを記録する（スコアは持たない。研修では、テーマを実感できたかを大事にする） */
export function markCleared(stageId, timeSec) {
  const all = loadProgress();
  const prev = all[stageId];
  all[stageId] = {
    cleared: true,
    clears: (prev?.clears ?? 0) + 1,
    lastTimeSec: timeSec,
  };
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(all));
  } catch {}
}

