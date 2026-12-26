// Fixed-size pages let an incident keep its history without copying five
// seconds of events on the very frame we're trying to measure.
(function registerTrace(root) {
  "use strict";

  const ROW = 14, ROWS = 256, STATES = 32, RECENT = 18, PAGES = 60;
  const PRE = 5000, POST = 2000;
  const fields = {
    input: "action handlerMs eventDelayMs stamps",
    request: "reason merged",
    callback: "requests",
    draw: "startMs costMs gapMs demand requestMs requests callbackMs oldestInputMs newestInputMs inputs reason",
    scene: "entryMs ready",
    boundary: "reason",
    edit: "previousState state tool changedCells",
    waiting: "state editMs elapsedMs",
    waitEnd: "state editMs elapsedMs status gridState",
    unknownGrid: "revision",
    grid: "path job gridState overlayState activeState pendingState profileRebuild pixelWidth pixelHeight tool overlayRevision",
    effects: "brush clump flights water ripple dirt inventoryRebuild saving",
    lab: "state tool action inventoryPage dunkPhase inventorySort",
    map: "state cachedTerrain cachedVisual",
    terrainQueue: "state revision",
    terrainSend: "job state queueMs payloadMs path pixelWidth pixelHeight",
    terrainResult: "job status roundTripMs renderMs transferMs fieldMs topologyMs ambientMs compositeMs state",
    terrainDrop: "job state reason",
    previewSend: "job state origin path queueMs sourceWidth",
    previewResult: "job status computeMs latencyMs maxChunkMs rebuilt",
    previewFit: "trench durationMs width height",
    save: "phase durationMs",
    marker: "count",
    interruptedInput: "oldestMs count reason",
    setting: "name value",
    abandonedDraw: "elapsedMs"
  };
  const names = Object.keys(fields);
  const columns = Object.values(fields).map(value => value.split(" "));

  // Numeric rows use nonnegative IDs for states and negative tokens for
  // strings. All times, counters and dimensions are nonnegative.
  class Trace {
    constructor() {
      this.tokens = [null];
      this.codes = new Map();
      this.pages = Array.from({ length: PAGES }, () => ({
        rows: new Float64Array(ROWS * ROW), states: new Map(), length: 0, score: 0
      }));
      this.recent = [];
      this.saved = [];
      this.until = -1;
      this.priority = 0;
      this.manualUntil = -1;
      this.context = 0;
      this.total = 0;
    }

    rotate(time) {
      let page = this.pages.pop();
      if (this.recent.length === RECENT) {
        const oldest = this.recent.shift();
        if (oldest.score) this.saved.push(oldest);
        else if (page) this.pages.push(oldest);
        else page = oldest;
      }
      if (!page) {
        // Prefer manual markers, then large delays. Give the first page
        // of each scene a small advantage over repeated samples.
        let victim = 0, minimum = Infinity;
        const seen = new Set();
        for (let i = 0; i < this.saved.length; i++) {
          const candidate = this.saved[i];
          const rank = candidate.score + (seen.has(candidate.scene) ? 0 : 200);
          if (rank <= minimum) { victim = i; minimum = rank; }
          seen.add(candidate.scene);
        }
        page = this.saved.splice(victim, 1)[0];
      }
      page.states.clear();
      page.length = 0;
      page.first = this.total;
      page.priorEnd = this.current?.end ?? 0;
      page.start = time;
      page.scene = this.scene;
      page.score = 0;
      this.recent.push(page);
      this.current = page;
    }

    event(time, name, ...values) {
      // A row references at most four different snapshots.
      if (!this.current || this.current.length === ROWS || this.current.states.size > STATES - 4) this.rotate(time);
      const page = this.current;
      page.end = time;
      // The first event after a long sleep may still use an old page.
      if (time <= this.until) page.score = Math.max(page.score, time <= this.manualUntil ? 1e9 : this.priority);
      const row = page.length++ * ROW;
      const data = page.rows;
      data[row] = time;
      data[row + 1] = this.context;
      data[row + 2] = names.indexOf(name);
      for (let i = 0; i < columns[data[row + 2]].length; i++) {
        let value = values[i];
        if (value == null) value = NaN;
        else if (typeof value === "object") {
          page.states.set(value.id, value);
          value = value.id;
        } else if (typeof value === "string") {
          if (!this.codes.has(value)) this.codes.set(value, 1 - this.tokens.push(value));
          value = this.codes.get(value);
        }
        data[row + 3 + i] = value;
      }
      this.total++;
    }

    retain(start, now, score) {
      // A late result can refer to an edit older than the rolling history.
      for (const page of this.recent) {
        if (page.end >= start - PRE) page.score = Math.max(page.score, score);
      }
      if (score >= 1e9) this.manualUntil = now + POST;
      else this.priority = score;
      this.until = Math.max(this.until, now + POST);
    }

    pack() {
      const pages = this.saved.concat(this.recent).filter(page => page.score);
      return {
        tokens: this.tokens.slice(), total: this.total,
        pages: pages.map(page => ({
          first: page.first, priorEnd: page.priorEnd, rows: page.rows.slice(0, page.length * ROW), states: Array.from(page.states.values())
        }))
      };
    }
  }

  function decodeState(state, config) {
    const { data, ...info } = state;
    if (state.kind === "lab") {
      const half = data.length / 2;
      return { ...info, front: Array.from(data.subarray(0, half)), back: Array.from(data.subarray(half)) };
    }
    const cells = config.columns * config.rows;
    const finds = [];
    for (let i = cells; i < data.length; i++) {
      const exposure = ["hidden", "partial", "revealed", "collected"][data[i] >> 4];
      const quadrants = [0, 1, 2, 3].filter(bit => data[i] & (1 << bit));
      finds.push({ index: i - cells, exposure, quadrants });
    }
    return { ...info, depths: Array.from(data.subarray(0, cells)), finds };
  }

  // Only run after Stop or on an already-frozen recovery copy.
  function expand(record) {
    const { trace, ...report } = record;
    const { pages, tokens } = trace;
    const incidents = [];
    const triggers = report.triggers.slice().sort((a, b) => a.startMs - b.startMs);
    for (const trigger of triggers) {
      const from = Math.max(0, trigger.startMs - PRE);
      const to = Math.min(report.durationMs, trigger.timeMs + POST);
      let window = incidents[incidents.length - 1];
      if (!window || window.toMs < from) {
        window = { fromMs: from, toMs: to, triggers: [], events: [], missing: [] };
        incidents.push(window);
      }
      window.toMs = Math.max(to, window.toMs);
      window.triggers.push(trigger);
    }
    delete report.triggers;
    const states = {};
    let next = 0, last = 0, index = 0;
    function missing(time, count) {
      if (!count) return;
      for (let i = index; i < incidents.length && incidents[i].fromMs <= time; i++) {
        const item = incidents[i];
        if (item.toMs > last) item.missing.push({
          fromMs: Math.max(last, item.fromMs), toMs: Math.min(time, item.toMs), omittedUpTo: count
        });
      }
    }
    for (const page of pages) {
      const { rows } = page;
      missing(page.priorEnd, page.first - next);
      next = page.first + rows.length / ROW;
      const snapshots = new Map(page.states.map(state => [state.id, state]));
      for (let i = 0; i < rows.length; i += ROW) {
        const timeMs = last = rows[i];
        while (incidents[index]?.toMs < timeMs) index++;
        if (!incidents[index] || timeMs < incidents[index].fromMs) continue;
        const type = rows[i + 2];
        const event = { timeMs, context: rows[i + 1], type: names[type] };
        columns[type].forEach((key, offset) => {
          const value = rows[i + 3 + offset];
          if (Number.isNaN(value)) return;
          event[key] = value < 0 ? tokens[-value] : value;
          if (snapshots.has(value) && /state$/i.test(key) && !states[value]) {
            states[value] = decodeState(snapshots.get(value), report.config);
          }
        });
        if (event.type === "edit" && event.previousState && event.state) {
          const before = states[event.previousState].depths, after = states[event.state].depths;
          event.cells = [];
          for (let j = 0; j < after.length; j++) if (before[j] !== after[j]) event.cells.push(j);
        }
        incidents[index].events.push(event);
      }
    }
    missing(report.durationMs, trace.total - next);
    report.loss = { ...report.loss, incompleteWindows: incidents.filter(i => i.missing.length).length };
    return { ...report, incidents, states };
  }

  root.GameTrace = { Trace, expand };
})(window);
