// ライン稼働シミュレーション（Lv0：理想状態）
//
// - DOM や window には触らない。Node だけで動く
// - 時間は固定刻み dtSec で進める。時刻は「刻み数 × dtSec」で出すので誤差が積み上がらない
// - 設備の状態はバッファから決まる：入口が足りなければ starved、出口が満杯なら blocked
// - 状態が変わるたびに StateLog に記録する
import { createRng } from "./rng.js";
import { StateLog } from "./log.js";
import { STATES } from "./states.js";

const EPS = 1e-9;

const sum = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);

function addTo(buffer, items) {
  for (const [k, n] of Object.entries(items)) buffer[k] = (buffer[k] ?? 0) + n;
}

function hasAll(buffer, items) {
  return Object.entries(items).every(([k, n]) => (buffer[k] ?? 0) >= n);
}

function takeFrom(buffer, items) {
  for (const [k, n] of Object.entries(items)) {
    buffer[k] -= n;
    if (buffer[k] === 0) delete buffer[k];
  }
}

export class Simulation {
  /**
   * @param {object} defs
   * @param {object} defs.items 品目の定義
   * @param {object} defs.processes 工程の定義
   * @param {object} defs.equipmentTypes 設備の種類の定義
   * @param {object} defs.stage お題（設備の配置と接続）
   */
  constructor({ items, processes, equipmentTypes, stage }) {
    this.defs = { items, processes, equipmentTypes };
    this.stage = stage;
    this.dtSec = stage.dtSec ?? 0.1;
    this.rng = createRng(stage.seed ?? 1); // Lv1 以降で使う
    this.log = new StateLog();

    this.tick = 0;
    this.money = stage.startMoney ?? 0;
    this.counters = { delivered: 0, revenue: 0, materialCost: 0 };

    // 設置された設備（実行中に変わるのはここだけ）
    this.equipment = stage.equipment.map((e) => {
      const type = equipmentTypes[e.typeId];
      if (!type) throw new Error(`設備の種類がありません: ${e.typeId}`);
      if (!processes[e.processId]) throw new Error(`工程がありません: ${e.processId}`);
      if (!type.processes.includes(e.processId)) {
        throw new Error(`${e.typeId} は工程 ${e.processId} を行えません`);
      }
      return {
        id: e.id,
        typeId: e.typeId,
        processId: e.processId,
        pos: { ...e.pos },
        rotation: e.rotation ?? 0,
        state: STATES.IDLE,
        progressSec: 0,
        inBuffer: {},
        outBuffer: {},
        working: false, // サイクル中
        holding: false, // 加工は終わったが出口に置けない
        wip: {}, // サイクル中に抱えている品目
      };
    });
    this.byId = new Map(this.equipment.map((e) => [e.id, e]));

    // 接続（コンベア）
    this.conveyors = stage.connections.map((c, i) => {
      for (const end of [c.from, c.to]) {
        if (!this.byId.has(end.eq)) throw new Error(`接続先の設備がありません: ${end.eq}`);
      }
      return {
        id: c.id ?? `cv-${String(i + 1).padStart(2, "0")}`,
        from: { ...c.from },
        to: { ...c.to },
        lengthCells: c.lengthCells,
        speedCellsPerSec: c.speedCellsPerSec,
        capacity: c.capacity,
        items: [], // [{ item, pos }]。先頭が出口に近い
      };
    });

    for (const e of this.equipment) this.log.record(0, e.id, null, e.state);
  }

  get timeSec() {
    return this.tick * this.dtSec;
  }

  typeOf(eq) {
    return this.defs.equipmentTypes[eq.typeId];
  }

  processOf(eq) {
    return this.defs.processes[eq.processId];
  }

  cycleSecOf(eq) {
    // realism.cycleCv（ばらつき）は Lv1 で使う。Lv0 は常に 0
    return this.processOf(eq).baseTimeSec / this.typeOf(eq).speed;
  }

