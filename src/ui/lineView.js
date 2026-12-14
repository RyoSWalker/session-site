// ラインの描画（2D 見下ろし、SVG）
// シミュレーションの状態を読むだけで、書き換えない
import { svg } from "./svg.js";
import { SignalTower, STATE_VIEW } from "./signalTower.js";

const CELL = 40; // 1 マスの大きさ[px]
const BELT_H = 16;

const sumOf = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);

export class LineView {
  /**
   * @param {HTMLElement} container
   * @param {import("../core/sim.js").Simulation} sim
   */
  constructor(container, sim) {
    this.sim = sim;
    const { w, h } = sim.stage.floor;
    const W = w * CELL;
    const H = h * CELL;
    this.root = svg("svg", {
      class: "floor",
      viewBox: `-10 -10 ${W + 20} ${H + 20}`,
      width: W + 20,
      role: "img",
      "aria-label": "ラインの様子",
    });

    // 床とマス目
    this.root.append(svg("rect", { class: "floor__bg", x: 0, y: 0, width: W, height: H, rx: 8 }));
    const grid = svg("g");
    for (let x = 1; x < w; x++) grid.append(svg("line", { class: "floor__grid", x1: x * CELL, y1: 0, x2: x * CELL, y2: H }));
    for (let y = 1; y < h; y++) grid.append(svg("line", { class: "floor__grid", x1: 0, y1: y * CELL, x2: W, y2: y * CELL }));
    this.root.append(grid);

    this.#buildConveyors();
    this.#buildEquipment();
    LineView.defineShapes(this.root);
    container.append(this.root);
  }

  #portXY(eqId, dir, portIdx) {
    const eq = this.sim.byId.get(eqId);
    const port = this.sim.typeOf(eq).ports[dir][portIdx];
    return { x: (eq.pos.x + port.x) * CELL, y: (eq.pos.y + port.y) * CELL };
  }

  #buildConveyors() {
    this.conveyorViews = this.sim.conveyors.map((cv) => {
      const a = this.#portXY(cv.from.eq, "out", cv.from.port);
      const b = this.#portXY(cv.to.eq, "in", cv.to.port);
      const g = svg("g", { class: "conveyor" });
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      const belt = svg("g", { transform: `translate(${a.x} ${a.y}) rotate(${angle})` });
      belt.append(svg("rect", { class: "conveyor__belt", x: 0, y: -BELT_H / 2, width: len, height: BELT_H, rx: 3 }));
      belt.append(svg("line", { class: "conveyor__edge", x1: 0, y1: -BELT_H / 2, x2: len, y2: -BELT_H / 2 }));
      belt.append(svg("line", { class: "conveyor__edge", x1: 0, y1: BELT_H / 2, x2: len, y2: BELT_H / 2 }));
      const items = svg("g");
      belt.append(items);
      g.append(belt);
      this.root.append(g);
      return { cv, items, pxPerCell: len / cv.lengthCells, pool: [] };
    });
  }

  #buildEquipment() {
    this.eqViews = this.sim.equipment.map((eq) => {
      const type = this.sim.typeOf(eq);
      const x = eq.pos.x * CELL;
      const y = eq.pos.y * CELL;
      const w = type.footprint.w * CELL;
      const h = type.footprint.h * CELL;
      const g = svg("g", { class: "eq" });
      g.append(svg("rect", { class: "eq__body", x, y, width: w, height: h, rx: 10 }));
      g.append(svg("text", { class: "eq__name", x: x + 10, y: y + 22 }, type.name));
      const buf = svg("text", { class: "eq__buf", x: x + 10, y: y + 42 });
      g.append(buf);
      const barW = w - 20;
      g.append(svg("rect", { class: "eq__progress-bg", x: x + 10, y: y + h - 18, width: barW, height: 8, rx: 4 }));
      const bar = svg("rect", { class: "eq__progress", x: x + 10, y: y + h - 18, width: 0, height: 8, rx: 4 });
      g.append(bar);

      // 状態のバッジ（アイコン＋文字）
      const badge = svg("g", { class: "state-badge" });
      badge.append(svg("rect", { class: "state-badge__bg", x: x + w / 2 - 44, y: y + h + 8, width: 88, height: 22, rx: 11 }));
      const badgeText = svg("text", { class: "state-badge__text", x: x + w / 2, y: y + h + 23, "text-anchor": "middle" });
      badge.append(badgeText);
      g.append(badge);

      this.root.append(g);
      const tower = new SignalTower(this.root, x + w - 18, y);
      return { eq, type, buf, bar, barW, badgeText, tower, lastState: null };
    });
  }

  /** シミュレーションの今の状態を描き直す */
  render() {
    for (const v of this.eqViews) {
      const { eq, type } = v;
      v.tower.set(eq.state);
      if (v.lastState !== eq.state) {
        const s = STATE_VIEW[eq.state] ?? STATE_VIEW.idle;
        v.badgeText.textContent = `${s.icon} ${s.label}`;
        v.lastState = eq.state;
      }
      const parts = [];
      if (type.bufferSize.in > 0) parts.push(`入 ${sumOf(eq.inBuffer)}/${type.bufferSize.in}`);
      if (type.bufferSize.out > 0) parts.push(`出 ${sumOf(eq.outBuffer)}/${type.bufferSize.out}`);
      v.buf.textContent = parts.join("  ");
      const cycle = this.sim.cycleSecOf(eq);
      const ratio = eq.holding ? 1 : eq.working ? Math.min(eq.progressSec / cycle, 1) : 0;
      v.bar.setAttribute("width", (v.barW * ratio).toFixed(1));
    }

    for (const cvv of this.conveyorViews) {
      const { cv, items, pool, pxPerCell } = cvv;
      while (pool.length < cv.items.length) {
        const el = svg("use");
        items.append(el);
        pool.push({ el, kind: null });
      }
      pool.forEach((p, i) => {
        const it = cv.items[i];
        if (!it) {
          p.el.setAttribute("visibility", "hidden");
          return;
        }
        if (p.kind !== it.item) {
          p.el.setAttribute("href", `#shape-${it.item}`);
          p.el.setAttribute("class", `item item--${it.item}`);
          p.kind = it.item;
        }
        p.el.setAttribute("visibility", "visible");
        p.el.setAttribute("x", (it.pos * pxPerCell).toFixed(1));
        p.el.setAttribute("y", 0);
      });
    }
  }

  /** 品目の形（色だけでなく形でも見分ける）。defs に 1 回だけ置く */
  static defineShapes(root) {
    const defs = svg("defs");
    defs.append(svg("rect", { id: "shape-plate", x: -6, y: -6, width: 12, height: 12, rx: 2 })); // 板材：四角
    defs.append(svg("circle", { id: "shape-part", cx: 0, cy: 0, r: 6.5 })); // 加工部品：丸
    defs.append(svg("polygon", { id: "shape-unit", points: "0,-8 8,0 0,8 -8,0" })); // 製品：ひし形
    root.prepend(defs);
  }
}
