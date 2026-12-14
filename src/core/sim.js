// ライン稼働シミュレーション
//
// - DOM や window には触らない。Node だけで動く
// - 時間は固定刻み dtSec で進める。時刻は「刻み数 × dtSec」で出すので誤差が積み上がらない
// - 設備の状態はバッファから決まる：入口が足りなければ starved、出口が満杯なら blocked
// - リアル要素（ばらつき・故障）は設備の種類が値を持ち、お題の essences でオンにしたときだけ効く
// - 作業者・建設などの操作はすべて command() を通す。操作の記録から同じ結果を再現できる
// - 資材置き場（source）と納品口（sink）は時間をかけない：資材は買えるだけ即座に並び、届いた製品は即座に売れる
// - 状態が変わるたびに StateLog に記録する
import { createRng } from "./rng.js";
import { StateLog } from "./log.js";
import { STATES } from "./states.js";
import { conveyorPath, overlaps, pathLength, portPoint, standPoint } from "./geometry.js";

const EPS = 1e-9;
const HISTORY_EVERY_SEC = 5;
const REFUND_RATE = 1; // 撤去は全額返す（気軽に試せるように）

export const PLAYER_SPEED_CELLS_PER_SEC = 4;
export const PLAYER_CAPACITY = 4;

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

const fail = (reason) => ({ ok: false, reason });

export class Simulation {
  /**
   * @param {object} defs
   * @param {object} defs.items 品目の定義
   * @param {object} defs.processes 工程の定義
   * @param {object} defs.equipmentTypes 設備の種類の定義
   * @param {object} defs.stage お題（設備の配置と接続、ミッション＝納品の目標数）
   */
  constructor({ items, processes, equipmentTypes, stage }) {
    // お題ごとの設備の上書き（例：このお題だけ修理に時間がかかる）
    if (stage.typeOverrides) {
      equipmentTypes = structuredClone(equipmentTypes);
      for (const [id, o] of Object.entries(stage.typeOverrides)) {
        const t = equipmentTypes[id];
        if (!t) throw new Error(`上書きする設備の種類がありません: ${id}`);
        Object.assign(t, { ...o, realism: { ...t.realism, ...o.realism } });
      }
    }
    // お題ごとの工程時間の上書き（例：導入のステージだけテンポよく。設備の速さの比はそのまま）
    if (stage.processOverrides) {
      processes = structuredClone(processes);
      for (const [id, o] of Object.entries(stage.processOverrides)) {
        if (!processes[id]) throw new Error(`上書きする工程がありません: ${id}`);
        Object.assign(processes[id], o);
      }
    }
    // お題ごとの品目の上書き（例：このお題で作るのは防水モーター）
    if (stage.itemOverrides) {
      items = structuredClone(items);
      for (const [id, o] of Object.entries(stage.itemOverrides)) {
        if (!items[id]) throw new Error(`上書きする品目がありません: ${id}`);
        Object.assign(items[id], o);
      }
    }
    this.defs = { items, processes, equipmentTypes };
    this.stage = stage;
    this.dtSec = stage.dtSec ?? 0.1;
    this.essences = { variability: false, breakdowns: false, ...stage.essences };
    this.log = new StateLog();

    this.tick = 0;
    this.money = stage.startMoney ?? 0;
    this.counters = {
      delivered: 0,
      revenue: 0, // 通常の売上
      materialCost: 0,
      laborCost: 0, // 手作業の人件費
      equipmentCost: 0,
      expansionCost: 0,
      refund: 0, // 撤去の払い戻し
    };
    this.floor = { maxW: stage.floor.w, expandStep: 0, expandPrice: 0, ...stage.floor };
    this.version = 0; // 配置が変わるたびに増える（画面の作り直しに使う）
    this.commands = []; // 受け付けた操作の記録 [{ tick, type, ... }]
    this.history = []; // 資金などの推移 [{ t, money, delivered, wip }]
    this.finishedAtSec = null;
    // お題（生産量の測定）：配置を変えた時刻と、その配置での測定結果
    this.lastChangeSec = 0;
    this.measure = null; // { startDelivered, result: null | { ratePerHour, passed } }

    this.equipment = [];
    this.byId = new Map();
    this.conveyors = [];
    this.nextEqNo = 1;
    this.nextCvNo = 1;
    for (const e of stage.equipment) this.#addEquipment(e);
    for (const c of stage.connections ?? []) {
      const r = this.#addConveyor(c.from.eq, c.to.eq);
      if (!r.ok) throw new Error(`お題の接続が不正です: ${c.from.eq} → ${c.to.eq}（${r.reason}）`);
    }

    this.player = stage.player
      ? {
          pos: { x: stage.player.x, y: stage.player.y },
          target: null, // { x, y, eqId }
          atEq: null, // そばにいる設備
          carry: {},
          capacity: PLAYER_CAPACITY,
          speed: PLAYER_SPEED_CELLS_PER_SEC,
          dropped: new Set(), // この訪問で置いた品目（すぐ拾い直さないため）
        }
      : null;

    this.#sampleHistory();
  }

