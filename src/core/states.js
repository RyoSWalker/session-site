// 設備の状態（6 つ）
export const STATES = Object.freeze({
  RUNNING: "running", // 稼働中
  STARVED: "starved", // 待ち：入口の在庫がない
  BLOCKED: "blocked", // 詰まり：出口が満杯
  DOWN: "down", // 停止：異常・故障
  SETUP: "setup", // 段取り中
  IDLE: "idle", // 停止：何もしていない
});

export const ALL_STATES = Object.freeze(Object.values(STATES));
