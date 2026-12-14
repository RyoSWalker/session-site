// シグナルタワー：上から赤（異常）・黄（注意）・緑（稼働）。消灯はグレー
// 状態は色だけでなく、点滅とアイコン・文字でも区別する
import { svg } from "./svg.js";

export const STATE_VIEW = {
  running: { lamps: { green: "on" }, icon: "▶", label: "稼働" },
  starved: { lamps: { yellow: "blink" }, icon: "⋯", label: "材料待ち" },
  blocked: { lamps: { yellow: "on" }, icon: "■", label: "詰まり" },
  down: { lamps: { red: "on" }, icon: "✕", label: "異常" },
  setup: { lamps: { yellow: "on", green: "on" }, icon: "⚙", label: "段取り" },
  idle: { lamps: {}, icon: "－", label: "停止" },
};

const ORDER = ["red", "yellow", "green"];
const R = 9; // ランプの半径
const GAP = 2;

export class SignalTower {
  /**
   * @param {SVGElement} parent
   * @param {number} x タワーの中心 x
   * @param {number} baseY タワーの根元 y（設備の上端）
   */
  constructor(parent, x, baseY) {
    const g = svg("g", { class: "tower" });
    const stackH = ORDER.length * (R * 2 + GAP);
    const poleH = 14;
    const top = baseY - poleH - stackH;
    g.append(svg("rect", { class: "tower__pole", x: x - 2.5, y: baseY - poleH, width: 5, height: poleH }));
    this.lamps = {};
    ORDER.forEach((color, i) => {
      const cy = top + R + i * (R * 2 + GAP);
      const lamp = svg("circle", { class: `tower__lamp lamp--${color}`, cx: x, cy, r: R });
      g.append(lamp);
      this.lamps[color] = lamp;
    });
    parent.append(g);
    this.state = null;
  }

  set(state) {
    if (state === this.state) return; // 点滅アニメーションを途中で切らない
    this.state = state;
    const view = STATE_VIEW[state] ?? STATE_VIEW.idle;
    for (const color of ORDER) {
      const mode = view.lamps[color];
      this.lamps[color].classList.toggle("is-on", Boolean(mode));
      this.lamps[color].classList.toggle("is-blink", mode === "blink");
    }
  }
}
