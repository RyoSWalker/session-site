// 表示用の整形

export const yen = (n) => Math.round(n).toLocaleString("ja-JP");

/** 指で操作する端末（スマホ・タブレット）か。文言と、建設を 2 回タップで決める動きに使う */
export const IS_TOUCH = Boolean(globalThis.matchMedia?.("(pointer: coarse)").matches);
/** 「クリック」か「タップ」か */
export const TAP = IS_TOUCH ? "タップ" : "クリック";

export function formatTime(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, "0");
  return `${h}:${pad(m)}:${pad(s % 60)}`;
}

/** HTML 要素を作る小さな関数 */
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

/** 設備の表示名（工程を選べる設備は工程名を付ける） */
export function equipmentLabel(defs, typeId, processId) {
  const type = defs.equipmentTypes[typeId];
  if (type.processes?.length > 1) return `${type.name}（${defs.processes[processId].name}）`;
  return type.name;
}

/**
 * 設問の選択肢。選ぶと onPick(i)。reveal なら正解・不正解を色で示す
 * @param {{ q: string, options: string[], answer: number }} quiz
 */
export function quizOptions(quiz, onPick, reveal) {
  const list = el("div", { class: "quiz__options", role: "group", "aria-label": quiz.q });
  const buttons = quiz.options.map((text, i) =>
    el("button", {
      class: "quiz__option",
      type: "button",
      onclick: () => {
        buttons.forEach((b, j) => {
          b.setAttribute("aria-pressed", String(i === j));
          if (reveal) {
            b.disabled = true;
            b.classList.toggle("is-correct", j === quiz.answer);
            b.classList.toggle("is-wrong", i === j && j !== quiz.answer);
          }
        });
        onPick(i);
      },
    }, `${"ABC"[i] ?? i + 1}. ${text}`));
  list.append(...buttons);
  return el("div", {}, el("p", { class: "quiz__q" }, quiz.q), list);
}

/** ステージで学ぶこと・大切なこと・なぜ改善するのか */
export function learningBlock(stage) {
  const l = stage.learning;
  if (!l) return null;
  return el("dl", { class: "learn" },
    el("dt", {}, "学ぶこと"), el("dd", {}, l.theme),
    el("dt", {}, "大切なこと"), el("dd", {}, l.point),
    el("dt", {}, "なぜ改善する？"), el("dd", {}, l.why));
}
