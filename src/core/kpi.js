// 状態変化のログから KPI を計算する
import { ALL_STATES, STATES } from "./states.js";

/**
 * 設備ごとに、各状態にいた時間[秒]を集計する。
 * 撤去された設備（to が null）は、撤去の時刻で集計を止める。
 * @param {{t:number, eq:string, from:string|null, to:string|null}[]} entries 時刻順のログ
 * @param {number} nowSec 集計の終わりの時刻
 * @returns {Record<string, Record<string, number>>}
 */
export function stateDurations(entries, nowSec) {
  const result = {};
  const current = {}; // eq -> { state, since }
  for (const e of entries) {
    if (!result[e.eq]) result[e.eq] = Object.fromEntries(ALL_STATES.map((s) => [s, 0]));
    const cur = current[e.eq];
    if (cur) result[e.eq][cur.state] += e.t - cur.since;
    if (e.to === null) delete current[e.eq];
    else current[e.eq] = { state: e.to, since: e.t };
  }
  for (const [eq, cur] of Object.entries(current)) {
    result[eq][cur.state] += nowSec - cur.since;
  }
  return result;
}

/**
 * 稼働率 = running の時間 / 設置されていた時間（0〜1）
 * @returns {Record<string, number>}
 */
export function utilization(entries, nowSec) {
  const d = stateDurations(entries, nowSec);
  const out = {};
  for (const [eq, byState] of Object.entries(d)) {
    const total = Object.values(byState).reduce((a, b) => a + b, 0);
    out[eq] = total > 0 ? byState[STATES.RUNNING] / total : 0;
  }
  return out;
}

/** スループット[個/時] */
export function throughputPerHour(count, nowSec) {
  return nowSec > 0 ? (count / nowSec) * 3600 : 0;
}

/**
 * 直近 windowSec 秒のスループット[個/時]（history から）
 * @param {{t:number, delivered:number}[]} history
 */
export function recentThroughputPerHour(history, nowSec, delivered, windowSec = 120) {
  const from = nowSec - windowSec;
  let base = history[0];
  for (const h of history) {
    if (h.t <= from) base = h;
    else break;
  }
  if (!base || nowSec - base.t <= 0) return 0;
  return ((delivered - base.delivered) / (nowSec - base.t)) * 3600;
}

/**
 * 一番長く稼働していた設備（ラインの速さを決めていた設備の候補）
 * 資材置き場・納品口・バッファ棚は除く
 */
export function busiestEquipment(sim) {
  const u = utilization(sim.log.entries, sim.timeSec);
  let best = null;
  for (const eq of sim.equipment) {
    const cat = sim.typeOf(eq).category;
    if (cat === "source" || cat === "sink" || cat === "buffer") continue;
    if (!best || (u[eq.id] ?? 0) > (u[best.id] ?? 0)) best = eq;
  }
  return best ? { eq: best, utilization: u[best.id] ?? 0 } : null;
}
