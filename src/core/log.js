// 状態変化のログ
// 1 件 = { t: 時刻[秒], eq: 設備ID, from: 変化前, to: 変化後 }

export class StateLog {
  constructor() {
    this.entries = [];
  }

  record(t, eq, from, to) {
    this.entries.push({ t, eq, from, to });
  }

  /** 指定した設備のログだけを返す */
  forEquipment(eq) {
    return this.entries.filter((e) => e.eq === eq);
  }
}
