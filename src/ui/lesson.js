// 座学：演習（シミュレーター）の前に読む、教科書のような基礎解説
// ページごとに 見出し・本文・図（工程の流れ／棒グラフ）・例題 を持つ。最後のページで演習へ橋渡しする
import { el, learningBlock } from "./format.js";

/** 「**太字**」を <strong> にした本文の段落 */
function para(text) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return el("p", {}, ...parts.map((t, i) => (i % 2 ? el("strong", {}, t) : t)));
}

/** 工程の流れの図：箱を矢印でつなぐ。mark で強調（ボトルネック・バッファ・停止など） */
function flowFigure(fig) {
  const out = el("div", { class: "fig-flow", role: "img", "aria-label": fig.steps.map((s) => s.label).join(" → ") });
  fig.steps.forEach((s, i) => {
    if (i) out.append(el("span", { class: "fig-flow__arrow", "aria-hidden": "true" }, "→"));
    out.append(el("div", { class: `fig-step ${s.mark ? `fig-step--${s.mark}` : ""}` },
      el("strong", {}, s.label), s.sub ? el("small", {}, s.sub) : null));
  });
  return out;
}

/** 棒グラフの図：値を横棒で比べる */
function barsFigure(fig) {
  const max = Math.max(...fig.rows.map((r) => r.value)) * 1.05 || 1;
  return el("figure", { class: "fig-bars" },
    ...fig.rows.map((r) => el("div", { class: "fig-bars__row" },
      el("span", { class: "fig-bars__label" }, r.label),
      el("span", { class: "fig-bars__track" },
        el("span", { class: `fig-bars__bar ${r.mark ? `fig-bars__bar--${r.mark}` : ""}`, style: `width:${(r.value / max) * 100}%` })),
      el("span", { class: "fig-bars__value" }, `${r.value} ${fig.unit ?? ""}`))),
    fig.caption ? el("figcaption", {}, fig.caption) : null);
}

function figure(fig) {
  if (!fig) return null;
  if (fig.type === "flow") return flowFigure(fig);
  if (fig.type === "bars") return barsFigure(fig);
  return null;
}

/**
 * @param {object} stage お題（lesson を持つ）
 * @param {{ onDone: Function, doneLabel?: string, page?: number }} opts
 * @returns {HTMLElement}
 */
export function renderLesson(stage, opts) {
  const pages = stage.lesson?.pages ?? [];
  let page = Math.min(opts.page ?? 0, pages.length - 1);
  const panel = el("div", { class: "review__panel lesson", role: "dialog", "aria-modal": "true", "aria-labelledby": "lesson-title" });
  const root = el("div", { class: "review" }, panel);

  function render() {
    const p = pages[page];
    const last = page === pages.length - 1;
    const dots = el("ol", { class: "lesson__dots", "aria-label": "ページ" },
      ...pages.map((q, i) => el("li", { class: i === page ? "is-current" : i < page ? "is-read" : "", "aria-current": i === page ? "step" : null },
        el("button", { type: "button", title: q.title, onclick: () => go(i) }, String(i + 1)))));
    // replaceChildren は null を文字として書くので、無い要素は除く
    panel.replaceChildren(...[
      el("div", { class: "lesson__top" },
        el("span", { class: "lesson__kicker" }, `座学・Lv${stage.level}　${stage.learning?.theme ?? stage.name}`),
        dots,
        last ? null : el("button", { class: "lesson__skip", type: "button", onclick: opts.onDone }, opts.doneLabel ? opts.doneLabel : "演習へとばす")),
      el("h2", { id: "lesson-title", class: "lesson__title" }, p.title),
      el("div", { class: "lesson__body" }, ...p.body.map(para)),
      figure(p.figure),
      p.example
        ? el("aside", { class: "lesson__example" }, el("strong", {}, p.example.title ?? "例題"), ...p.example.body.map(para))
        : null,
      p.summary
        ? el("div", { class: "lesson__summary" },
            stage.problem ? el("p", { class: "intro__goal" }, `お題：${stage.problem}`) : null,
            el("h3", {}, "このテーマのまとめ"),
            learningBlock(stage))
        : null,
      el("div", { class: "review__actions lesson__nav" },
        page > 0 ? el("button", { class: "btn-secondary", type: "button", onclick: () => go(page - 1) }, "← 前へ") : null,
        last
          ? el("button", { class: "btn-primary", type: "button", onclick: opts.onDone }, opts.doneLabel ?? "演習へ進む →")
          : el("button", { class: "btn-primary", type: "button", onclick: () => go(page + 1) }, "次へ →")),
    ].filter(Boolean));
    panel.scrollTop = 0;
    panel.querySelector(".lesson__nav .btn-primary")?.focus();
  }
  function go(i) {
    page = Math.max(0, Math.min(pages.length - 1, i));
    render();
  }
  render();
  return root;
}
