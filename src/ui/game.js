// ゲーム画面：シミュレーションを回し、操作を受け付けて、描く
import { Simulation } from "../core/sim.js";
import { recentThroughputPerHour } from "../core/kpi.js";
import { LineView } from "./lineView.js";
import { STATE_VIEW } from "./signalTower.js";
import { el, equipmentLabel, formatTime, IS_TOUCH, learningBlock, quizOptions, TAP, yen } from "./format.js";
import { hintFor, markCleared } from "./hints.js";
import { loadLearning, recordLearning } from "./learning.js";
import { renderReview } from "./review.js";
import { renderLesson } from "./lesson.js";

const SPEEDS = [1, 4, 16, 32];
const fill = (node, ...children) => node.replaceChildren(...children.filter((c) => c !== null && c !== undefined && c !== false));
const MAX_STEPS_PER_FRAME = 4000;
const ACTIVITY = { walking: "歩いている", working: "設備のそばにいる", idle: "立ち止まっている" };

/**
 * @param {HTMLElement} root
 * @param {object} defs { items, processes, equipmentTypes, stage }
 * @param {{ toSelect: Function, toStage: (id: string) => void, nextStageOf: (id: string) => object|null, missionStageIds: string[] }} nav
 * @returns {{ destroy: Function }}
 */