  // ---------- 参照 ----------

  get timeSec() {
    return this.tick * this.dtSec;
  }

  get finished() {
    return this.finishedAtSec !== null;
  }

  /** お金の扱い：normal（資材を買い製品を売る）／budget（お題：予算だけで、資材と売上は数えない） */
  get economy() {
    return this.stage.economy ?? "normal";
  }

  /** 生産量のお題か */
  get isThroughputMission() {
    return this.stage.mission?.kind === "throughput";
  }

  /**
   * 生産量の測定の様子。配置を変えるたびにやり直す
   * - warmup：ラインが落ち着くのを待っている（left 秒）
   * - measuring：測定中（elapsed / measureSec 秒、ここまでの生産量）
   * - failed：この配置では目標に届かなかった（ratePerHour）
   * - passed：目標を達成した
   */
  measurement() {
    const m = this.stage.mission;
    if (!m || m.kind !== "throughput") return null;
    const base = { targetPerHour: m.targetPerHour, measureSec: m.measureSec, warmupSec: m.warmupSec };
    const d = this.timeSec - this.lastChangeSec;
    if (this.measure?.result) {
      return { ...base, phase: this.measure.result.passed ? "passed" : "failed", ratePerHour: this.measure.result.ratePerHour };
    }
    if (d < m.warmupSec) return { ...base, phase: "warmup", left: m.warmupSec - d };
    const elapsed = d - m.warmupSec;
    const n = this.counters.delivered - (this.measure?.startDelivered ?? this.counters.delivered);
    return { ...base, phase: "measuring", elapsed, ratePerHour: elapsed > 0 ? (n * 3600) / elapsed : 0 };
  }

  /** 注文の一覧（個数）。ミッションがなければ空 */
  get orders() {
    const m = this.stage.mission;
    if (!m || m.kind === "throughput") return [];
    return m.orders ?? [m.deliverTarget];
  }

  /** 納品の目標数（すべての注文の合計） */
  get deliverTarget() {
    return this.orders.reduce((a, b) => a + b, 0);
  }

  /**
   * いまの注文の進み具合
   * @returns {{ index: number, count: number, size: number, done: number } | null}
   */
  orderProgress() {
    const orders = this.orders;
    if (!orders.length) return null;
    let rest = this.counters.delivered;
    for (let i = 0; i < orders.length; i++) {
      if (rest < orders[i] || i === orders.length - 1) {
        return { index: i, count: orders.length, size: orders[i], done: Math.min(rest, orders[i]) };
      }
      rest -= orders[i];
    }
    return null;
  }

  typeOf(eq) {
    return this.defs.equipmentTypes[eq.typeId];
  }

  processOf(eq) {
    return this.defs.processes[eq.processId];
  }

  /** 平均のサイクルタイム[秒] */
  meanCycleSecOf(eq) {
    return this.processOf(eq).baseTimeSec / this.typeOf(eq).speed;
  }

  /** 仕掛品の数（資材置き場の在庫と納品済みは除く） */
  wipCount() {
    let n = 0;
    for (const eq of this.equipment) {
      const cat = this.typeOf(eq).category;
      if (cat === "source" || cat === "sink") continue;
      n += sum(eq.inBuffer) + sum(eq.outBuffer) + sum(eq.wip);
    }
    for (const cv of this.conveyors) n += cv.items.length;
    if (this.player) n += sum(this.player.carry);
    return n;
  }

