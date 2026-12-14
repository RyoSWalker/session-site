// ラインの描画（2D 見下ろし、SVG）
// シミュレーションの状態を読むだけで、書き換えない。操作の判定（どこを指したか）も担う
import { svg } from "./svg.js";
import { SignalTower, STATE_VIEW } from "./signalTower.js";
import { equipmentLabel } from "./format.js";
import { centerOf, pointAt, portPoint } from "../core/geometry.js";
import { utilization } from "../core/kpi.js";

export const CELL = 40; // 1 マスの大きさ[px]
const BELT_W = 14;

const sumOf = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);
const px = (cells) => cells * CELL;

export class LineView {
  /**
   * @param {HTMLElement} container
   * @param {import("../core/sim.js").Simulation} sim
   */
  constructor(container, sim) {
    this.sim = sim;
    this.container = container;
    this.root = svg("svg", { class: "floor", role: "img", "aria-label": "ラインの様子" });
    this.#defineShapes();
    this.layers = {};
    for (const name of ["bg", "conveyors", "equipment", "items", "player", "overlay", "fx"]) {
      this.layers[name] = svg("g", { class: `layer-${name}` });
      this.root.append(this.layers[name]);
    }
    container.append(this.root);
    // 小さく描かれたとき（スマホ）は、細かい文字をやめて大きな短い名前に切り替える
    this.shownWidth = 0;
    this.scaleKey = "";
    if (globalThis.ResizeObserver) {
      new ResizeObserver(([entry]) => {
        this.shownWidth = entry.contentRect.width;
        this.#updateScale();
      }).observe(this.root);
    }
    this.builtVersion = -1;
    this.builtWidth = -1;
    this.overlay = null; // 建設中の下見など（外から設定する）
    this.selectedId = null;
    this.util = {};
    this.utilAt = -1;
    this.#rebuild();
  }

  // ---------- 構築 ----------

  #defineShapes() {
    const defs = svg("defs");
    // 銅線：巻いた輪（真ん中が抜けている）
    defs.append(svg("path", { id: "shape-plate", "fill-rule": "evenodd",
      d: "M-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0Z M-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0Z" }));
    // コイル：巻き線のしまが入った四角
    const coil = svg("g", { id: "shape-part" });
    coil.append(svg("rect", { x: -7, y: -6, width: 14, height: 12, rx: 3 }));
    for (const x of [-2.5, 2.5]) coil.append(svg("line", { x1: x, y1: -6, x2: x, y2: 6 }));
    defs.append(coil);
    // モーター：丸い胴に、右へ軸が出ている
    const motor = svg("g", { id: "shape-unit" });
    motor.append(svg("rect", { x: 5, y: -2, width: 6, height: 4, rx: 1 }));
    motor.append(svg("circle", { cx: -1, cy: 0, r: 7.5 }));
    defs.append(motor);
    const hatch = svg("pattern", { id: "hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    hatch.append(svg("rect", { width: 3, height: 6, class: "hatch" }));
    defs.append(hatch);
    this.root.append(defs);
  }

  #rebuild() {
    const sim = this.sim;
    const { w, h } = sim.floor;
    const W = px(w);
    const H = px(h);
    this.root.setAttribute("viewBox", `-12 -12 ${W + 24} ${H + 24}`);
    this.root.style.aspectRatio = `${W + 24} / ${H + 24}`;
    for (const layer of Object.values(this.layers)) layer.replaceChildren();

    // 床とマス目
    const bg = this.layers.bg;
    bg.append(svg("rect", { class: "floor__bg", x: 0, y: 0, width: W, height: H, rx: 8 }));
    for (let x = 1; x < w; x++) bg.append(svg("line", { class: "floor__grid", x1: px(x), y1: 0, x2: px(x), y2: H }));
    for (let y = 1; y < h; y++) bg.append(svg("line", { class: "floor__grid", x1: 0, y1: px(y), x2: W, y2: px(y) }));

    this.conveyorViews = sim.conveyors.map((cv) => this.#buildConveyor(cv));
    this.eqViews = sim.equipment.map((eq) => this.#buildEquipment(eq));
    this.#buildPlayer();

    this.builtVersion = sim.version;
    this.builtWidth = w;
    this.viewW = W + 24;
    this.#updateScale();
  }

  /** 画面上の 1 マスの大きさで、文字の出し方を 3 段階に切り替える */
  #updateScale() {
    if (!this.shownWidth || !this.viewW) return;
    const scale = this.shownWidth / this.viewW;
    const key = scale < 0.6 ? "tiny" : scale < 0.85 ? "small" : "";
    if (key === this.scaleKey) return;
    this.scaleKey = key;
    this.root.classList.toggle("floor--tiny", key === "tiny");
    this.root.classList.toggle("floor--small", key === "small");
  }

  /** 小さく描くときの短い名前（巻線・組立・棚など） */
  #shortName(eq, type) {
    if (type.category === "source") return "資材";
    if (type.category === "sink") return "納品";
    if (type.category === "buffer") return "棚";
    const proc = this.sim.defs.processes[eq.processId]?.name ?? type.name;
    return type.category === "manual" ? `手${proc}` : proc;
  }

