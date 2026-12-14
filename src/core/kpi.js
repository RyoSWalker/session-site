// 状態変化のログから KPI を計算する
import { ALL_STATES, STATES } from "./states.js";

/**
 * 設備ごとに、各状態にいた時間[秒]を集計する。
 * @param {{t:number, eq:string, from:string|null, to:string}[]} entries 時刻順のログ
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
    current[e.eq] = { state: e.to, since: e.t };
  }
  for (const [eq, cur] of Object.entries(current)) {
    result[eq][cur.state] += nowSec - cur.since;
  }
  return result;
}

/**
 * 稼働率 = running の時間 / 経過時間（0〜1）
 * @returns {Record<string, number>}
 */
export function utilization(entries, nowSec) {
  const d = stateDurations(entries, nowSec);
  const out = {};
  for (const [eq, byState] of Object.entries(d)) {
    out[eq] = nowSec > 0 ? byState[STATES.RUNNING] / nowSec : 0;
  }
  return out;
}

/** スループット[個/時] */
export function throughputPerHour(count, nowSec) {
  return nowSec > 0 ? (count / nowSec) * 3600 : 0;
}