  /** 作業者の今の様子：walking / working / idle */
  playerActivity() {
    const p = this.player;
    if (!p) return null;
    if (p.target) return "walking";
    if (p.atEq) return "working";
    return "idle";
  }

  // ---------- 進行 ----------

  /** 1 刻み進める */
  step() {
    this.tick += 1;
    const t = this.timeSec;
    for (const cv of this.conveyors) this.#updateConveyor(cv);
    if (this.player) this.#updatePlayer();
    for (const eq of this.equipment) this.#updateEquipment(eq, t);
    this.#updateMeasure(t);
    if (this.tick % Math.round(HISTORY_EVERY_SEC / this.dtSec) === 0) this.#sampleHistory();
  }

  /** 指定した秒数だけ進める */
  runFor(sec) {
    const n = Math.round(sec / this.dtSec);
    for (let i = 0; i < n; i++) this.step();
  }

  /** 操作の記録を再生して、同じ時点まで進めたシミュレーションを作る */
  static replay(defs, commands, untilTick) {
    const sim = new Simulation(structuredClone(defs));
    let i = 0;
    while (sim.tick < untilTick) {
      while (i < commands.length && commands[i].tick === sim.tick) {
        const { tick, ...cmd } = commands[i++];
        sim.command(cmd);
      }
      sim.step();
    }
    return sim;
  }

  // ---------- 操作 ----------

  /**
   * 操作を受け付ける。成功すれば記録する。
   * - { type: "move", eqId } / { type: "move", x, y }
   * - { type: "build", typeId, processId, x, y }
   * - { type: "relocate", eqId, x, y }
   * - { type: "remove", eqId } / { type: "remove", conveyorId }
   * - { type: "connect", from, to }
   * - { type: "expand" }
   * @returns {{ok: true, id?: string} | {ok: false, reason: string}}
   */
  command(cmd) {
    let r;
    switch (cmd.type) {
      case "move": r = this.#move(cmd); break;
      case "build": r = this.#build(cmd); break;
      case "relocate": r = this.#relocate(cmd); break;
      case "remove": r = cmd.conveyorId ? this.#removeConveyor(cmd.conveyorId, true) : this.#removeEquipment(cmd.eqId); break;
      case "connect": r = this.#connect(cmd); break;
      case "expand": r = this.#expand(); break;
      default: r = fail(`知らない操作です: ${cmd.type}`);
    }
    if (r.ok) {
      this.commands.push({ tick: this.tick, ...cmd });
      if (cmd.type !== "move") {
        // 配置が変わったら、生産量の測定をやり直す
        this.lastChangeSec = this.timeSec;
        this.measure = null;
        if (this.isThroughputMission) this.#reseedEquipment();
      }
    }
    return r;
  }

  /** 置けるかどうか（建設の下見に使う） */
  canPlace(typeId, x, y, ignoreId = null) {
    const type = this.defs.equipmentTypes[typeId];
    if (!type || !type.footprint) return fail("置けない種類です");
    const rect = { x, y, w: type.footprint.w, h: type.footprint.h };
    if (x < 0 || y < 0 || x + rect.w > this.floor.w || y + rect.h > this.floor.h) return fail("敷地の外です");
    for (const other of this.equipment) {
      if (other.id === ignoreId) continue;
      const ot = this.typeOf(other);
      if (overlaps(rect, { x: other.pos.x, y: other.pos.y, w: ot.footprint.w, h: ot.footprint.h })) {
        return fail("ほかの設備と重なります");
      }
    }
    return { ok: true };
  }

  /** つなげるかどうかと、その費用 */
  connectionQuote(fromId, toId) {
    const from = this.byId.get(fromId);
    const to = this.byId.get(toId);
    if (!from || !to) return fail("設備がありません");
    if (from === to) return fail("同じ設備どうしはつなげません");
    const ft = this.typeOf(from);
    const tt = this.typeOf(to);
    if (!ft.ports.out.length) return fail(`${ft.name}には出口がありません`);
    if (!tt.ports.in.length) return fail(`${tt.name}には入口がありません`);
    if (tt.needsOperator === "load") return fail(`${tt.name}の材料は人が入れます（コンベアからは受け取れません）`);
    if (this.conveyors.some((c) => c.from.eq === fromId && c.to.eq === toId)) return fail("すでにつながっています");
    const path = conveyorPath(portPoint(from, ft, "out"), portPoint(to, tt, "in"));
    const lengthCells = Math.max(1, pathLength(path));
    const cvType = this.defs.equipmentTypes.conveyor;
    return { ok: true, path, lengthCells, price: cvType.pricePerCell * lengthCells };
  }

