// 本体：データを読み込み、ステージ選択とゲーム画面を切り替える
import { createGame } from "./game.js";
import { el, learningBlock } from "./format.js";
import { clearLearning, learningSummary, learningTsv, loadLearning } from "./learning.js";
import { loadProgress } from "./hints.js";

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
    /** 作るモノの系統で、このステージから派生するステージ */
    childrenOf: (id) => stages.filter((s) => s.product?.from === id),
    nextStageOf(id) {
      const playable = stages.filter((s) => s.mission);
      const i = playable.findIndex((s) => s.id === id);
      return i >= 0 && i < playable.length - 1 ? playable[i + 1] : null;
    },
  };

  function frame(title, ...body) {
    const palette = el("select", { class: "select", "aria-label": "テーマカラー" },
      el("option", { value: "blue" }, "ブルー"), el("option", { value: "red" }, "レッド"), el("option", { value: "green" }, "グリーン"));
    host.replaceChildren(
      el("div", { class: "select-screen" },
        el("header", { class: "header" },
          el("h1", { class: "header__title" }, "SESSION"),
          el("span", { class: "header__stage" }, "製造ライン構築シミュレーション"),
          el("span", { class: "header__spacer" }),
          el("label", { class: "header__palette" }, "テーマ ", palette)),
        el("main", { class: "select-main" }, el("h2", { class: "select-title" }, title), ...body)));
    initPalette(palette);
  }

  /**
   * トップ：サイトのテーマ（テキスト × シミュレーションで製造業のノウハウを学ぶ）と、
   * 教育テーマごとのアジェンダ。上から順に進める
   */
  function showSelect() {
    const progress = loadProgress();
    const learning = loadLearning();
    const agenda = stages.filter((s) => s.mission);
    const extras = stages.filter((s) => !s.mission);
    const totalMin = agenda.reduce((a, s) => a + (s.estimateMin ?? 0), 0);
    const doneCount = agenda.filter((s) => progress[s.id]?.cleared).length;
    const nextUp = agenda.find((s) => !progress[s.id]?.cleared);

    const item = (s, i) => {
      const p = progress[s.id];
      const r = learning[s.id];
      const parent = s.product?.from ? byId.get(s.product.from) : null;
      const needParent = parent && !progress[parent.id]?.cleared;
      return el("article", { id: `row-${s.id}`, class: `agenda-item ${p?.cleared ? "is-cleared" : ""} ${s === nextUp ? "is-next" : ""}` },
        el("div", { class: "agenda-item__no", "aria-hidden": "true" }, p?.cleared ? "✓" : String(i + 1)),
        el("div", { class: "agenda-item__body" },
          el("div", { class: "stage-row__head" },
            el("div", {},
              el("p", { class: "agenda-item__kicker" }, `テーマ ${i + 1}・Lv${s.level}・約 ${s.estimateMin ?? "?"} 分`),
              el("h3", { class: "agenda-item__theme" }, s.learning?.theme ?? s.name)),
            el("span", { class: "header__spacer" }),
            p?.cleared ? el("span", { class: "agenda-item__done" }, `完了${r?.fun ? `・楽しさ ${"★".repeat(r.fun)}` : ""}`) : null,
            el("button", { class: p?.cleared ? "btn-secondary" : "btn-primary", type: "button", onclick: () => nav.toStage(s.id) },
              p?.cleared ? "もう一度" : s === nextUp ? "このテーマを始める" : "始める")),
          el("p", { class: "stage-row__meta" },
            el("span", {}, `演習：${s.name}`),
            s.product ? el("span", { class: "stage-row__product" }, `作るモノ：${s.product.name}`) : null,
            needParent ? el("span", { class: "stage-row__order" }, `おすすめ：先にテーマ ${agenda.indexOf(parent) + 1}`) : null),
          s.problem ? el("p", { class: "stage-row__problem" }, el("strong", {}, "お題　"), s.problem) : null,
          learningBlock(s)));
    };

    frame("製造業のノウハウを、読んで・動かして身につける",
      el("p", { class: "lead" },
        "このサイトは、製造ラインの改善に欠かせない考え方を、テキストとシミュレーションの両方から学ぶ教材です。",
        "テキストで考え方をつかみ、シミュレーションでは課題を抱えたラインに自分の手で改善を加えて、その効果を数字と目で確かめます。",
        "読むだけ、遊ぶだけでは身につきにくい現場のノウハウを、2 つを行き来しながら実感として覚えていきます。"),
      el("ol", { class: "flow", "aria-label": "各テーマの進め方" },
        ...["テキストで学ぶ", "自分の考えを答える", "ラインに手を入れる", "効果を確かめる", "ふり返る"].map((t) => el("li", {}, t))),
      el("section", { class: "agenda", "aria-labelledby": "agenda-title" },
        el("div", { class: "agenda__head" },
          el("h2", { id: "agenda-title", class: "agenda__title" }, "アジェンダ"),
          el("span", { class: "muted" }, `全 ${agenda.length} テーマ・約 ${totalMin} 分・${doneCount} / ${agenda.length} 完了`),
          el("span", { class: "header__spacer" }),
          el("button", { class: "btn-secondary", type: "button", onclick: showRecord }, "学習の記録を見る")),
        el("div", { class: "agenda__list" }, agenda.map(item))),
      productTree(progress),
      extras.length
        ? el("section", { class: "extras" },
            el("h3", {}, "付録"),
            ...extras.map((s) => el("p", { class: "extras__item" },
              el("strong", {}, s.name), el("span", { class: "muted" }, `　${s.description}　`),
              el("button", { class: "btn-secondary", type: "button", onclick: () => nav.toStage(s.id) }, "見る"))))
        : null);
  }

  /**
   * 作るモノの系統図：基本の小型モーターから、お題ごとに派生していく。
   * クリアしたモノは「任せられる」になり、その先の派生が開く
   */
  function productTree(progress) {
    const withProduct = stages.filter((s) => s.product);
    if (!withProduct.length) return null;
    const totalMin = stages.reduce((a, s) => a + (s.estimateMin ?? 0), 0);
    const node = (s) => {
      const cleared = Boolean(progress[s.id]?.cleared);
      const parentCleared = !s.product.from || Boolean(progress[s.product.from]?.cleared);
      const state = cleared ? "is-done" : parentCleared ? "is-open" : "is-locked";
      const kids = withProduct.filter((c) => c.product.from === s.id);
      return el("li", {},
        el("button", {
          class: `tree__node ${state}`, type: "button",
          onclick: () => document.getElementById(`row-${s.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
        },
          el("span", { class: "tree__mark", "aria-hidden": "true" }, cleared ? "✓" : parentCleared ? "▶" : "🔒"),
          el("span", { class: "tree__name" }, s.product.name),
          el("span", { class: "tree__sub" }, `Lv${s.level} ${s.learning?.theme ?? s.name}・約 ${s.estimateMin ?? "?"} 分`)),
        kids.length ? el("ul", {}, kids.map(node)) : null);
    };
    return el("section", { class: "tree", "aria-label": "作るモノの系統" },
      el("div", { class: "tree__head" },
        el("h3", {}, "作るモノの系統"),
        el("span", { class: "muted" }, `基本の小型モーターから、お題ごとに派生したモノを作る。全部で約 ${totalMin} 分。`)),
      el("ul", { class: "tree__root" }, withProduct.filter((s) => !s.product.from).map(node)));
  }

  /** 学習の記録：事前・事後の正答、楽しさ、届かなかった回数（eラーニングの指標） */
  function showRecord() {
    const quizStages = stages.filter((s) => s.quiz);
    const sum = learningSummary(quizStages, loadProgress());
    const mark = (a) => (a ? (a.correct ? "○ 正解" : "× 不正解") : "—");
    const tile = (label, value, note) => el("div", { class: "record__tile" },
      el("small", {}, label), el("strong", {}, value), note ? el("span", { class: "muted" }, note) : null);
    const status = el("span", { class: "muted", role: "status" });
    const tsv = learningTsv(sum);
    frame("学習の記録",
      el("p", { class: "muted" },
        "同じ問いに、遊ぶ前とクリアした後で答えています。正解が増えていれば、遊びながら学べたということ。楽しさは各ステージのクリア後に聞いています。記録はこのブラウザにだけ残ります。"),
      el("div", { class: "record__tiles" },
        tile("事前の正答", sum.answeredBoth ? `${sum.preCorrect} / ${sum.answeredBoth}` : "—", "遊ぶ前"),
        tile("事後の正答", sum.answeredBoth ? `${sum.postCorrect} / ${sum.answeredBoth}` : "—", "クリア後"),
        tile("学びの伸び", sum.answeredBoth ? `${sum.postCorrect - sum.preCorrect >= 0 ? "+" : ""}${sum.postCorrect - sum.preCorrect} 問` : "—", "事後 − 事前"),
        tile("楽しさの平均", sum.funAvg != null ? `★ ${sum.funAvg.toFixed(1)}` : "—", "5 段階"),
        tile("クリア", `${sum.cleared} / ${quizStages.length}`, "ステージ")),
      el("table", { class: "record__table" },
        el("thead", {}, el("tr", {}, ...["ステージ", "学ぶこと", "事前", "事後", "楽しさ", "届かなかった回数", "かかった時間", "目安"].map((h) => el("th", {}, h)))),
        el("tbody", {}, sum.rows.map((r) => el("tr", {},
          el("td", {}, r.stage.name),
          el("td", {}, r.stage.learning?.theme ?? ""),
          el("td", { class: r.pre?.correct ? "ok" : "" }, mark(r.pre)),
          el("td", { class: r.post?.correct ? "ok" : "" }, mark(r.post)),
          el("td", {}, r.fun ? "★".repeat(r.fun) : "—"),
          el("td", {}, r.stage.mission?.kind === "throughput" && r.fails != null ? `${r.fails} 回` : "—"),
          el("td", {}, r.playSec != null ? `${(r.playSec / 60).toFixed(1)} 分` : "—"),
          el("td", {}, r.stage.estimateMin ? `${r.stage.estimateMin} 分` : "—"))))),
      el("div", { class: "review__actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: showSelect }, "← ステージ選択"),
        el("button", {
          class: "btn-secondary", type: "button",
          onclick: async () => {
            try {
              await navigator.clipboard.writeText(tsv);
              status.textContent = "コピーしました。表計算ソフトに貼り付けられます。";
            } catch {
              status.textContent = "コピーできませんでした。";
            }
          },
        }, "記録をコピー（講師に渡す用）"),
        el("button", {
          class: "btn-secondary", type: "button",
          onclick: () => {
            if (!confirm("学習の記録とクリアの記録をすべて消します。よろしいですか？")) return;
            clearLearning();
            showRecord();
          },
        }, "記録を消す"),
        status));
  }

  showSelect();
}