  /** 1 刻み進める */
  step() {
    this.tick += 1;
    const t = this.timeSec;
    for (const cv of this.conveyors) this.#updateConveyor(cv);
    for (const eq of this.equipment) this.#updateEquipment(eq, t);
  }

  /** 指定した秒数だけ進める */
  runFor(sec) {
    const n = Math.round(sec / this.dtSec);
    for (let i = 0; i < n; i++) this.step();
  }

  #updateConveyor(cv) {
    const dt = this.dtSec;
    const spacing = cv.lengthCells / cv.capacity;

    // 前の品目に詰めて進む
    for (let i = 0; i < cv.items.length; i++) {
      const limit = i === 0 ? cv.lengthCells : cv.items[i - 1].pos - spacing;
      cv.items[i].pos = Math.min(cv.items[i].pos + cv.speedCellsPerSec * dt, limit);
    }

    // 出口に着いた品目を、受け側の入口バッファへ
    const head = cv.items[0];
    if (head && head.pos >= cv.lengthCells - EPS) {
      const to = this.byId.get(cv.to.eq);
      if (sum(to.inBuffer) < this.typeOf(to).bufferSize.in) {
        addTo(to.inBuffer, { [head.item]: 1 });
        cv.items.shift();
      }
    }

    // 送り側の出口バッファから 1 個載せる
    const last = cv.items[cv.items.length - 1];
    const roomAtStart = !last || last.pos >= spacing - EPS;
    if (cv.items.length < cv.capacity && roomAtStart) {
      const from = this.byId.get(cv.from.eq);
      const item = Object.keys(from.outBuffer).sort()[0];
      if (item) {
        takeFrom(from.outBuffer, { [item]: 1 });
        cv.items.push({ item, pos: 0 });
      }
    }
  }

  #updateEquipment(eq, t) {
    const proc = this.processOf(eq);
    const type = this.typeOf(eq);

    // 1. サイクルを進める
    if (eq.working) {
      eq.progressSec += this.dtSec;
      if (eq.progressSec >= this.cycleSecOf(eq) - EPS) {
        eq.working = false;
        eq.holding = true;
      }
    }

    // 2. できあがった品目を出口へ（出口が満杯なら持ったまま＝詰まり）
    if (eq.holding) {
      const outputs = proc.outputs;
      if (sum(eq.outBuffer) + sum(outputs) <= type.bufferSize.out) {
        addTo(eq.outBuffer, outputs);
        if (type.category === "sink") this.#deliver(eq.wip);
        eq.wip = {};
        eq.holding = false;
        eq.progressSec = 0;
      }
    }

    // 3. 次のサイクルを始める（入口が足りなければ待ち）
    if (!eq.working && !eq.holding) {
      if (this.#tryStart(eq, proc, type)) {
        eq.working = true;
        eq.progressSec = 0;
      }
    }

    const next = eq.working ? STATES.RUNNING : eq.holding ? STATES.BLOCKED : STATES.STARVED;
    if (next !== eq.state) {
      this.log.record(t, eq.id, eq.state, next);
      eq.state = next;
    }
  }

  #tryStart(eq, proc, type) {
    if (!hasAll(eq.inBuffer, proc.inputs)) return false;
    if (type.category === "source") {
      // 資材は買って払い出す。お金が足りなければ待ち
      const cost = Object.entries(proc.outputs).reduce(
        (a, [k, n]) => a + (this.defs.items[k].buyPrice ?? 0) * n,
        0,
      );
      if (this.money < cost) return false;
      this.money -= cost;
      this.counters.materialCost += cost;
    }
    takeFrom(eq.inBuffer, proc.inputs);
    eq.wip = { ...proc.inputs };
    return true;
  }

  #deliver(items) {
    for (const [k, n] of Object.entries(items)) {
      const price = (this.defs.items[k].sellPrice ?? 0) * n;
      this.money += price;
      this.counters.revenue += price;
      this.counters.delivered += n;
    }
  }
}