  #buildConveyor(cv) {
    const d = cv.path.map((p, i) => `${i ? "L" : "M"}${px(p.x)} ${px(p.y)}`).join(" ");
    const g = svg("g", { class: "conveyor", "data-cv": cv.id });
    g.append(svg("path", { class: "conveyor__belt", d, "stroke-width": BELT_W }));
    g.append(svg("path", { class: "conveyor__center", d }));
    const end = cv.path.at(-1);
    const prev = cv.path.at(-2);
    const ang = Math.atan2(end.y - prev.y, end.x - prev.x) * (180 / Math.PI);
    g.append(svg("path", { class: "conveyor__arrow", d: "M-5 -5 L3 0 L-5 5", transform: `translate(${px(end.x) - 6} ${px(end.y)}) rotate(${ang})` }));
    this.layers.conveyors.append(g);
    const items = svg("g");
    this.layers.items.append(items);
    return { cv, g, items, pool: [] };
  }

  #buildEquipment(eq) {
    const sim = this.sim;
    const type = sim.typeOf(eq);
    const x = px(eq.pos.x);
    const y = px(eq.pos.y);
    const w = px(type.footprint.w);
    const h = px(type.footprint.h);
    const g = svg("g", { class: `eq eq--${type.category}`, "data-eq": eq.id });
    const body = svg("rect", { class: "eq__body", x: x + 2, y: y + 2, width: w - 4, height: h - 4, rx: 9 });
    g.append(body);
    const view = { eq, type, g, body, lastState: null };
    // 小さく描くとき用（ふだんは CSS で隠す）。名前は上に、状態のアイコンか数を下に大きく出す
    const shortName = this.#shortName(eq, type);
    g.append(svg("text", { class: `eq__short ${shortName.length > 2 ? "eq__short--long" : ""}`, x: x + w / 2, y: y + 34, "text-anchor": "middle" }, shortName));

    if (type.category === "buffer") {
      g.append(svg("text", { class: "eq__name eq__name--small", x: x + w / 2, y: y + 18, "text-anchor": "middle" }, "棚"));
      view.stock = svg("text", { class: "eq__stock", x: x + w / 2, y: y + 50, "text-anchor": "middle" });
      g.append(view.stock);
      this.layers.equipment.append(g);
      return view;
    }

    if (type.category === "source" || type.category === "sink") {
      // 資材置き場と納品口は時間をかけないので、ランプの代わりに数を見せる
      g.append(svg("text", { class: "eq__name", x: x + 8, y: y + 17 }, type.name));
      view.count = svg("text", { class: "eq__stock", x: x + w / 2, y: y + h / 2 + 12, "text-anchor": "middle" });
      g.append(view.count);
      g.append(svg("text", { class: "eq__sub", x: x + w / 2, y: y + h - 10, "text-anchor": "middle" }, type.category === "source" ? "在庫（巻）" : "納品（個）"));
      this.layers.equipment.append(g);
      return view;
    }

    const label = equipmentLabel(sim.defs, eq.typeId, eq.processId);
    const short = type.footprint.w <= 2 && label.length > 5;
    g.append(svg("text", { class: "eq__name", x: x + 8, y: y + 17 }, short ? type.name : label));
    if (short && type.processes.length > 1) {
      g.append(svg("text", { class: "eq__sub", x: x + 8, y: y + 30 }, sim.defs.processes[eq.processId].name));
    }
    view.icon = svg("text", { class: "eq__icon", x: x + w / 2, y: y + h - 20, "text-anchor": "middle" });
    g.append(view.icon);
    view.stateText = svg("text", { class: "eq__state", x: x + 8, y: y + (short ? 44 : 34) });
    view.buf = svg("text", { class: "eq__buf", x: x + 8, y: y + (short ? 57 : 48) });
    view.util = svg("text", { class: "eq__util", x: x + 8, y: y + (short ? 57 : 61) });
    g.append(view.stateText, view.buf, view.util);
    view.barW = w - 16 - 16;
    g.append(svg("rect", { class: "eq__progress-bg", x: x + 8, y: y + h - 14, width: view.barW, height: 6, rx: 3 }));
    view.bar = svg("rect", { class: "eq__progress", x: x + 8, y: y + h - 14, width: 0, height: 6, rx: 3 });
    g.append(view.bar);
    this.layers.equipment.append(g);
    view.tower = new SignalTower(g, x + w - 10, y + 8, 4.5);
    return view;
  }

  #buildPlayer() {
    this.playerView = null;
    if (!this.sim.player) return;
    const g = svg("g", { class: "player" });
    const route = svg("line", { class: "player__route" });
    const body = svg("g");
    body.append(svg("circle", { class: "player__body", r: 11 }));
    body.append(svg("circle", { class: "player__head", cy: -3, r: 4 }));
    const carry = svg("g", { class: "player__carry" });
    body.append(carry);
    g.append(route, body);
    this.layers.player.append(g);
    this.playerView = { route, body, carry, pool: [] };
  }

  // ---------- 描画 ----------

  render() {
    const sim = this.sim;
    if (sim.version !== this.builtVersion || sim.floor.w !== this.builtWidth) this.#rebuild();

    // 稼働率は 1 秒（ゲーム内）ごとに計算し直す
    const showUtil = sim.stage.kpis?.includes("utilization");
    if (showUtil && Math.floor(sim.timeSec) !== this.utilAt) {
      this.util = utilization(sim.log.entries, sim.timeSec);
      this.utilAt = Math.floor(sim.timeSec);
    }

    for (const v of this.eqViews) this.#renderEquipment(v, showUtil);
    this.#renderPops();
    for (const cvv of this.conveyorViews) this.#renderConveyor(cvv);
    this.#renderPlayer();
    this.#renderOverlay();
  }

  #renderEquipment(v, showUtil) {
    const { eq, type } = v;
    v.g.classList.toggle("is-selected", eq.id === this.selectedId);
    v.g.classList.toggle("is-down", eq.state === "down");
    if (type.category === "buffer") {
      v.stock.textContent = String(sumOf(eq.outBuffer) + sumOf(eq.inBuffer));
      return;
    }
    if (v.count) {
      v.count.textContent = String(type.category === "source" ? sumOf(eq.outBuffer) : this.sim.counters.delivered);
      return;
    }
    v.tower.set(eq.state);
    if (v.lastState !== eq.state) {
      const s = STATE_VIEW[eq.state] ?? STATE_VIEW.idle;
      v.stateText.textContent = `${s.icon} ${type.needsOperator === "always" && eq.state === "idle" ? "人待ち" : s.label}`;
      v.stateText.setAttribute("class", `eq__state eq__state--${eq.state}`);
      v.icon.textContent = s.icon;
      v.g.setAttribute("data-state", eq.state);
      v.lastState = eq.state;
    }
    const parts = [];
    if (type.bufferSize.in > 0) parts.push(`入${sumOf(eq.inBuffer)}`);
    if (type.bufferSize.out > 0) parts.push(`出${sumOf(eq.outBuffer)}`);
    v.buf.textContent = parts.join(" ");
    v.util.textContent = showUtil && type.footprint.w > 2 ? `稼働 ${Math.round((this.util[eq.id] ?? 0) * 100)}%` : "";

    let ratio;
    if (eq.down) {
      const mttr = type.realism.mttrSec || 1;
      ratio = 1 - eq.repairLeftSec / mttr;
    } else {
      ratio = eq.holding ? 1 : eq.working ? Math.min(eq.progressSec / (eq.cycleSec || 1), 1) : 0;
    }
    v.bar.setAttribute("width", (v.barW * Math.max(0, ratio)).toFixed(1));
    v.bar.classList.toggle("is-repair", eq.down);
  }

  /** 納品したら、納品口から「+800」を浮かび上がらせる */
  #renderPops() {
    const delivered = this.sim.counters.delivered;
    if (this.lastDelivered === undefined) {
      this.lastDelivered = delivered;
      this.lastRevenue = this.sim.counters.revenue;
    }
    const n = delivered - this.lastDelivered;
    this.lastDelivered = delivered;
    if (n <= 0) return;
    const dock = this.eqViews.find((v) => v.type.category === "sink");
    if (!dock) return;
    // 売上の増えた分（納品する品物はお題で違う：コイル・モーターなど）
    const revenue = this.sim.counters.revenue;
    const price = revenue - (this.lastRevenue ?? 0);
    this.lastRevenue = revenue;
    const x = px(dock.eq.pos.x + dock.type.footprint.w / 2);
    const y = px(dock.eq.pos.y);
    // お題（予算だけ）では売上がないので、個数を出す
    const label = this.sim.economy === "budget" ? `+${n}` : `+${price.toLocaleString("ja-JP")} pt`;
    const t = svg("text", { class: "pop", x, y: y - 4, "text-anchor": "middle" }, label);
    this.layers.fx.append(t);
    dock.g.classList.remove("is-bounce");
    void dock.g.getBBox();
    dock.g.classList.add("is-bounce");
    setTimeout(() => t.remove(), 1100);
  }

  #renderConveyor(cvv) {
    const { cv, items, pool } = cvv;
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
      const pt = pointAt(cv.path, it.pos);
      p.el.setAttribute("visibility", "visible");
      p.el.setAttribute("x", px(pt.x).toFixed(1));
      p.el.setAttribute("y", px(pt.y).toFixed(1));
    });
  }

  #renderPlayer() {
    const pv = this.playerView;
    if (!pv) return;
    const p = this.sim.player;
    const x = px(p.pos.x);
    const y = px(p.pos.y);
    pv.body.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    if (p.target) {
      pv.route.setAttribute("x1", x);
      pv.route.setAttribute("y1", y);
      pv.route.setAttribute("x2", px(p.target.x));
      pv.route.setAttribute("y2", px(p.target.y));
      pv.route.setAttribute("visibility", "visible");
    } else {
      pv.route.setAttribute("visibility", "hidden");
    }
    // 持ち物を頭の上に並べる
    const list = [];
    for (const k of Object.keys(p.carry).sort()) for (let i = 0; i < p.carry[k]; i++) list.push(k);
    while (pv.pool.length < p.capacity) {
      const el = svg("use");
      pv.carry.append(el);
      pv.pool.push({ el, kind: null });
    }
    pv.pool.forEach((slot, i) => {
      const k = list[i];
      if (!k) {
        slot.el.setAttribute("visibility", "hidden");
        return;
      }
      if (slot.kind !== k) {
        slot.el.setAttribute("href", `#shape-${k}`);
        slot.el.setAttribute("class", `item item--${k}`);
        slot.kind = k;
      }
      slot.el.setAttribute("visibility", "visible");
      slot.el.setAttribute("x", (i - (list.length - 1) / 2) * 13);
      slot.el.setAttribute("y", 22);
    });
  }

  #renderOverlay() {
    const o = this.overlay;
    const key = JSON.stringify(o);
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    const layer = this.layers.overlay;
    layer.replaceChildren();
    if (!o) return;
    if (o.rect) {
      layer.append(svg("rect", {
        class: `ghost ${o.rect.valid ? "ghost--ok" : "ghost--ng"}`,
        x: px(o.rect.x) + 2, y: px(o.rect.y) + 2, width: px(o.rect.w) - 4, height: px(o.rect.h) - 4, rx: 9,
      }));
    }
    for (const id of o.highlight ?? []) {
      const eq = this.sim.byId.get(id);
      if (!eq) continue;
      const t = this.sim.typeOf(eq);
      layer.append(svg("rect", {
        class: `highlight ${o.danger ? "highlight--danger" : ""}`,
        x: px(eq.pos.x), y: px(eq.pos.y), width: px(t.footprint.w), height: px(t.footprint.h), rx: 10,
      }));
    }
    if (o.path) {
      const d = o.path.map((p, i) => `${i ? "L" : "M"}${px(p.x)} ${px(p.y)}`).join(" ");
      layer.append(svg("path", { class: `ghost-belt ${o.pathValid ? "" : "ghost-belt--ng"}`, d }));
    }
    if (o.conveyorId) {
      const cv = this.sim.conveyors.find((c) => c.id === o.conveyorId);
      if (cv) {
        const d = cv.path.map((p, i) => `${i ? "L" : "M"}${px(p.x)} ${px(p.y)}`).join(" ");
        layer.append(svg("path", { class: "ghost-belt ghost-belt--ng", d }));
      }
    }
  }

  // ---------- 指した場所の判定 ----------

  /** 画面上の位置 → マス座標（小数） */
  toCells(clientX, clientY) {
    const pt = this.root.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const p = pt.matrixTransform(this.root.getScreenCTM().inverse());
    return { x: p.x / CELL, y: p.y / CELL };
  }

  equipmentAt(cx, cy) {
    for (const eq of this.sim.equipment) {
      const t = this.sim.typeOf(eq);
      if (cx >= eq.pos.x && cx < eq.pos.x + t.footprint.w && cy >= eq.pos.y && cy < eq.pos.y + t.footprint.h) return eq;
    }
    return null;
  }

  conveyorAt(cx, cy, tol = 0.35) {
    let best = null;
    let bestD = tol;
    for (const cv of this.sim.conveyors) {
      for (let i = 1; i < cv.path.length; i++) {
        const d = distToSegment(cx, cy, cv.path[i - 1], cv.path[i]);
        if (d < bestD) {
          bestD = d;
          best = cv;
        }
      }
    }
    return best;
  }

  /** 設備の出口から、指した設備の入口までの線（コンベアの下見） */
  previewPath(fromId, toEq) {
    const from = this.sim.byId.get(fromId);
    if (!from) return null;
    const a = portPoint(from, this.sim.typeOf(from), "out");
    if (!toEq) return null;
    const b = portPoint(toEq, this.sim.typeOf(toEq), "in") ?? centerOf(toEq, this.sim.typeOf(toEq));
    return [a, ...(a.y === b.y ? [] : [{ x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y }]), b];
  }
}

function distToSegment(x, y, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
  return Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
}
