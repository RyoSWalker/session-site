// 表示用の整形

export const yen = (n) => Math.round(n).toLocaleString("ja-JP");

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