  #move(cmd) {
    const p = this.player;
    if (!p) return fail("作業者がいません");
    if (cmd.eqId) {
      const eq = this.byId.get(cmd.eqId);
      if (!eq) return fail("設備がありません");
      p.target = { ...standPoint(eq, this.typeOf(eq), this.floor), eqId: eq.id };
    } else {
      const x = Math.min(Math.max(cmd.x, 0), this.floor.w);
      const y = Math.min(Math.max(cmd.y, 0), this.floor.h);
      p.target = { x, y, eqId: null };
    }
    p.atEq = null;
    return { ok: true };
  }

  #isBuildable(typeId, processId) {
    const list = this.stage.buildable;
    if (!list) return true;
    return list.some((b) => b.typeId === typeId && (b.processId ?? null) === (processId ?? null));
  }

  #build({ typeId, processId, x, y }) {
    const type = this.defs.equipmentTypes[typeId];
    if (!type || type.category === "conveyor") return fail("置けない種類です");
    if (!this.#isBuildable(typeId, processId)) return fail("このステージでは置けません");
    const place = this.canPlace(typeId, x, y);
    if (!place.ok) return place;
    if (this.money < type.price) return fail("資金が足りません");
    this.money -= type.price;
    this.counters.equipmentCost += type.price;
    const eq = this.#addEquipment({ typeId, processId, pos: { x, y } });
    this.version++;
    return { ok: true, id: eq.id };
  }

  #relocate({ eqId, x, y }) {
    const eq = this.byId.get(eqId);
    if (!eq) return fail("設備がありません");
    if (eq.fixed) return fail("この設備は動かせません");
    const place = this.canPlace(eq.typeId, x, y, eq.id);
    if (!place.ok) return place;
    // つながっていたコンベアは外して全額払い戻す（つなぎ直しは別の操作）
    for (const cv of this.conveyors.filter((c) => c.from.eq === eqId || c.to.eq === eqId)) {
      this.#removeConveyor(cv.id, false, 1);
    }
    eq.pos = { x, y };
    if (this.player?.atEq === eqId) this.player.atEq = null;
    this.version++;
    return { ok: true };
  }

  #removeEquipment(eqId) {
    const eq = this.byId.get(eqId);
    if (!eq) return fail("設備がありません");
    if (eq.fixed) return fail("この設備は撤去できません");
    for (const cv of this.conveyors.filter((c) => c.from.eq === eqId || c.to.eq === eqId)) {
      this.#removeConveyor(cv.id, false);
    }
    const refund = Math.floor(this.typeOf(eq).price * REFUND_RATE);
    this.money += refund;
    this.counters.refund += refund;
    this.log.record(this.timeSec, eq.id, eq.state, null);
    this.equipment = this.equipment.filter((e) => e !== eq);
    this.byId.delete(eqId);
    if (this.player?.atEq === eqId) this.player.atEq = null;
    if (this.player?.target?.eqId === eqId) this.player.target.eqId = null;
    this.version++;
    return { ok: true };
  }

  #removeConveyor(cvId, bump, rate = REFUND_RATE) {
    const cv = this.conveyors.find((c) => c.id === cvId);
    if (!cv) return fail("コンベアがありません");
    const refund = Math.floor(cv.price * rate);
    this.money += refund;
    this.counters.refund += refund;
    this.conveyors = this.conveyors.filter((c) => c !== cv);
    if (bump) this.version++;
    return { ok: true };
  }

  #connect({ from, to }) {
    const q = this.connectionQuote(from, to);
    if (!q.ok) return q;
    if (this.money < q.price) return fail("資金が足りません");
    this.money -= q.price;
    this.counters.equipmentCost += q.price;
    const r = this.#addConveyor(from, to, q.price);
    this.version++;
    return r;
  }

  #expand() {
    const f = this.floor;
    if (!f.expandStep || f.w + f.expandStep > f.maxW) return fail("これ以上は広げられません");
    if (this.money < f.expandPrice) return fail("資金が足りません");
    this.money -= f.expandPrice;
    this.counters.expansionCost += f.expandPrice;
    f.w += f.expandStep;
    this.version++;
    return { ok: true };
  }

  // ---------- 内部：設置 ----------

  #addEquipment(spec) {
    const { equipmentTypes, processes } = this.defs;
    const type = equipmentTypes[spec.typeId];
    if (!type) throw new Error(`設備の種類がありません: ${spec.typeId}`);
    if (!processes[spec.processId]) throw new Error(`工程がありません: ${spec.processId}`);
    if (!type.processes.includes(spec.processId)) {
      throw new Error(`${spec.typeId} は工程 ${spec.processId} を行えません`);
    }
    let id = spec.id;
    if (!id) {
      id = `eq-${String(this.nextEqNo).padStart(2, "0")}`;
    }
    const no = Number(id.replace(/\D/g, ""));
    if (no >= this.nextEqNo) this.nextEqNo = no + 1;

    const eq = {
      id,
      typeId: spec.typeId,
      processId: spec.processId,
      pos: { ...spec.pos },
      rotation: spec.rotation ?? 0,
      fixed: Boolean(spec.fixed),
      state: STATES.IDLE,
      progressSec: 0,
      cycleSec: 0, // 今のサイクルの長さ（ばらつきを含む）
      inBuffer: {},
      outBuffer: {},
      working: false, // サイクル中
      holding: false, // 作業は終わったが出口に置けない
      wip: {}, // サイクル中に抱えている品目
      down: false, // 故障中
      repairLeftSec: 0,
      ttfSec: Infinity, // 次の故障までの稼働時間
    };
    eq.rng = createRng(this.#eqSeed(eq.id));
    eq.ttfSec = this.#sampleTtf(eq);
    this.equipment.push(eq);
    this.byId.set(eq.id, eq);
    this.log.record(this.timeSec, eq.id, null, eq.state);
    return eq;
  }

  #addConveyor(fromId, toId, price = 0) {
    const q = this.connectionQuote(fromId, toId);
    if (!q.ok) return q;
    const cvType = this.defs.equipmentTypes.conveyor;
    const cv = {
      id: `cv-${String(this.nextCvNo++).padStart(2, "0")}`,
      from: { eq: fromId, port: 0 },
      to: { eq: toId, port: 0 },
      path: q.path,
      lengthCells: q.lengthCells,
      speedCellsPerSec: cvType.speedCellsPerSec,
      capacity: Math.max(1, Math.floor(q.lengthCells / cvType.cellsPerItem)),
      price,
      items: [], // [{ item, pos }]。先頭が出口に近い
    };
    this.conveyors.push(cv);
    return { ok: true, id: cv.id };
  }

  // ---------- 内部：リアル要素 ----------

  /** 設備ごとの乱数の種：お題の種と設備の番号から決める */
  #eqSeed(eqId) {
    let h = (this.stage.seed ?? 1) >>> 0;
    for (const ch of eqId) h = Math.imul(h ^ ch.charCodeAt(0), 0x9e3779b1) >>> 0;
    return h;
  }

  /** 設備ごとの乱数を最初からやり直す（同じ配置なら同じ結果になる） */
  #reseedEquipment() {
    for (const eq of this.equipment) {
      eq.rng = createRng(this.#eqSeed(eq.id));
      eq.ttfSec = this.#sampleTtf(eq);
    }
  }

  #gaussian(eq) {
    const u1 = Math.max(eq.rng(), 1e-12);
    const u2 = eq.rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  #sampleCycle(eq) {
    const mean = this.meanCycleSecOf(eq);
    const cv = this.essences.variability ? this.typeOf(eq).realism.cycleCv : 0;
    if (!cv) return mean;
    if (this.typeOf(eq).realism.cycleDist === "lognormal") {
      // 右に裾が長い：たいていは速いが、ときどき大きく手間取る（平均は変わらない）
      const s2 = Math.log(1 + cv * cv);
      return mean * Math.exp(Math.sqrt(s2) * this.#gaussian(eq) - s2 / 2);
    }
    return Math.max(mean * 0.2, mean * (1 + cv * this.#gaussian(eq)));
  }

  #sampleTtf(eq) {
    const mtbf = this.typeOf(eq).realism.mtbfSec;
    if (!this.essences.breakdowns || mtbf == null) return Infinity;
    return -Math.log(1 - eq.rng()) * mtbf;
  }

  // ---------- 内部：更新 ----------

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
      if (this.#accepts(to, head.item) && sum(to.inBuffer) < this.typeOf(to).bufferSize.in) {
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

  #accepts(eq, item) {
    const type = this.typeOf(eq);
    if (type.category === "buffer") return true;
    return item in this.processOf(eq).inputs;
  }

  #updatePlayer() {
    const p = this.player;
    if (p.target) {
      const dx = p.target.x - p.pos.x;
      const dy = p.target.y - p.pos.y;
      const dist = Math.hypot(dx, dy);
      const stepLen = p.speed * this.dtSec;
      if (dist <= stepLen + EPS) {
        p.pos = { x: p.target.x, y: p.target.y };
        p.atEq = p.target.eqId && this.byId.has(p.target.eqId) ? p.target.eqId : null;
        p.target = null;
        p.dropped = new Set();
      } else {
        p.pos = { x: p.pos.x + (dx / dist) * stepLen, y: p.pos.y + (dy / dist) * stepLen };
      }
    }
    if (!p.atEq) return;

    // そばの設備とやりとりする：受け取れる品目を置き、できあがった品目を拾う
    const eq = this.byId.get(p.atEq);
    const type = this.typeOf(eq);
    let room = type.bufferSize.in - sum(eq.inBuffer);
    for (const k of Object.keys(p.carry).sort()) {
      if (room <= 0) break;
      if (!this.#accepts(eq, k)) continue;
      const n = Math.min(p.carry[k], room);
      takeFrom(p.carry, { [k]: n });
      addTo(eq.inBuffer, { [k]: n });
      room -= n;
      p.dropped.add(k);
    }
    let space = p.capacity - sum(p.carry);
    for (const k of Object.keys(eq.outBuffer).sort()) {
      if (space <= 0) break;
      if (p.dropped.has(k)) continue;
      const n = Math.min(eq.outBuffer[k], space);
      takeFrom(eq.outBuffer, { [k]: n });
      addTo(p.carry, { [k]: n });
      space -= n;
    }
  }

  #operatorAt(eq) {
    const p = this.player;
    return Boolean(p && p.atEq === eq.id);
  }

  #setState(eq, next, t) {
    if (next !== eq.state) {
      this.log.record(t, eq.id, eq.state, next);
      eq.state = next;
    }
  }

  #updateEquipment(eq, t) {
    const proc = this.processOf(eq);
    const type = this.typeOf(eq);
    const dt = this.dtSec;

    if (type.category === "source") {
      // 出口が空いた分だけ、すぐに買って並べる。お金が足りなければ待ち
      const unitCost = this.economy === "budget" ? 0 : Object.entries(proc.outputs).reduce((a, [k, n]) => a + (this.defs.items[k].buyPrice ?? 0) * n, 0);
      while (sum(eq.outBuffer) + sum(proc.outputs) <= type.bufferSize.out && this.money >= unitCost) {
        this.money -= unitCost;
        this.counters.materialCost += unitCost;
        addTo(eq.outBuffer, proc.outputs);
      }
      this.#setState(eq, sum(eq.outBuffer) === 0 ? STATES.STARVED : STATES.IDLE, t);
      return;
    }

    if (type.category === "sink") {
      // 届いた製品はすぐに売れる
      const sold = {};
      for (const k of Object.keys(eq.inBuffer)) if (k in proc.inputs) sold[k] = eq.inBuffer[k];
      if (Object.keys(sold).length) {
        takeFrom(eq.inBuffer, sold);
        this.#deliver(sold, t);
      }
      this.#setState(eq, STATES.IDLE, t);
      return;
    }

    if (type.category === "buffer") {
      // 入口に来たものをすぐ棚（出口）へ移す
      for (const k of Object.keys(eq.inBuffer).sort()) {
        const room = type.bufferSize.out - sum(eq.outBuffer);
        const n = Math.min(eq.inBuffer[k], room);
        if (n > 0) {
          takeFrom(eq.inBuffer, { [k]: n });
          addTo(eq.outBuffer, { [k]: n });
        }
      }
      const stock = sum(eq.outBuffer);
      const next = stock === 0 ? STATES.STARVED : stock >= type.bufferSize.out ? STATES.BLOCKED : STATES.RUNNING;
      this.#setState(eq, next, t);
      return;
    }

    const op = this.#operatorAt(eq);
    // 作業者がいないと進まない設備（手作業台）。作業者がいなければどの設備も直らない
    const needsOp = type.needsOperator === "always";

    // 0. 故障中：作業者がそばにいる間だけ修理が進む（作業者のいないお題では自然に直る）
    if (eq.down) {
      if (op || !this.player) eq.repairLeftSec -= dt;
      if (eq.repairLeftSec <= EPS) {
        eq.down = false;
        eq.ttfSec = this.#sampleTtf(eq);
      } else {
        this.#setState(eq, STATES.DOWN, t);
        return;
      }
    }

    // 1. サイクルを進める
    if (eq.working && (!needsOp || op)) {
      eq.progressSec += dt;
      eq.ttfSec -= dt;
      if (eq.ttfSec <= 0) {
        eq.down = true;
        eq.repairLeftSec = this.typeOf(eq).realism.mttrSec;
        this.#setState(eq, STATES.DOWN, t);
        return;
      }
      if (eq.progressSec >= eq.cycleSec - EPS) {
        eq.working = false;
        eq.holding = true;
      }
    }

    // 2. できあがった品目を出口へ（出口が満杯なら持ったまま＝詰まり）
    if (eq.holding) {
      const outputs = proc.outputs;
      if (sum(eq.outBuffer) + sum(outputs) <= type.bufferSize.out) {
        addTo(eq.outBuffer, outputs);
        // 手作業は 1 個ごとに人件費がかかる（設備は物量が増えるほど元が取れる）
        const labor = type.laborCostPerCycle ?? 0;
        if (labor) {
          this.money -= labor;
          this.counters.laborCost += labor;
        }
        eq.wip = {};
        eq.holding = false;
        eq.progressSec = 0;
      }
    }

    // 3. 次のサイクルを始める（入口が足りなければ待ち）
    if (!eq.working && !eq.holding && (!needsOp || op)) {
      if (this.#tryStart(eq, proc)) {
        eq.working = true;
        eq.progressSec = 0;
        eq.cycleSec = this.#sampleCycle(eq);
      }
    }

    let next;
    if (needsOp && !op && !eq.holding) next = STATES.IDLE; // 人待ち
    else if (eq.working) next = STATES.RUNNING;
    else if (eq.holding) next = STATES.BLOCKED;
    else next = STATES.STARVED;
    this.#setState(eq, next, t);
  }

  #tryStart(eq, proc) {
    if (!hasAll(eq.inBuffer, proc.inputs)) return false;
    takeFrom(eq.inBuffer, proc.inputs);
    eq.wip = { ...proc.inputs };
    return true;
  }

  #deliver(items, t) {
    const mission = this.stage.mission;
    for (const [k, n] of Object.entries(items)) {
      const price = this.economy === "budget" ? 0 : (this.defs.items[k].sellPrice ?? 0) * n;
      this.money += price;
      this.counters.revenue += price;
      this.counters.delivered += n;
    }
    if (mission && mission.kind !== "throughput" && this.finishedAtSec === null && this.counters.delivered >= this.deliverTarget) {
      this.finishedAtSec = t;
      this.#sampleHistory();
    }
  }

  #updateMeasure(t) {
    const m = this.stage.mission;
    if (!m || m.kind !== "throughput" || this.finished || this.measure?.result) return;
    const d = t - this.lastChangeSec;
    if (d < m.warmupSec) return;
    if (!this.measure) this.measure = { startDelivered: this.counters.delivered, result: null };
    if (d >= m.warmupSec + m.measureSec - 1e-6) {
      const n = this.counters.delivered - this.measure.startDelivered;
      const ratePerHour = (n * 3600) / m.measureSec;
      const passed = ratePerHour >= m.targetPerHour - 1e-6;
      this.measure.result = { ratePerHour, passed };
      if (passed) {
        this.finishedAtSec = t;
        this.#sampleHistory();
      }
    }
  }

  #sampleHistory() {
    this.history.push({
      t: this.timeSec,
      money: this.money,
      delivered: this.counters.delivered,
      wip: this.wipCount(),
    });
  }
}
