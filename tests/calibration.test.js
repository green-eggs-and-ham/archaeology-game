const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../src/game/Calibration.js"), "utf8");

function replay() {
  const clock = { now: 0, frame: null, disposed: 0, edits: 0, cleans: 0 };
  const document = new EventTarget();
  const window = {
    SceneManager: class {
      constructor() {
        this.trenches = [{ depths: [[0]], rows: 1 }, { artefacts: [{ cleanable: true }] }];
        this.trenchScene = { leave() {} };
        this.terrainPipeline = { dispose: () => clock.disposed++ };
        this.siteScene = { dispose() {} };
        this.cleaningModel = { ensureState() {}, immerse() {}, placeOnMat() {} };
        this.renderer = {};
        this.effectStats = {};
      }
      selectTrench(t) { this.activeTrench = t; }
      trenchLayout() { return { grid: { x: 0, y: 0, cellSize: 10 } }; }
      gridCacheKey() { return clock.edits; }
      applyBrush() { clock.edits++; }
      draw() {
        if (!clock.stalled) this.gridCache = { key: clock.edits };
        if (this.currentScene === "cleaning") this.layout.cleaningItemBounds = { x: 0, y: 0, width: 60, height: 60 };
      }
      cleaningPointerStart() { clock.cleans++; }
      cleanableCollectedArtefacts() { return this.trenches[1].artefacts; }
      assignCollectionSequence() {}
      cancelFrameRequest() {}
      releaseInventory() {}
      releaseProfile() {}
    }
  };
  vm.runInNewContext(source, {
    window, document, console, performance: { now: () => clock.now },
    setTimeout(fn, ms) { clock.deadline = clock.now + ms; clock.timeout = fn; },
    clearTimeout() { clock.timeout = null; },
    requestAnimationFrame(fn) { clock.frame = fn; },
    cancelAnimationFrame() { clock.frame = null; }
  });
  const controller = new AbortController();
  const api = window.GraphicsCalibration;
  const run = () => api.run((scene, mode) => { clock.mode = mode; }, controller.signal);
  function advance(ms) {
    clock.now += ms;
    if (clock.now >= clock.deadline) clock.timeout();
    else clock.frame(clock.now);
  }
  return { api, clock, advance, run, document, window, controller };
}

test("calibration measures both scenes at 60 Hz even on a faster display, then releases both managers", async () => {
  for (const hz of [60, 90, 120]) {
    const { clock, run, advance } = replay();
    const report = run();
    while (clock.frame) advance(1000 / hz);
    const result = await report;
    assert.equal(result.mode, "high");
    assert.equal(result.reliable, true);
    assert.ok(result.duration >= 900 && result.duration <= 1100);
    assert.equal(clock.disposed, 2);
    assert.equal(clock.edits, 28);
    assert.equal(clock.cleans, 26);
    assert.equal(clock.timeout, null);
  }
});

test("automatic selection falls back one level when a preset misses the frame budget", async () => {
  for (const [slow, expected] of [["full", "lite"], ["high", "full"]]) {
    const { clock, run, advance } = replay();
    const report = run();
    while (clock.frame) advance(clock.mode === slow ? 23 : 16.7);
    assert.equal((await report).mode, expected);
    assert.equal((await report).reliable, true);
  }
});

test("smooth pointers cannot mask late terrain or repeated frame misses", () => {
  const { api } = replay();
  const result = { dig: Array(12).fill(17), lab: Array(12).fill(17), terrain: Array(10).fill(33) };
  result.dig[0] = 33;
  result.terrain[0] = 50;
  assert.equal(api.passes(result), true);
  result.terrain[1] = 50;
  assert.equal(api.passes(result), false);
  result.terrain[1] = 33;
  result.dig[1] = 33;
  assert.equal(api.passes(result), false);
});

test("a hidden page, a stalled worker and an interrupted High replay never persist a partial measurement", async () => {
  for (const cause of ["hidden", "stalled", "resize"]) {
    const { document, run, clock, advance, controller } = replay();
    document.hidden = cause === "hidden";
    clock.stalled = cause === "stalled";
    const report = run();
    while (clock.frame) {
      advance(16.7);
      if (cause === "resize" && clock.mode === "high") controller.abort();
    }
    const result = await report;
    assert.equal(result.reliable, false);
    assert.equal(result.mode, "full");
    assert.ok(result.duration <= 1500);
    assert.equal(clock.timeout, null);
    assert.equal(clock.disposed, cause === "hidden" ? 0 : cause === "stalled" ? 1 : 2);
  }
});

test("only valid saved choices skip calibration, including when storage is unavailable", () => {
  const { api, window } = replay();
  let payload = "malformed";
  window.localStorage = { getItem: () => payload, setItem: (_, value) => { payload = value; } };
  assert.equal(api.read(), null);
  api.save("unknown", "manual");
  assert.equal(api.read(), null);
  api.save("full", "automatic");
  assert.equal(api.read().mode, "full");
  api.save("high", "manual");
  assert.deepEqual({ ...api.read() }, { mode: "high", source: "manual" });
  Object.defineProperty(window, "localStorage", { get() { throw Error("denied"); } });
  assert.doesNotThrow(() => api.save("lite", "manual"));
  assert.equal(api.read(), null);
});
