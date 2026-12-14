// 床の上の位置の計算（単位はマス）

/** 設備のポートの位置（マス座標） */
export function portPoint(eq, type, dir, portIdx = 0) {
  const p = type.ports[dir][portIdx];
  if (!p) return null;
  return { x: eq.pos.x + p.x, y: eq.pos.y + p.y };
}

/** 設備の中心（作業者が立つ場所） */
export function centerOf(eq, type) {
  return { x: eq.pos.x + type.footprint.w / 2, y: eq.pos.y + type.footprint.h / 2 };
}

/** 作業者が立つ場所：設備の手前（下側）。床の端なら奥（上側） */
export function standPoint(eq, type, floor) {
  const x = eq.pos.x + type.footprint.w / 2;
  const below = eq.pos.y + type.footprint.h + 0.45;
  return { x, y: below <= floor.h - 0.3 ? below : eq.pos.y - 0.45 };
}

/** 出口から入口へ、横 → 縦 → 横の折れ線でつなぐ */
export function conveyorPath(a, b) {
  if (a.y === b.y) return [a, b];
  const mx = (a.x + b.x) / 2;
  return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b];
}

export function pathLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  }
  return len;
}

/** 折れ線の始点から距離 d の位置 */
export function pointAt(points, d) {
  let rest = d;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (rest <= seg || i === points.length - 1) {
      const t = seg === 0 ? 0 : Math.min(rest / seg, 1);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    rest -= seg;
  }
  return { ...points[0] };
}

/** 2 つの長方形が重なるか（辺が接するだけなら重ならない） */
export function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
