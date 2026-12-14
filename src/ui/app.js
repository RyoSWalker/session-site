// 本体：データを読み込み、シミュレーションを回して描く
import { Simulation } from "../core/sim.js";
import { utilization, throughputPerHour } from "../core/kpi.js";
import { LineView } from "./lineView.js";
import { STATE_VIEW } from "./signalTower.js";

const PALETTE_KEY = "session.palette";
const SPEEDS = [1, 4, 16];
const MAX_STEPS_PER_FRAME = 2000;

async function loadJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} を読み込めません（${res.status}）`);
  return res.json();
}

async function loadDefs(stageId) {
  const [items, processes, equipmentTypes, stage] = await Promise.all([
    loadJson("data/items.json"),
    loadJson("data/processes.json"),
    loadJson("data/equipmentTypes.json"),
    loadJson(`data/${stageId}.json`),
  ]);
  return { items, processes, equipmentTypes, stage };
}

const yen = (n) => n.toLocaleString("ja-JP");

function formatTime(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${h}:${pad(m)}:${pad(s % 60)}`;
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  e.append(...children);
  return e;
}

function meter(label, unit) {
  const value = el("span", {}, "—");
  const node = el(
    "div",
    { class: "meter" },
    el("div", { class: "meter__label" }, label),
    el("div", { class: "meter__value" }, value, unit ? el("span", { class: "meter__unit" }, unit) : ""),
  );
  return { node, value };
}

function initPalette(select) {
  let saved = "blue";
  try {
    saved = localStorage.getItem(PALETTE_KEY) ?? "blue";
  } catch {}
  document.documentElement.dataset.palette = saved;
  select.value = saved;
  select.addEventListener("change", () => {
    document.documentElement.dataset.palette = select.value;
    try {
      localStorage.setItem(PALETTE_KEY, select.value);
    } catch {}
  });
}

export async function startApp(root) {
  const defs = await loadDefs("stage0");
  root.hidden = false;

  // ヘッダー
  const pauseBtn = el("button", { class: "btn", type: "button", "aria-pressed": "false" }, "一時停止");
  const speedBtns = SPEEDS.map((s) => el("button", { class: "btn", type: "button", "aria-pressed": "false" }, `${s}×`));
  const resetBtn = el("button", { class: "btn", type: "button" }, "最初から");
  const palette = el(
    "select",
    { class: "select", "aria-label": "テーマカラー" },
    el("option", { value: "blue" }, "ブルー"),
    el("option", { value: "red" }, "レッド"),
    el("option", { value: "green" }, "グリーン"),
  );
  root.append(
    el(
      "header",
      { class: "header" },
      el("h1", { class: "header__title" }, "SESSION"),
      el("span", { class: "header__stage" }, defs.stage.name),
      el("span", { class: "header__spacer" }),
      el("div", { class: "controls" }, pauseBtn, ...speedBtns, resetBtn),
      palette,
    ),
  );
  initPalette(palette);

  // ダッシュボード
  const m = {
    time: meter("経過時間"),
    money: meter("資金", "円"),
    delivered: meter("納品数", "個"),
    throughput: meter("スループット", "個/時"),
  };
  const dash = el("section", { class: "dashboard", "aria-label": "指標" }, ...Object.values(m).map((x) => x.node));
  root.append(dash);

  // ライン
  const floorWrap = el("section", { class: "floor-wrap" });
  root.append(floorWrap);

  // 凡例
  const lampColor = { red: "var(--lamp-red)", yellow: "var(--lamp-yellow)", green: "var(--lamp-green)" };
  const legend = el("section", { class: "legend", "aria-label": "ランプの見方" });
  for (const v of Object.values(STATE_VIEW)) {
    const [color, mode] = Object.entries(v.lamps)[0] ?? [null];
    const dot = el("span", { class: "legend__lamp" });
    dot.style.background = color ? lampColor[color] : "var(--lamp-off)";
    const text = `${v.icon} ${v.label}${mode === "blink" ? "（点滅）" : ""}${Object.keys(v.lamps).length > 1 ? "（黄＋緑）" : ""}`;
    legend.append(el("span", { class: "legend__item" }, dot, text));
  }
  root.append(legend);

  // シミュレーション
  let sim, view, utilMeters;
  function build() {
    sim = new Simulation(structuredClone(defs));
    floorWrap.replaceChildren();
    view = new LineView(floorWrap, sim);
    // 設備ごとの稼働率メーター
    for (const um of utilMeters ?? []) um.node.remove();
    utilMeters = sim.equipment.map((eq) => {
      const mt = meter(`稼働率 ${sim.typeOf(eq).name}`, "%");
      mt.eqId = eq.id;
      dash.append(mt.node);
      return mt;
    });
    view.render();
    renderDashboard();
  }

  function renderDashboard() {
    const t = sim.timeSec;
    m.time.value.textContent = formatTime(t);
    m.money.value.textContent = yen(sim.money);
    m.delivered.value.textContent = String(sim.counters.delivered);
    m.throughput.value.textContent = throughputPerHour(sim.counters.delivered, t).toFixed(0);
    const u = utilization(sim.log.entries, t);
    for (const um of utilMeters) um.value.textContent = ((u[um.eqId] ?? 0) * 100).toFixed(1);
  }

  // 操作
  let paused = false;
  let speed = 1;
  function syncButtons() {
    pauseBtn.setAttribute("aria-pressed", String(paused));
    pauseBtn.textContent = paused ? "再開" : "一時停止";
    speedBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(SPEEDS[i] === speed)));
  }
  pauseBtn.addEventListener("click", () => {
    paused = !paused;
    syncButtons();
  });
  speedBtns.forEach((b, i) =>
    b.addEventListener("click", () => {
      speed = SPEEDS[i];
      syncButtons();
    }),
  );
  resetBtn.addEventListener("click", () => {
    acc = 0;
    build();
  });
  syncButtons();
  build();

  // ループ：実時間 × 速度ぶんだけ固定刻みで進める
  let last = performance.now();
  let acc = 0;
  let lastDash = 0;
  function frame(now) {
    const realDt = Math.min((now - last) / 1000, 0.25); // タブが裏にいた後の跳びを抑える
    last = now;
    if (!paused) {
      acc += realDt * speed;
      let steps = 0;
      while (acc >= sim.dtSec - 1e-9 && steps < MAX_STEPS_PER_FRAME) {
        sim.step();
        acc -= sim.dtSec;
        steps++;
      }
    }
    view.render();
    if (now - lastDash > 250) {
      renderDashboard();
      lastDash = now;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // 開発中の確認用
  globalThis.__session = { get sim() { return sim; } };
}
