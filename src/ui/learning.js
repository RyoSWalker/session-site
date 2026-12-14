// 学習の記録：楽しく学べたかを確かめるための指標
// - 事前・事後の設問（同じ問い）：遊ぶ前と、クリアした後に答える。正答の変化で「学べたか」を見る
// - 楽しさ（1〜5）：クリアした後に答える
// - 挑戦の回数：クリアまでに測定で届かなかった回数（詰将棋の「手数」に近い）
// ブラウザの localStorage にだけ残す。講師に渡すときは「記録をコピー」で書き出す

const LEARNING_KEY = "session.learning";

export function loadLearning() {
  try {
    return JSON.parse(localStorage.getItem(LEARNING_KEY)) ?? {};
  } catch {
    return {};
  }
}

/** ステージの記録に値を足す（すでにある値は、明示したものだけ上書き） */
export function recordLearning(stageId, patch) {
  const all = loadLearning();
  all[stageId] = { ...all[stageId], ...patch };
  try {
    localStorage.setItem(LEARNING_KEY, JSON.stringify(all));
  } catch {}
  return all[stageId];
}

export function clearLearning() {
  try {
    localStorage.removeItem(LEARNING_KEY);
    localStorage.removeItem("session.progress");
  } catch {}
}

/**
 * まとめ：事前・事後の正答数、楽しさの平均、クリアしたステージ数
 * @param {object[]} stages 設問を持つステージ
 */
export function learningSummary(stages, progress) {
  const all = loadLearning();
  const rows = stages.map((s) => {
    const r = all[s.id] ?? {};
    return {
      stage: s,
      pre: r.pre ?? null, // { choice, correct }
      post: r.post ?? null,
      fun: r.fun ?? null,
      fails: r.fails ?? null,
      clearSec: r.clearSec ?? null,
      cleared: Boolean(progress[s.id]?.cleared),
    };
  });
  const both = rows.filter((r) => r.pre && r.post);
  const funs = rows.filter((r) => r.fun);
  return {
    rows,
    answeredBoth: both.length,
    preCorrect: both.filter((r) => r.pre.correct).length,
    postCorrect: both.filter((r) => r.post.correct).length,
    funAvg: funs.length ? funs.reduce((a, r) => a + r.fun, 0) / funs.length : null,
    cleared: rows.filter((r) => r.cleared).length,
  };
}

/** 講師に渡す用：タブ区切りの表 */
export function learningTsv(summary) {
  const head = ["ステージ", "学ぶこと", "事前", "事後", "楽しさ", "届かなかった回数", "クリアまでの時間（秒）"];
  const mark = (a) => (a ? (a.correct ? "正解" : "不正解") : "");
  const lines = summary.rows.map((r) =>
    [r.stage.name, r.stage.learning?.theme ?? "", mark(r.pre), mark(r.post), r.fun ?? "", r.fails ?? "", r.clearSec != null ? Math.round(r.clearSec) : ""].join("\t"));
  return [head.join("\t"), ...lines].join("\n");
}
