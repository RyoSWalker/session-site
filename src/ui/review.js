// 振り返り画面：自分のラインのデータで、何が起きていたかを示す
import { el, equipmentLabel, formatTime, learningBlock, quizOptions, yen } from "./format.js";
import { svg } from "./svg.js";
import { busiestEquipment, stateDurations } from "../core/kpi.js";
import { Simulation } from "../core/sim.js";
import { STATE_VIEW } from "./signalTower.js";

const STATE_ORDER = ["running", "starved", "blocked", "down", "setup", "idle"];

/**
 * @param {import("../core/sim.js").Simulation} sim
 * @param {{ nextStage: object|null, fails: number,
 *   learning: { record: object, save: (patch: object) => void }, unlocks: object[], playSec: number,
 *   onRetry: Function, onNext: Function, onSelect: Function }} opts
 */
export function renderReview(sim, opts) {
  const c = sim.counters;
  const t = sim.finishedAtSec ?? sim.timeSec;
  const start = sim.stage.startMoney;

  const budget = sim.economy === "budget";
  const rows = budget ? [
    ["はじめの予算", start, ""],
    ["設備費（コンベアを含む）", -c.equipmentCost, "−"],
    ["撤去・移動の払い戻し", c.refund, "+"],
  ] : [
    ["開始時の資金", start, ""],
    ["通常の売上", c.revenue, "+"],
    ["設備費（コンベアを含む）", -c.equipmentCost, "−"],
    ["敷地の拡張", -c.expansionCost, "−"],
    ["撤去・移動の払い戻し", c.refund, "+"],
  ];
  const table = el(
    "table",
    { class: "breakdown" },
    el("tbody", {}, rows.map(([label, v]) =>
      el("tr", {}, el("th", {}, label), el("td", { class: v < 0 ? "neg" : "" }, `${v < 0 ? "−" : ""}${yen(Math.abs(v))} pt`)),
    )),
    el("tfoot", {}, el("tr", {}, el("th", {}, budget ? "残った予算" : "最後の資金"), el("td", {}, `${yen(sim.money)} pt`))),
  );

  const content = el(
    "div",
    { class: "review__panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "review-title" },
    el("h2", { id: "review-title", class: "review__title" }, "クリア！"),
    el("p", { class: "review__lead" }, lead(sim)),
    effectSection(sim),
    unlockSection(sim, opts.unlocks ?? []),
    afterQuiz(sim.stage, opts.learning),
    el(
      "div",
      { class: "review__score" },
      budget ? null : el("span", { class: "review__stat" }, el("small", {}, "ゲームの中の時間"), formatTime(t)),
      budget ? el("span", { class: "review__stat" }, el("small", {}, "届かなかった回数"), `${opts.fails ?? 0} 回`) : null,
      opts.playSec != null
        ? el("span", { class: "review__stat" }, el("small", {}, `実際にかかった時間${sim.stage.estimateMin ? `（目安 ${sim.stage.estimateMin} 分）` : ""}`), formatTime(opts.playSec))
        : null,
    ),
    el(
      "div",
      { class: "review__grid" },
      el("section", {}, el("h3", {}, budget ? "予算の使い道" : "お金の内訳"), table),
      budget
        ? el("section", {}, el("h3", {}, "このステージで学んだこと"), learningBlock(sim.stage))
        : el("section", {}, el("h3", {}, "納品の推移"), deliveryChart(sim)),
    ),
    el("section", {}, el("h3", {}, "設備ごとの時間の使い方"), stateBars(sim), stateLegend()),
    el("section", { class: "review__insight" }, el("h3", {}, "何が起きていたか"), ...insights(sim)),
    el(
      "div",
      { class: "review__actions" },
      el("button", { class: "btn-primary", type: "button", onclick: opts.onRetry }, "もう一度"),
      opts.nextStage ? el("button", { class: "btn-primary", type: "button", onclick: opts.onNext }, `次へ：${opts.nextStage.name}`) : null,
      el("button", { class: "btn-secondary", type: "button", onclick: opts.onSelect }, "ステージ選択"),
    ),
  );
  return el("div", { class: "review" }, content);
}

/** はじめて自動の設備を置いた時刻（手作業台を除く）。置いていなければ null */
function firstAutomationSec(sim) {
  const c = sim.commands.find((c) => c.type === "build" && sim.defs.equipmentTypes[c.typeId]?.category !== "manual"
    && sim.defs.equipmentTypes[c.typeId]?.category !== "buffer");
  return c ? c.tick * sim.dtSec : null;
}

/** 渡されたままのライン（手を入れる前）の生産量。同じ配置なら必ず同じ結果になる */
function baselineRate(sim) {
  const stage = structuredClone(sim.stage);
  const base = new Simulation({ ...structuredClone(sim.defs), stage });
  base.runFor(stage.mission.warmupSec + stage.mission.measureSec + 1);
  return base.measurement().ratePerHour;
}

/**
 * テーマの実感：自分の一手で、ラインがどう変わったか
 * - お題：渡されたライン → 手を入れたライン の生産量と、打った手
 * - 注文：手作業だけのとき → 設備を入れてから の、1 分あたりの納品数
 */
function effectSection(sim) {
  const m = sim.measurement();
  if (m) {
    const before = baselineRate(sim);
    const after = m.ratePerHour;
    const max = Math.max(before, after, m.targetPerHour) * 1.08;
    const bar = (label, v, cls) => el("div", { class: "effect__row" },
      el("span", { class: "effect__label" }, label),
      el("span", { class: "effect__track" },
        el("span", { class: `effect__bar ${cls}`, style: `width:${(v / max) * 100}%` }),
        el("span", { class: "effect__target", style: `left:${(m.targetPerHour / max) * 100}%`, title: `目標 ${m.targetPerHour} 個/時` })),
      el("span", { class: "effect__value" }, `${Math.round(v)} 個/時`));
    const initialIds = new Set(sim.stage.equipment.map((e) => e.id));
    const added = sim.equipment.filter((e) => !initialIds.has(e.id));
    const counts = new Map();
    for (const e of added) {
      const name = equipmentLabel(sim.defs, e.typeId, e.processId);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const moves = [...counts].map(([n, k]) => `${n}を ${k} 台`).join("・");
    return el("section", { class: "effect" },
      el("h3", {}, "あなたの一手で、ラインはこう変わった"),
      bar("渡されたライン", before, "effect__bar--before"),
      bar("あなたのライン", after, "effect__bar--after"),
      el("p", { class: "effect__note" },
        `打った手：${moves || "置き方を変えた"}。生産量は ${before > 0 ? `${(after / before).toFixed(2)} 倍` : "大きく増えた"}（縦の線が目標 ${m.targetPerHour} 個/時）。`));
  }
  // 注文のステージ：設備を入れる前と後の、作る速さ
  const tAuto = firstAutomationSec(sim);
  const end = sim.finishedAtSec ?? sim.timeSec;
  const at = (t) => {
    let d = 0;
    for (const h of sim.history) if (h.t <= t) d = h.delivered;
    return d;
  };
  if (tAuto == null || tAuto <= 0 || end - tAuto <= 0) {
    return el("section", { class: "effect" },
      el("h3", {}, "やってみて、どうだった？"),
      el("p", { class: "effect__note" }, `最後まで手作業で ${sim.counters.delivered} 個を納品しました（ゲームの中で ${formatTime(end)}）。物量が増えたとき、設備に任せるとどう変わるか、もう一度試してみよう。`));
  }
  const handRate = at(tAuto) / (tAuto / 60);
  const autoRate = (sim.counters.delivered - at(tAuto)) / ((end - tAuto) / 60);
  const max = Math.max(handRate, autoRate) * 1.08 || 1;
  const bar = (label, v, cls) => el("div", { class: "effect__row" },
    el("span", { class: "effect__label" }, label),
    el("span", { class: "effect__track" }, el("span", { class: `effect__bar ${cls}`, style: `width:${(v / max) * 100}%` })),
    el("span", { class: "effect__value" }, `${v.toFixed(1)} 個/分`));
  return el("section", { class: "effect" },
    el("h3", {}, "設備を入れて、作る速さはこう変わった"),
    bar("手作業だけのとき", handRate, "effect__bar--before"),
    bar("設備を入れてから", autoRate, "effect__bar--after"),
    el("p", { class: "effect__note" },
      handRate > 0 ? `1 分あたりの納品が ${(autoRate / handRate).toFixed(1)} 倍に。しかも、あなたが歩き回らなくてもラインが作り続けてくれる。` : "設備がラインを動かし続けてくれた。"));
}

/** 作るモノの系統：このラインを任されたことと、次に派生できるモノ */
function unlockSection(sim, unlocks) {
  const p = sim.stage.product;
  if (!p) return null;
  return el("section", { class: "unlock" },
    el("p", { class: "unlock__got" }, "🔧 ", el("strong", {}, p.name), " のラインを任せられるようになった"),
    unlocks.length
      ? el("p", { class: "unlock__next" }, "ここから派生して作れるモノ：",
          ...unlocks.flatMap((s, i) => [i ? "・" : "", el("strong", {}, s.product.name), `（${s.learning?.theme ?? s.name}）`]))
      : null);
}

function lead(sim) {
  const m = sim.measurement();
  if (m) return `${sim.stage.name} ・ 生産量 ${Math.round(m.ratePerHour)} 個/時（目標 ${m.targetPerHour} 個/時）を達成しました`;
  return `${sim.stage.name} ・ ${sim.counters.delivered} 個を納品しました`;
}

/** 事後の設問（事前と同じ問い）と、楽しさの 5 段階 */
function afterQuiz(stage, learning) {
  if (!stage.quiz || !learning) return null;
  const q = stage.quiz;
  const explain = el("p", { class: "quiz__explain", hidden: true });
  const box = el("section", { class: "quiz quiz--after" },
    el("h3", {}, "おさらい：もう一度、同じ問いに答えてみよう"),
    quizOptions(q, (i) => {
      // 学習の伸びを測るため、最初の答えだけを記録する
      if (!learning.record.post) learning.save({ post: { choice: i, correct: i === q.answer } });
      const pre = learning.record.pre;
      const was = pre ? (pre.correct ? "はじめる前も正解でした。" : "はじめる前とは違う答えになりました。") : "";
      explain.textContent = `${i === q.answer ? "正解！ " : `正解は ${"ABC"[q.answer]}。`}${was}${q.explain}`;
      explain.hidden = false;
    }, true),
    explain,
    funRating(learning));
  return box;
}

function funRating(learning) {
  const stars = [1, 2, 3, 4, 5].map((n) =>
    el("button", {
      class: "fun__star",
      type: "button",
      "aria-label": `${n}`,
      onclick: () => {
        learning.save({ fun: n });
        stars.forEach((b, i) => b.classList.toggle("is-on", i < n));
        thanks.textContent = "ありがとう！";
      },
    }, "★"));
  const thanks = el("span", { class: "muted" });
  const now = learning.record.fun;
  if (now) stars.forEach((b, i) => b.classList.toggle("is-on", i < now));
  return el("div", { class: "fun" }, el("span", {}, "このステージは楽しかった？"), ...stars, thanks);
}

function deliveryChart(sim) {
  const W = 360;
  const H = 150;
  const pad = { l: 40, r: 8, t: 8, b: 22 };
  const hist = sim.history;
  const tMax = Math.max(1, hist.at(-1)?.t ?? 1);
  const vMax = Math.max(1, ...hist.map((h) => h.delivered));
  const x = (t) => pad.l + (t / tMax) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - v / vMax) * (H - pad.t - pad.b);
  const root = svg("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "納品数の推移" });
  for (const v of [0, Math.round(vMax / 2), vMax]) {
    root.append(svg("line", { class: "chart__grid", x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
    root.append(svg("text", { class: "chart__label", x: pad.l - 6, y: y(v) + 4, "text-anchor": "end" }, `${v}`));
  }
  root.append(svg("text", { class: "chart__label", x: pad.l, y: H - 4 }, "0:00"));
  root.append(svg("text", { class: "chart__label", x: W - pad.r, y: H - 4, "text-anchor": "end" }, formatTime(tMax)));
  const firstAuto = firstAutomationSec(sim);
  if (firstAuto != null) {
    root.append(svg("line", { class: "chart__mark", x1: x(firstAuto), x2: x(firstAuto), y1: pad.t, y2: H - pad.b }));
    root.append(svg("text", { class: "chart__label", x: x(firstAuto) + 4, y: pad.t + 10 }, "設備を入れた"));
  }
  const d = hist.map((h, i) => `${i ? "L" : "M"}${x(h.t).toFixed(1)} ${y(h.delivered).toFixed(1)}`).join(" ");
  root.append(svg("path", { class: "chart__line", d }));
  return root;
}

function stateBars(sim) {
  const d = stateDurations(sim.log.entries, sim.timeSec);
  const wrap = el("div", { class: "state-bars" });
  for (const eq of sim.equipment) {
    const cat = sim.typeOf(eq).category;
    if (cat === "source" || cat === "sink" || cat === "buffer") continue;
    const byState = d[eq.id];
    const total = Object.values(byState).reduce((a, b) => a + b, 0) || 1;
    const bar = el("div", { class: "state-bar" });
    for (const s of STATE_ORDER) {
      const share = byState[s] / total;
      if (share <= 0.001) continue;
      const seg = el("span", { class: `seg seg--${s}`, title: `${STATE_VIEW[s].label} ${Math.round(share * 100)}%` });
      seg.style.width = `${share * 100}%`;
      if (share > 0.08) seg.textContent = `${Math.round(share * 100)}%`;
      bar.append(seg);
    }
    wrap.append(el("div", { class: "state-row" }, el("span", { class: "state-row__name" }, `${equipmentLabel(sim.defs, eq.typeId, eq.processId)}`), bar));
  }
  return wrap;
}

function stateLegend() {
  return el(
    "div",
    { class: "state-legend" },
    ["running", "starved", "blocked", "down", "idle"].map((s) =>
      el("span", {}, el("span", { class: `seg-swatch seg--${s}` }), `${STATE_VIEW[s].icon} ${STATE_VIEW[s].label}`),
    ),
  );
}

function insights(sim) {
  const out = [];
  const b = busiestEquipment(sim);
  if (b) {
    const name = equipmentLabel(sim.defs, b.eq.typeId, b.eq.processId);
    out.push(el("p", {},
      `一番長く動き続けていたのは「${name}」（稼働 ${Math.round(b.utilization * 100)}%）。`,
      "ラインの生産量は、この一番忙しい工程の速さで決まっていました。その前の工程には「詰まり」が、後ろの工程には「材料待ち」が出ていたはずです。",
    ));
    out.push(el("p", { class: "term" }, el("strong", {}, "ボトルネック"), "：ライン全体の速さを決めている、一番遅い工程のこと。ほかの工程を速くしても、ここが変わらなければ生産量は増えません。"));
  }
  const ess = sim.essences;
  if (ess.variability) {
    const avgWip = sim.history.reduce((a, h) => a + h.wip, 0) / Math.max(1, sim.history.length);
    out.push(el("p", {},
      `工程時間のばらつきがあると、平均の能力が足りていても、前の工程が遅れた瞬間に後ろが待ち、後ろが遅れた瞬間に前が詰まります。平均の仕掛品数は ${avgWip.toFixed(1)} 個でした。`,
    ));
    out.push(el("p", { class: "term" }, el("strong", {}, "バッファ"), "：工程の間に置く仕掛品の置き場。ばらつきや故障の影響を吸収する代わりに、場所と仕掛品（お金）を使います。"));
  }
  if (ess.breakdowns) {
    const d = stateDurations(sim.log.entries, sim.timeSec);
    const down = Object.values(d).reduce((a, s) => a + s.down, 0);
    out.push(el("p", {}, `設備が故障で止まっていた時間は合計 ${formatTime(down)} でした。止まっている間は、その設備の前後にも待ちと詰まりが広がります。`));
    out.push(el("p", { class: "term" }, el("strong", {}, "稼働率"), "：設備が実際に動いていた時間の割合。故障を減らす・早く直すことが、そのまま生産量に響きます。"));
  }
  return out;
}