export function createGame(root, defs, nav) {
  const stage = defs.stage;
  let sim;
  let view;
  let paused = true; // はじめの説明を閉じるまで止めておく
  // はじめの速さはお題が決める（お題は 1 回の測定が 1 分ほどで終わる速さ）
  const startSpeed = SPEEDS.includes(stage.speed) ? stage.speed : 1;
  let speed = startSpeed;
  let buildMode = false;
  let pausedBeforeBuild = false;
  let tool = null; // { kind: "place"|"conveyor"|"relocate"|"remove", ... }
  let selectedId = null;
  let message = "";
  let ui;
  let finishedShown = false;
  let alive = true;
  let lastPointer = "mouse"; // 直前の床の操作が指か（指なら建設を 2 回タップで決める）
  let pendingTap = null; // 1 回目のタップで下見している操作

  // ---------- 骨組み ----------
  const pauseBtn = el("button", { class: "btn", type: "button", onclick: () => setPaused(!paused) });
  const speedBtns = SPEEDS.map((s) => el("button", { class: "btn", type: "button", onclick: () => setSpeed(s) }, `${s}×`));
  const buildBtn = el("button", { class: "btn btn--build", type: "button", onclick: () => setBuild(!buildMode) }, "建設");
  const missionText = el("span", { class: "mission__text" });
  const missionBar = el("span", { class: "mission__bar-fill" });
  const header = el(
    "header",
    { class: "header" },
    el("button", { class: "btn btn--ghost", type: "button", onclick: () => nav.toSelect(), title: "ステージ選択へ戻る" }, "← ステージ"),
    el("div", { class: "header__stage" }, el("span", { class: "header__level" }, `Lv${stage.level}`), el("span", {}, stage.name)),
    stage.mission ? el("div", { class: "mission" }, missionText, el("span", { class: "mission__bar" }, missionBar)) : el("span"),
    el("span", { class: "header__spacer" }),
    el("div", { class: "controls" }, pauseBtn, ...speedBtns),
    stage.buildable?.length ? buildBtn : null,
  );
  const hintBar = el("div", { class: "hint", role: "status", "aria-live": "polite" });
  const toast = el("div", { class: "toast", role: "status", "aria-live": "polite" });
  // スマホの縦持ちでは床がとても小さくなるので、横向きをすすめる（閉じたらこの画面では出さない）
  const rotateHint = el("div", { class: "rotate-hint", role: "note" },
    el("span", {}, "📱 横向きにすると、ラインが大きく見やすくなります。"),
    el("button", { class: "rotate-hint__close", type: "button", "aria-label": "閉じる", onclick: () => rotateHint.remove() }, "✕"));

  const meters = {};
  const meter = (key, label, unit) => {
    const value = el("span", {}, "—");
    meters[key] = value;
    return el("div", { class: "meter" }, el("div", { class: "meter__label" }, label),
      el("div", { class: "meter__value" }, value, unit ? el("span", { class: "meter__unit" }, unit) : null));
  };
  const kpis = stage.kpis ?? [];
  const dashboard = el(
    "section",
    { class: "dashboard", "aria-label": "指標" },
    meter("time", "経過時間"),
    meter("money", stage.economy === "budget" ? "残りの予算" : "資金", "pt"),
    kpis.includes("throughput") ? meter("throughput", "スループット（直近2分）", "個/時") : null,
    kpis.includes("wip") ? meter("wip", "仕掛品", "個") : null,
    !stage.mission ? meter("delivered", "納品数", "個") : null,
  );

  const floorWrap = el("div", { class: "floor-wrap" });
  const side = el("aside", { class: "side", "aria-label": "操作パネル" });
  const main = el("div", { class: "game-main" }, floorWrap, side);
  const legend = el("section", { class: "legend", "aria-label": "ランプの見方" },
    Object.entries(STATE_VIEW).map(([key, v]) => {
      const color = Object.keys(v.lamps)[0];
      const dot = el("span", { class: `legend__lamp ${color ? `lamp-bg--${color}` : ""} ${v.lamps[color] === "blink" ? "is-blink" : ""}` });
      return el("span", { class: "legend__item" }, dot, `${v.icon} ${key === "idle" ? "停止・人待ち" : v.label}`);
    }));
  const modalHost = el("div");
  const screen = el("div", { class: "game" }, header, rotateHint, hintBar, dashboard, main, legend, toast, modalHost);
  root.replaceChildren(screen);

  // ---------- 状態の切り替え ----------
  function setPaused(p) {
    paused = p;
    syncControls();
  }
  function setSpeed(s) {
    speed = s;
    if (paused && !buildMode) paused = false;
    syncControls();
  }
  function setBuild(on) {
    if (on === buildMode) return;
    buildMode = on;
    if (on) {
      ui.buildOpened = true;
      pausedBeforeBuild = paused;
      paused = true; // 建設中は止める（あとで再開できる）
    } else {
      paused = pausedBeforeBuild;
      tool = null;
      pendingTap = null;
      view.overlay = null;
    }
    message = "";
    syncControls();
    renderSide(true);
  }
  function setTool(t) {
    tool = t;
    pendingTap = null;
    view.overlay = null;
    message = t ? toolHelp(t) : "";
    renderSide(true);
  }
  function syncControls() {
    pauseBtn.textContent = paused ? "▶ 再開" : "❚❚ 一時停止";
    pauseBtn.setAttribute("aria-pressed", String(paused));
    speedBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(SPEEDS[i] === speed)));
    buildBtn.setAttribute("aria-pressed", String(buildMode));
    screen.classList.toggle("is-building", buildMode);
  }

  const itemName = (k) => sim.defs.items[k]?.name ?? k;

  // ---------- シミュレーションの用意 ----------
  function newSim() {
    sim = new Simulation(structuredClone(defs));
    floorWrap.replaceChildren();
    view = new LineView(floorWrap, sim);
    ui = { lastDeliveryAt: 0, lastDelivered: 0, buildOpened: false, fails: 0, measurePhase: null, realSec: 0 };
    speed = startSpeed;
    selectedId = null;
    tool = null;
    finishedShown = false;
    modalHost.replaceChildren();
    renderSide(true);
    renderDashboard();
    view.render();
    bindFloor();
  }

  // ---------- 床の操作 ----------
  function bindFloor() {
    const svgEl = view.root;
    svgEl.addEventListener("pointerdown", (ev) => { lastPointer = ev.pointerType; });
    svgEl.addEventListener("pointermove", (ev) => {
      if (ev.pointerType !== "touch") onHover(view.toCells(ev.clientX, ev.clientY));
    });
    svgEl.addEventListener("pointerleave", (ev) => {
      // 指を離したときにも起きるので、指のときは下見を消さない
      if (tool && ev.pointerType !== "touch") view.overlay = null;
    });
    svgEl.addEventListener("click", (ev) => onClick(view.toCells(ev.clientX, ev.clientY)));
    svgEl.addEventListener("contextmenu", (ev) => {
      if (tool) {
        ev.preventDefault();
        cancelTool();
      }
    });
  }

  function placeRect(typeId, c) {
    const t = sim.defs.equipmentTypes[typeId];
    const x = Math.round(c.x - t.footprint.w / 2);
    const y = Math.round(c.y - t.footprint.h / 2);
    return { x, y, w: t.footprint.w, h: t.footprint.h };
  }

  function onHover(c) {
    if (!buildMode || !tool) {
      const eq = view.equipmentAt(c.x, c.y);
      view.root.style.cursor = eq || sim.player ? "pointer" : "default";
      view.overlay = eq && sim.player ? { highlight: [eq.id] } : null;
      return;
    }
    view.root.style.cursor = "crosshair";
    if (tool.kind === "place") {
      const r = placeRect(tool.typeId, c);
      const ok = sim.canPlace(tool.typeId, r.x, r.y).ok && sim.money >= sim.defs.equipmentTypes[tool.typeId].price;
      view.overlay = { rect: { ...r, valid: ok } };
    } else if (tool.kind === "relocate") {
      if (!tool.eqId) {
        const eq = view.equipmentAt(c.x, c.y);
        view.overlay = eq ? { highlight: [eq.id], danger: eq.fixed } : null;
      } else {
        const eq = sim.byId.get(tool.eqId);
        const r = placeRect(eq.typeId, c);
        view.overlay = { highlight: [eq.id], rect: { ...r, valid: sim.canPlace(eq.typeId, r.x, r.y, eq.id).ok } };
      }
    } else if (tool.kind === "remove") {
      const eq = view.equipmentAt(c.x, c.y);
      if (eq) view.overlay = { highlight: [eq.id], danger: true };
      else {
        const cv = view.conveyorAt(c.x, c.y);
        view.overlay = cv ? { conveyorId: cv.id } : null;
      }
    } else if (tool.kind === "conveyor") {
      const eq = view.equipmentAt(c.x, c.y);
      if (!tool.from) {
        view.overlay = eq ? { highlight: [eq.id], danger: !sim.typeOf(eq).ports.out.length } : null;
      } else {
        const q = eq ? sim.connectionQuote(tool.from, eq.id) : null;
        const path = eq ? view.previewPath(tool.from, eq) : null;
        view.overlay = { highlight: [tool.from, ...(eq ? [eq.id] : [])], path, pathValid: Boolean(q?.ok) };
        const nextMsg = q ? (q.ok ? `長さ ${q.lengthCells} マス・${yen(q.price)} pt${sim.money < q.price ? "（資金が足りません）" : ""}` : q.reason) : toolHelp(tool);
        if (nextMsg !== message) {
          message = nextMsg;
          renderSide(false);
        }
      }
    }
  }

  /**
   * 指の操作では、置く・つなぐ・動かす・撤去を 2 回タップで決める（1 回目は下見）。
   * マウスでは下見がマウスを乗せた時点で出るので、すぐ決める
   * @returns {boolean} いま実行してよいか
   */
  function confirmTap(key, c) {
    if (lastPointer !== "touch" && lastPointer !== "pen") return true;
    if (pendingTap === key) {
      pendingTap = null;
      return true;
    }
    pendingTap = key;
    message = "";
    onHover(c); // 下見を出す（コンベアは長さと値段も）
    message = `${message ? `${message}　` : ""}もう一度タップで決定。ほかの場所をタップで選び直し。`;
    renderSide(false);
    return false;
  }

  function report(r, okText) {
    message = r.ok ? okText : `✕ ${r.reason}`;
    renderSide(true);
  }

  function onClick(c) {
    if (sim.finished) return;
    const eq = view.equipmentAt(c.x, c.y);
    if (!buildMode || !tool) {
      // 作業者を向かわせる
      if (eq) {
        selectedId = eq.id;
        view.selectedId = eq.id;
      }
      if (sim.player) {
        sim.command(eq ? { type: "move", eqId: eq.id } : { type: "move", x: c.x, y: c.y });
        if (paused && !buildMode) setPaused(false);
      }
      renderSide(true);
      return;
    }
    if (tool.kind === "place") {
      const r = placeRect(tool.typeId, c);
      if (!confirmTap(`place:${r.x},${r.y}`, c)) return;
      const res = sim.command({ type: "build", typeId: tool.typeId, processId: tool.processId, x: r.x, y: r.y });
      report(res, `設置しました（${yen(sim.defs.equipmentTypes[tool.typeId].price)} pt）。続けて置けます。${IS_TOUCH ? "やめるときは「選ぶのをやめる」。" : "右クリックで終了。"}`);
    } else if (tool.kind === "relocate") {
      if (!tool.eqId) {
        if (!eq) return;
        if (eq.fixed) return report({ ok: false, reason: "この設備は動かせません" });
        tool = { ...tool, eqId: eq.id };
        message = `移動先を${TAP}。つながっていたコンベアは外れます（全額返金）。`;
        renderSide(true);
      } else {
        const moving = sim.byId.get(tool.eqId);
        const r = placeRect(moving.typeId, c);
        if (!confirmTap(`move:${r.x},${r.y}`, c)) return;
        const res = sim.command({ type: "relocate", eqId: tool.eqId, x: r.x, y: r.y });
        if (res.ok) tool = { kind: "relocate" };
        report(res, "移動しました。必要ならコンベアでつなぎ直しましょう。");
      }
    } else if (tool.kind === "remove") {
      if (eq) {
        if (!confirmTap(`remove:${eq.id}`, c)) return;
        const refund = sim.typeOf(eq).price;
        report(sim.command({ type: "remove", eqId: eq.id }), `撤去しました（${yen(refund)} pt を払い戻し）。`);
      } else {
        const cv = view.conveyorAt(c.x, c.y);
        if (cv && !confirmTap(`remove:${cv.id}`, c)) return;
        if (cv) report(sim.command({ type: "remove", conveyorId: cv.id }), `コンベアを撤去しました（${yen(cv.price)} pt を払い戻し）。`);
      }
    } else if (tool.kind === "conveyor") {
      if (!tool.from) {
        if (!eq) return;
        if (!sim.typeOf(eq).ports.out.length) return report({ ok: false, reason: "この設備には出口がありません" });
        tool = { kind: "conveyor", from: eq.id };
        message = `つなぎ先の設備を${TAP}（入口は左側）。`;
        renderSide(true);
      } else if (eq) {
        if (!confirmTap(`connect:${eq.id}`, c)) return;
        const res = sim.command({ type: "connect", from: tool.from, to: eq.id });
        if (res.ok) tool = { kind: "conveyor" };
        report(res, "つなぎました。続けてつなげます。");
      } else {
        tool = { kind: "conveyor" };
        message = toolHelp(tool);
        renderSide(true);
      }
    }
    view.overlay = null;
  }

  function cancelTool() {
    if (tool && (tool.from || tool.eqId)) setTool({ kind: tool.kind });
    else setTool(null);
  }

  function toolHelp(t) {
    if (t.kind === "place") return IS_TOUCH ? "置きたい場所をタップ（もう一度タップで決定）。" : "置きたい場所をクリック。右クリックか Esc で終了。";
    if (t.kind === "conveyor") return `つなぎ元の設備を${TAP}（出口は右側）。`;
    if (t.kind === "relocate") return `動かしたい設備を${TAP}。`;
    if (t.kind === "remove") return `撤去する設備かコンベアを${TAP}（全額を払い戻し）。`;
    return "";
  }

  // ---------- 横のパネル ----------
  let sideDynamic = null;

  function renderSide(full) {
    if (!full && sideDynamic) {
      sideDynamic.msg.textContent = message;
      return;
    }
    side.replaceChildren();
    sideDynamic = { msg: el("p", { class: "side__msg", role: "status" }, message) };
    if (buildMode) renderBuildPanel();
    else renderPlayPanel();
    updateSide();
  }

  function renderBuildPanel() {
    const list = el("div", { class: "palette" });
    for (const b of stage.buildable) {
      const t = sim.defs.equipmentTypes[b.typeId];
      if (t.category === "conveyor") continue;
      const proc = b.processId ? sim.defs.processes[b.processId] : null;
      const cycle = proc?.baseTimeSec ? proc.baseTimeSec / t.speed : null;
      const active = tool?.kind === "place" && tool.typeId === b.typeId && tool.processId === b.processId;
      const btn = el(
        "button",
        { class: `palette__item ${active ? "is-active" : ""}`, type: "button", "data-price": t.price,
          onclick: () => setTool({ kind: "place", typeId: b.typeId, processId: b.processId }) },
        el("span", { class: "palette__name" }, equipmentLabel(defs, b.typeId, b.processId)),
        el("span", { class: "palette__price" }, `${yen(t.price)} pt`),
        el("span", { class: "palette__spec" },
          [cycle ? `${+cycle.toFixed(1)}秒/個` : null, `${t.footprint.w}×${t.footprint.h}マス`,
            t.needsOperator === "always" ? "人が必要" : t.needsOperator === "load" ? "材料は手で" : t.category === "buffer" ? `最大${t.bufferSize.out}個` : "自動"]
            .filter(Boolean).join("・")),
        t.description ? el("span", { class: "palette__desc" }, t.description) : null,
      );
      list.append(btn);
    }
    const cvType = sim.defs.equipmentTypes.conveyor;
    const toolBtn = (kind, label, sub) =>
      el("button", { class: `tool ${tool?.kind === kind ? "is-active" : ""}`, type: "button", onclick: () => setTool({ kind }) },
        el("span", {}, label), sub ? el("small", {}, sub) : null);
    const f = sim.floor;
    const canExpand = Boolean(f.expandStep) && f.w + f.expandStep <= f.maxW;
    side.append(...[
      el("h2", { class: "side__title" }, "建設"),
      el("p", { class: "side__note" }, "建設中は時間が止まります。"),
      list,
      el("div", { class: "tools" },
        stage.buildable.some((b) => b.typeId === "conveyor") ? toolBtn("conveyor", "コンベアでつなぐ", `${cvType.pricePerCell} pt/マス`) : null,
        toolBtn("relocate", "移動", "無料"),
        toolBtn("remove", "撤去", "全額を返金"),
        canExpand
          ? el("button", { class: "tool", type: "button", onclick: () => report(sim.command({ type: "expand" }), `敷地を ${f.expandStep} マス広げました。`) },
              el("span", {}, `敷地を広げる（+${f.expandStep}マス）`), el("small", {}, `${yen(f.expandPrice)} pt`))
          : null,
      ),
      sideDynamic.msg,
      tool ? el("button", { class: "btn-secondary side__cancel", type: "button", onclick: () => setTool(null) }, "選ぶのをやめる") : null,
      el("button", { class: "btn-primary side__done", type: "button", onclick: () => setBuild(false) }, "建設を終える"),
    ].filter(Boolean));
  }

  function renderPlayPanel() {
    sideDynamic.player = el("div", { class: "side__player" });
    sideDynamic.selected = el("div", { class: "side__selected" });
    side.append(...[
      stage.problem && stage.mission?.kind === "throughput"
        ? el("section", { class: "side__problem" }, el("h2", { class: "side__title" }, "お題"), el("p", {}, stage.problem),
          el("p", { class: "muted" }, `学ぶこと：${stage.learning?.theme ?? ""}`))
        : null,
      stage.lesson
        ? el("button", { class: "btn-secondary side__lesson", type: "button", onclick: reopenLesson }, "📖 テキストを開く")
        : null,
      sim.player ? el("section", {}, el("h2", { class: "side__title" }, "作業者（あなた）"), sideDynamic.player) : null,
      el("section", {}, el("h2", { class: "side__title" }, "選んだ設備"), sideDynamic.selected),
      el("section", { class: "side__help" },
        el("h2", { class: "side__title" }, "操作"),
        el("ul", {},
          sim.player ? el("li", {}, `設備を${TAP}：作業者が向かう。持ち物を置き、できたものを拾う`) : null,
          sim.player ? el("li", {}, `床を${TAP}：そこへ歩く`) : null,
          IS_TOUCH ? el("li", {}, "上のボタンで一時停止・速さ・建設") : null,
          IS_TOUCH ? null : el("li", {}, "Space：一時停止／再開"),
          IS_TOUCH ? null : el("li", {}, "1〜4：速さ"),
          !IS_TOUCH && stage.buildable?.length ? el("li", {}, "B：建設") : null,
        )),
      sideDynamic.msg,
    ].filter(Boolean));
  }

  function updateSide() {
    if (!sideDynamic) return;
    if (sideDynamic.player && sim.player) {
      const p = sim.player;
      const carry = Object.entries(p.carry).filter(([, n]) => n > 0).map(([k, n]) => `${itemName(k)} ${n}`).join("・") || "なし";
      fill(sideDynamic.player,
        el("div", {}, `持ち物：${carry}（最大 ${p.capacity} 個）`),
        el("div", { class: "muted" }, ACTIVITY[sim.playerActivity()]),
      );
    }
    if (sideDynamic.selected) {
      const eq = selectedId && sim.byId.get(selectedId);
      if (!eq) {
        fill(sideDynamic.selected, el("div", { class: "muted" }, `設備を${TAP}すると詳しく見られます`));
      } else {
        const t = sim.typeOf(eq);
        const s = STATE_VIEW[eq.state];
        const mean = sim.meanCycleSecOf(eq);
        const buf = (b) => Object.entries(b).map(([k, n]) => `${itemName(k)}${n}`).join(" ") || "0";
        fill(sideDynamic.selected,
          el("div", { class: "side__eqname" }, equipmentLabel(defs, eq.typeId, eq.processId)),
          t.category === "source" || t.category === "sink" ? null : el("div", { class: `badge badge--${eq.state}` }, `${s.icon} ${s.label}`),
          eq.down ? el("div", { class: "warn" }, `故障中：作業者がそばにいると直る（残り ${Math.ceil(eq.repairLeftSec)} 秒）`) : null,
          mean > 0 ? el("div", {}, `サイクル ${+mean.toFixed(1)} 秒/個${sim.essences.variability && t.realism.cycleCv ? "（ばらつきあり）" : ""}`) : null,
          t.bufferSize.in ? el("div", {}, `入口：${buf(eq.inBuffer)}／${t.bufferSize.in}`) : null,
          t.bufferSize.out ? el("div", {}, `出口：${buf(eq.outBuffer)}／${t.bufferSize.out}`) : null,
          t.description ? el("div", { class: "muted" }, t.description) : null,
        );
      }
    }
  }

  // ---------- 指標とヒント ----------
  let lastHint = null;
  function renderDashboard() {
    const t = sim.timeSec;
    meters.time.textContent = formatTime(t);
    meters.money.textContent = yen(sim.money);
    if (meters.throughput) meters.throughput.textContent = recentThroughputPerHour(sim.history, t, sim.counters.delivered).toFixed(0);
    if (meters.wip) meters.wip.textContent = String(sim.wipCount());
    if (meters.delivered) meters.delivered.textContent = String(sim.counters.delivered);
    const order = sim.orderProgress();
    if (order) {
      const label = order.count > 1 ? `注文 ${order.index + 1}/${order.count}：` : "納品 ";
      missionText.textContent = `${label}${order.done} / ${order.size} 個`;
      missionBar.style.width = `${Math.min(1, order.done / order.size) * 100}%`;
      if (ui.orderIndex !== undefined && order.index > ui.orderIndex) {
        showToast(`注文 ${order.index} を納品しました！ 次の注文は ${order.size} 個`);
      }
      ui.orderIndex = order.index;
    }
    const m = sim.measurement();
    if (m) renderMeasurement(m);
    if (sim.counters.delivered !== ui.lastDelivered) {
      ui.lastDelivered = sim.counters.delivered;
      ui.lastDeliveryAt = t;
    }
    const hint = buildMode ? null : hintFor(sim, ui);
    if (hint !== lastHint) {
      hintBar.textContent = hint ?? "";
      hintBar.classList.toggle("is-empty", !hint);
      lastHint = hint;
    }
    updateSide();
  }

  /** お題：目標と測定の様子をヘッダーに出す */
  function renderMeasurement(m) {
    const target = `目標 ${m.targetPerHour} 個/時`;
    let text;
    let ratio;
    if (m.phase === "warmup") {
      text = `${target} ・ 準備中（あと ${formatTime(m.left)}）`;
      ratio = 0;
    } else if (m.phase === "measuring") {
      text = `${target} ・ 測定中 ${formatTime(m.elapsed)} / ${formatTime(m.measureSec)} ・ いま ${Math.round(m.ratePerHour)} 個/時`;
      ratio = m.elapsed / m.measureSec;
    } else if (m.phase === "failed") {
      text = `${target} ・ 結果 ${Math.round(m.ratePerHour)} 個/時：未達`;
      ratio = 1;
    } else {
      text = `${target} ・ 達成 ${Math.round(m.ratePerHour)} 個/時`;
      ratio = 1;
    }
    missionText.textContent = text;
    missionBar.style.width = `${ratio * 100}%`;
    missionBar.parentElement.classList.toggle("is-failed", m.phase === "failed");
    if (m.phase !== ui.measurePhase) {
      if (m.phase === "failed") {
        ui.fails++;
        showToast(`この配置では ${Math.round(m.ratePerHour)} 個/時。目標の ${m.targetPerHour} 個/時に届かない。ラインに手を入れよう`);
      }
      ui.measurePhase = m.phase;
    }
  }

  let toastTimer = null;
  function showToast(text) {
    toast.textContent = text;
    toast.classList.remove("is-shown");
    void toast.offsetWidth;
    toast.classList.add("is-shown");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("is-shown"), 4000);
  }

  // ---------- 座学 → 演習の説明 → 振り返り ----------
  /** ステージに入ったら、まず座学（教科書）。読み終えたら演習の説明へ */
  function showIntro() {
    if (!stage.lesson?.pages?.length) return showPractice();
    modalHost.replaceChildren(renderLesson(stage, { onDone: showPractice }));
  }

  /** 演習中にテキストを開き直す（時間は止める） */
  function reopenLesson() {
    const wasPaused = paused;
    setPaused(true);
    modalHost.replaceChildren(renderLesson(stage, {
      doneLabel: "演習に戻る",
      onDone: () => {
        modalHost.replaceChildren();
        setPaused(wasPaused);
      },
    }));
  }

  /** 演習（練習問題）の説明：お題・測り方・事前の設問 */
  function showPractice() {
    const close = () => {
      modalHost.replaceChildren();
      setPaused(false);
    };
    const startBtn = el("button", { class: "btn-primary", type: "button", onclick: close }, "はじめる");
    // 事前の設問：はじめて遊ぶときだけ。正解は見せない（事後と比べる）
    const needPre = stage.quiz && !loadLearning()[stage.id]?.pre;
    let quizBox = null;
    if (needPre) {
      startBtn.disabled = true;
      quizBox = el("section", { class: "quiz" },
        el("h3", {}, "演習の前に：あなたの考えは？"),
        el("p", { class: "muted" }, "正解は気にしなくて大丈夫。クリアしたあとに、もう一度同じ問いに答えます。"),
        quizOptions(stage.quiz, (i) => {
          recordLearning(stage.id, { pre: { choice: i, correct: i === stage.quiz.answer } });
          startBtn.disabled = false;
          startBtn.focus();
        }, false));
    }
    modalHost.replaceChildren(
      el("div", { class: "review" },
        el("div", { class: "review__panel review__panel--intro", role: "dialog", "aria-modal": "true", "aria-labelledby": "intro-title" },
          el("p", { class: "review__lead" }, `演習・Lv${stage.level}　${stage.learning?.theme ?? ""}`),
          el("h2", { id: "intro-title", class: "review__title" }, stage.name),
          stage.product ? el("p", { class: "intro__product" }, `作るモノ：${stage.product.name}`, el("span", { class: "muted" }, `（${stage.product.note}）`)) : null,
          el("p", {}, stage.description),
          stage.estimateMin ? el("p", { class: "muted" }, `目安の時間：約 ${stage.estimateMin} 分`) : null,
          stage.problem ? el("p", { class: "intro__goal" }, `お題：${stage.problem}`) : null,
          stage.lesson ? null : learningBlock(stage), // 座学のあるテーマは、まとめを座学の最後で読んでいる
          stage.mission?.kind === "throughput"
            ? el("p", { class: "muted" }, `建設で手を入れると、ラインが落ち着くのを待ってから、生産量をゲームの中の ${formatTime(stage.mission.measureSec)} 測ります。はじめの速さ（${startSpeed}×）なら、結果が出るまで約 ${Math.round((stage.mission.warmupSec + stage.mission.measureSec) / startSpeed)} 秒。配置を変えるたびに測り直し。時間制限はありません。`)
            : stage.mission ? el("p", { class: "muted" }, "時間制限はありません。自分のペースで、ラインを組んで動かしてみよう。") : null,
          quizBox,
          el("div", { class: "review__actions" },
            stage.lesson ? el("button", { class: "btn-secondary", type: "button", onclick: showIntro }, "← テキストに戻る") : null,
            startBtn),
        )));
    if (!needPre) startBtn.focus();
  }

  function showReview() {
    finishedShown = true;
    paused = true;
    if (buildMode) setBuild(false);
    syncControls();
    markCleared(stage.id, sim.finishedAtSec);
    const prevRecord = loadLearning()[stage.id];
    if (prevRecord?.clearSec == null) recordLearning(stage.id, { clearSec: sim.finishedAtSec, playSec: Math.round(ui.realSec), fails: ui.fails });
    const next = nav.nextStageOf(stage.id);
    modalHost.replaceChildren(renderReview(sim, {
      nextStage: next,
      fails: ui.fails,
      unlocks: nav.childrenOf(stage.id),
      playSec: ui.realSec,
      learning: { record: loadLearning()[stage.id] ?? {}, save: (patch) => recordLearning(stage.id, patch) },
      onRetry: () => {
        // もう一度は演習から（座学はサイドの「テキストを開く」で読み直せる）
        newSim();
        showPractice();
      },
      onNext: () => nav.toStage(next.id),
      onSelect: () => nav.toSelect(),
    }));
  }

  // ---------- キー操作 ----------
  function onKey(ev) {
    if (ev.target.closest?.("input, select, textarea")) return;
    if (modalHost.childElementCount) return;
    if (ev.key === " ") {
      ev.preventDefault();
      setPaused(!paused);
    } else if (ev.key >= "1" && ev.key <= String(SPEEDS.length)) {
      setSpeed(SPEEDS[Number(ev.key) - 1]);
    } else if ((ev.key === "b" || ev.key === "B") && stage.buildable?.length) {
      setBuild(!buildMode);
    } else if (ev.key === "Escape") {
      if (tool) cancelTool();
      else if (buildMode) setBuild(false);
    }
  }
  window.addEventListener("keydown", onKey);

  // ---------- ループ ----------
  let last = performance.now();
  let acc = 0;
  let lastDash = 0;
  function frame(now) {
    if (!alive) return;
    const realDt = Math.min((now - last) / 1000, 0.25);
    last = now;
    // 実際にかかった時間：はじめの説明を閉じてからクリアまで（建設中・一時停止中も考えている時間として数える）
    if (!sim.finished && !modalHost.childElementCount) ui.realSec += realDt;
    if (!paused && !sim.finished) {
      acc += realDt * speed;
      let steps = 0;
      while (acc >= sim.dtSec - 1e-9 && steps < MAX_STEPS_PER_FRAME && !sim.finished) {
        sim.step();
        acc -= sim.dtSec;
        steps++;
      }
    } else {
      acc = 0;
    }
    view.render();
    if (now - lastDash > 200) {
      renderDashboard();
      lastDash = now;
    }
    if (sim.finished && !finishedShown) {
      renderDashboard();
      showReview();
    }
    requestAnimationFrame(frame);
  }

  newSim();
  syncControls();
  showIntro();
  requestAnimationFrame(frame);
  globalThis.__session = { get sim() { return sim; } }; // 開発中の確認用

  return {
    destroy() {
      alive = false;
      window.removeEventListener("keydown", onKey);
    },
  };
}
