// 本体：データを読み込み、ステージ選択とゲーム画面を切り替える
import { createGame } from "./game.js";
import { el, formatTime, yen } from "./format.js";
import { campaignScore, loadProgress } from "./hints.js";

const PALETTE_KEY = "session.palette";

async function loadJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} を読み込めません（${res.status}）`);
  return res.json();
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
  const [items, processes, equipmentTypes, index] = await Promise.all([
    loadJson("data/items.json"),
    loadJson("data/processes.json"),
    loadJson("data/equipmentTypes.json"),
    loadJson("data/stages.json"),
  ]);
  const stages = await Promise.all(index.stages.map((id) => loadJson(`data/${id}.json`)));
  const byId = new Map(stages.map((s) => [s.id, s]));
  root.hidden = false;

  const host = el("div", { class: "app-host" });
  root.replaceChildren(host);
  let game = null;

  const nav = {
    toSelect() {
      game?.destroy();
      game = null;
      showSelect();
    },
    toStage(id) {
      game?.destroy();
      game = createGame(host, { items, processes, equipmentTypes, stage: structuredClone(byId.get(id)) }, nav);
    },
    missionStageIds: stages.filter((s) => s.mission).map((s) => s.id),
    nextStageOf(id) {
      const playable = stages.filter((s) => s.mission);
      const i = playable.findIndex((s) => s.id === id);
      return i >= 0 && i < playable.length - 1 ? playable[i + 1] : null;
    },
  };

  function showSelect() {
    const progress = loadProgress();
    const palette = el("select", { class: "select", "aria-label": "テーマカラー" },
      el("option", { value: "blue" }, "ブルー"), el("option", { value: "red" }, "レッド"), el("option", { value: "green" }, "グリーン"));
    const cards = stages.map((s) => {
      const p = progress[s.id];
      return el("button", { class: `stage-card ${s.mission ? "" : "stage-card--demo"}`, type: "button", onclick: () => nav.toStage(s.id) },
        el("span", { class: "stage-card__level" }, s.mission ? `Lv${s.level}` : "見本"),
        el("span", { class: "stage-card__name" }, s.name),
        el("span", { class: "stage-card__desc" }, s.description),
        s.goalText ? el("span", { class: "stage-card__goal" }, s.goalText) : null,
        p?.cleared ? el("span", { class: "stage-card__best" }, `✓ クリア済み（前回 ${formatTime(p.lastTimeSec)}）`) : null);
    });
    host.replaceChildren(
      el("div", { class: "select-screen" },
        el("header", { class: "header" },
          el("h1", { class: "header__title" }, "SESSION"),
          el("span", { class: "header__stage" }, "製造ライン構築シミュレーション"),
          el("span", { class: "header__spacer" }),
          el("label", { class: "header__palette" }, "テーマ ", palette)),
        el("main", { class: "select-main" },
          el("h2", { class: "select-title" }, "ステージを選ぶ"),
          el("p", { class: "muted" }, "理想の工場から、現実の工場へ。ステージが進むごとに、現実の要素が 1 つずつ加わります。"),
          campaignBanner(),
          el("div", { class: "stage-grid" }, cards))));
    initPalette(palette);
  }

  function campaignBanner() {
    const c = campaignScore(nav.missionStageIds);
    if (c.score === null) {
      return el("p", { class: "campaign campaign--todo" },
        `すべてのステージをクリアすると、各ステージの利益の合計が「総合スコア」になります（あと ${c.left} ステージ）。`);
    }
    return el("div", { class: "campaign" },
      el("span", { class: "campaign__label" }, "総合スコア（各ステージの最高利益の合計）"),
      el("span", { class: "campaign__value" }, `${yen(c.score)} 円`),
      el("span", { class: "muted" }, "設備への投資を見直すと、もっと伸ばせるかも。"));
  }

  showSelect();
}
