const { assert, test, fs, path, vm, sandbox, SceneManager } = require("./helpers/scene-harness.js");
const { window: game } = sandbox;
Object.assign(sandbox, { width: 375, height: 667, clearTimeout, setTimeout, File, document: { hidden: false } });
for (const file of ["data/game-config", "src/game/TrenchModel", "src/game/ArtefactCatalogue",
  "src/telemetry/Trace", "src/telemetry/Metrics", "src/telemetry/Recorder", "src/telemetry/Recovery", "src/telemetry/Panel"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file + ".js"), "utf8"), sandbox);
}

function setup(profile) {
  let now = 0;
  const m = new SceneManager(game.GameConfig);
  m.display = { width: 375, height: 667, density: 2.56, gameDensity: 2.56 };
  m.performanceMode = "high";
  m.currentScene = "trench";
  const t = m.activeTrench = m.trenches[0];
  m.layout = m.trenchLayout();
  m.tool = "brush";
  m.gridCache = { path: "worker", revision: 0 };
  m.requestFrame = () => m.telemetry?.request();
  const r = m.telemetry = new game.GameRecorder(m, profile, () => now);
  function draw(at, cost = 0, more = false) {
    now = at;
    r.beginDraw();
    if (more) r.request();
    now += cost;
    r.endDraw(true);
  }
  function edit(at) {
    now = at;
    t.brushAt(3, 3);
    m.siteScene.changed(t);
  }
  function report() {
    r.stop();
    // Round trip using the same shape an IndexedDB checkpoint restores.
    return JSON.parse(JSON.stringify(game.GameTrace.expand(structuredClone(r.pack()))));
  }
  return { m, t, r, draw, edit, report, at: ms => { now = ms; } };
}

const events = (s, type) => s.incidents.flatMap(i => i.events.filter(e => e.type === type));

test("the active tail and all statistics are independent of sensitivity", () => {
  const frames = [];
  for (const [name, expected] of [["sensitive", 2], ["balanced", 1], ["severe", 0]]) {
    const { r, draw, report } = setup(name);
    draw(0, 1, true);
    draw(33, 1, true);
    for (let i = 1; i <= 26; i++) draw(33 + 17 * i, 1, true);
    draw(508);
    r.mark();
    const s = report();
    assert.equal(s.summary.automatic, expected);
    assert.equal(s.summary.manual, 1);
    assert.equal(s.incidents.length, 1);
    assert.equal(s.summary.frames.count, 28);
    assert.equal(s.summary.frames.low1Fps, 1000 / 33);
    frames.push(s.summary.frames);
  }
  assert.deepEqual(frames[0], frames[1]);
  assert.deepEqual(frames[1], frames[2]);
});

test("exact active tail survives long runs, histogram saturation and bucket compaction", () => {
  const m = new game.GameMetrics();
  const gaps = Array.from({ length: 15501 }, (_, i) => i === 999 ? 70000 : 8 + (i * 31 % 67) * 0.91);
  gaps.forEach((ms, i) => m.sample(1200 * i, 0, "cache", ms, 0, 0, 0, 2, false));
  const { summary: { frames }, buckets } = m.report();
  const tail = gaps.sort((a,b) => b-a).slice(0, Math.ceil(gaps.length / 100));
  assert.ok(Math.abs(1000 * tail.length / tail.reduce((a,b) => a+b) - frames.low1Fps) < 1e-9);
  assert.equal(frames.shortSample, false);
  assert.equal(frames.maxMs, 70000);
  assert.equal(frames.over60s, 1);
  assert.ok(buckets.widthMs > 1000);
  const counts = buckets.values.filter((v,i) => i % buckets.keys.length === 4);
  assert.equal(counts.reduce((a,b) => a+b), gaps.length);
});

test("coalesced input after an idle pause measures responsiveness without inventing a slow frame", () => {
  const { at, r, draw, report } = setup();
  draw(0);
  at(50000);
  r.inputStart({ timeStamp: 49992 });
  r.request();
  at(50001);
  r.inputEnd("down");
  at(50010);
  r.inputStart({ timeStamp: Date.now() });
  r.request();
  r.inputEnd("move");
  draw(50040, 10);
  const s = report();
  assert.equal(s.summary.input.maxMs, 50);
  assert.equal(s.summary.frames.count, 0);
  assert.equal(s.summary.eventDelay.maxMs, 8);
  assert.equal(s.summary.eventDelay.count, 1);
  assert.equal(s.summary.automatic, 1);
  const [event] = events(s, "draw");
  assert.deepEqual([event.oldestInputMs, event.newestInputMs, event.inputs, event.requests, event.reason],
    [50, 40, 2, 2, "direct"]);
});

test("a rejected reply and a simplified preview cannot finish two overlapped edits", () => {
  const { m, t, r, at, edit, draw, report } = setup();
  edit(0);
  const first = { jobId: 1 };
  r.sent(first, t, 0, "worker");
  m.terrainWorkerActive = first;
  edit(12);
  const pending = { trench: t, terrainRevision: 2 };
  r.queued(pending);
  m.terrainWorkerPending = pending;
  draw(15);
  at(25);
  r.result(first, {}, "discarded", 25);
  m.terrainWorkerActive = m.terrainWorkerPending = null;
  const second = { jobId: 2 };
  r.sent(second, t, 25, "worker", pending.queuedMs);
  m.gridCache = { revision: 2, path: "preview" };
  draw(40);
  assert.equal(r.waits.length, 2);
  const result = { timings: { total: 11 }, transferMs: 3 };
  at(55);
  r.result(second, result, "received", 30);
  m.gridCache = { path: "worker", jobId: 2, revision: 2 };
  r.adopted(m.gridCache, result);
  draw(64, 3);
  at(1500);
  r.mark();
  const s = report();
  assert.equal(s.incidents.length, 1);
  const grid = events(s, "grid").find(e => e.activeState);
  assert.deepEqual([grid.gridState, grid.activeState, grid.pendingState].map(id => s.states[id].terrain), [0, 1, 2]);
  assert.deepEqual(events(s, "waitEnd").map(e => e.elapsedMs), [67,55]);
  assert.equal(s.summary.terrain.count, 2);
  assert.equal(events(s, "terrainSend")[1].queueMs, 13);
  assert.equal(events(s, "terrainResult")[1].transferMs, 3);
});

test("sensitivity changes are prospective and clear repeated slow frames", () => {
  const { m, r, draw, edit, report } = setup();
  draw(0, 0, true);
  draw(25, 0, true);
  r.setProfile("sensitive");
  edit(30);
  r.setProfile("balanced");
  draw(50);
  m.gridCache = { revision: 1, path: "local" };
  draw(65);
  const s = report();
  assert.equal(s.summary.automatic, 1);
  assert.equal(s.incidents[0].triggers[0].profile, "sensitive");
  assert.equal(s.incidents[0].triggers[0].type, "terrain");
  assert.equal(s.incidents[0].triggers[0].delayMs, 35);
});

test("a failed draw, hidden period, pending edit on navigation and manual capture remain distinct", () => {
  const { r, edit, draw, at, report } = setup("severe");
  draw(0, 1, true);
  edit(1);
  at(101);
  r.beginDraw();
  r.endDraw(false);
  r.boundary("hidden", true);
  draw(1000, 1, true);
  at(60000);
  r.boundary("visible");
  draw(60001, 1, true);
  draw(60101);
  edit(60102);
  r.boundary("scene");
  r.mark();
  const s = report();
  assert.equal(s.summary.interrupted, 2);
  assert.equal(s.summary.frames.count, 1);
  assert.equal(s.summary.frames.maxMs, 100);
  assert.equal(s.summary.terrain.count, 0);
  assert.equal(s.summary.automatic, 2);
  assert.deepEqual(events(s, "waitEnd").map(e => e.status), ["aborted","scene"]);
  assert.equal(s.incidents.length, 2);
});

test("an exported grid recreates seeded surfaces, visible quadrants and the raster job after later digging", () => {
  const { r, t, m, at, draw, report } = setup();
  const find = t.artefacts[0];
  t.depths[find.y][find.x] = find.depth;
  t.refreshArtefactExposures();
  t.terrainRevision++;
  t.bumpVisualRevision();
  r.edited(t);
  const job = m.terrainWorkerPayload("test", t, m.layout.grid);
  r.sent(job, t, 0, "local");
  m.gridCache = { revision: 1, path: "local", jobId: job.jobId, pixelWidth: job.pixelWidth, pixelHeight: job.pixelHeight };
  r.adopted(m.gridCache, job);
  draw(5);
  t.depths.forEach(row => row.fill(t.maxDepth));
  t.refreshArtefactExposures();
  t.terrainRevision++;
  t.bumpVisualRevision();
  r.edited(t);
  at(2000);
  r.mark();
  const s = report();
  const grid = events(s, "grid").find(e => e.gridState === events(s, "terrainSend")[0].state);
  const snapshot = s.states[grid.gridState];
  const rebuilt = new game.TrenchModel(game.GameConfig.trenches.find(d => d.id === snapshot.trench), game.GameConfig);
  rebuilt.depths = rebuilt.depths.map((_,i) => snapshot.depths.slice(i * rebuilt.columns, (i + 1) * rebuilt.columns));
  for (const item of snapshot.finds) rebuilt.artefacts[item.index].exposure = item.exposure;
  assert.deepEqual([...rebuilt.artefactVisibleQuadrants(rebuilt.artefacts[0])], snapshot.finds[0].quadrants);
  const context = s.contexts[grid.context];
  const replay = m.terrainWorkerPayload("test", rebuilt, context.grid);
  assert.equal(replay.performanceMode, context.quality);
  assert.equal(replay.pixelWidth, grid.pixelWidth);
  assert.equal(replay.pixelHeight, grid.pixelHeight);
  assert.deepEqual(replay.cells, job.cells);
  assert.ok(!JSON.stringify(s).includes("clientX"));
});

test("lab states are immutable and keep both sides, active tool and concurrent map work", () => {
  const { r, t, m, draw, report } = setup();
  const find = t.artefacts.find(a => a.cleanable);
  find.exposure = "collected";
  m.cleaningModel.ensureState(find);
  m.cleaningModel.immerse(find);
  m.currentScene = "cleaning";
  r.boundary("scene");
  r.preview({ jobId: 1, origin: "lab", dispatchedAt: 3, queuedAt: 2 }, t, "fallback");
  draw(10);
  find.cleaning.faces.front[0].remaining = 0;
  find.cleaning.activeFace = "back";
  draw(50);
  r.mark();
  r.previewResult({ jobId: 1 }, "accepted", { computeMs: 40 }, 55);
  const s = report();
  const [a,b] = events(s,"lab").map(e => s.states[e.state]);
  assert.equal(a.front[0], 1);
  assert.equal(b.front[0], 0);
  assert.equal(b.back.length, 48);
  assert.equal(b.status, "wet");
  assert.equal(b.face, "back");
  assert.equal(events(s, "previewSend")[0].path, "fallback");
  assert.equal(events(s, "previewResult")[0].computeMs, 40);
});

test("protected manual detail survives pressure and long captures disclose missing ranges", () => {
  const { r, at, report } = setup();
  r.mark();
  for (let i = 1; i < 26000; i++) {
    at(10 * i);
    r.event("input", "move", 1, null, 0);
    if (i % 100 === 0) r.trigger("input", i * 10 - 100, i * 10, 100);
  }
  const s = report();
  assert.equal(s.summary.manual, 1);
  assert.equal(s.summary.automatic, 259);
  assert.equal(events(s,"marker").length, 1);
  assert.ok(s.loss.incompleteWindows > 0);
  assert.equal(r.trace.recent.length + r.trace.saved.length + r.trace.pages.length, 60);
  assert.ok(events(s,"input").length < 26000);
});

test("checkpoints avoid gestures and background work and leave the last good copy intact on failure", async () => {
  const { r, m } = setup();
  let prior = null, reject = false;
  const storage = new game.TelemetryRecovery(m, async (action, data) => {
    if (reject) throw new Error("aborted");
    if (action === "put") prior = structuredClone(data);
    return prior;
  });
  r.mark();
  m.pointerAction = { type: "cleaning-item" };
  await storage.save(r);
  assert.equal(prior, null);
  m.pointerAction = null;
  m.siteScene.pipeline.active = {};
  assert.equal(storage.quiet(), false);
  m.siteScene.pipeline.active = null;
  await storage.save(r);
  assert.equal(prior.summary.manual, 1);
  r.mark();
  reject = true;
  const current = await storage.save(r);
  assert.equal(current.summary.manual, 2);
  assert.equal(storage.failure, true);
  assert.equal(prior.summary.manual, 1);
  assert.equal(prior.complete, false);
  assert.ok(game.GameTrace.expand(prior).incidents.length);
});

test("file support is checked with the actual bytes and both MIME types", async () => {
  const json = '{"version":1}';
  const nav = { share() {}, canShare: ({ files }) => files[0].type === "text/plain" };
  const file = game.TelemetryPanel.shareFile(json, "test", nav);
  assert.equal(file.name, "test.txt");
  assert.equal(await file.text(), json);
  assert.equal(game.TelemetryPanel.shareFile(json, "test", {}), null);
});

test("debug-panel changes keep pending edits on their original threshold without counting menu frames", () => {
  const { r, m, draw, edit, at, report } = setup("sensitive");
  edit(0);
  at(5);
  r.boundary("debug", true);
  draw(15);
  r.setProfile("severe");
  m.gridCache = { revision: 1, path: "worker" };
  draw(35);
  r.boundary("resume");
  draw(1000);
  const s = report();
  assert.equal(s.summary.frames.count, 0);
  assert.equal(s.summary.terrain.maxMs, 35);
  assert.equal(s.summary.interrupted, 0);
  assert.equal(s.incidents[0].triggers[0].profile, "sensitive");
});

test("the first draw of a new scene includes input handling but stays out of active pacing", () => {
  const { r, m, at, draw, report } = setup("balanced");
  r.inputStart({ timeStamp: 0 });
  at(5);
  m.currentScene = "site";
  r.boundary("scene");
  r.request();
  r.inputEnd("down");
  draw(10, 2);
  m.siteScene.isReady = () => true;
  draw(60, 5);
  const s = report();
  assert.equal(s.summary.frames.count, 0);
  assert.equal(s.summary.input.count, 0);
  assert.equal(s.history.find(h => h.type === "entry").durationMs, 65);
  assert.deepEqual(events(s, "scene").map(e => e.ready), [0, 1]);
  assert.equal(s.incidents[0].triggers[0].type, "scene");
});

test("exact thresholds, delayed markers and two-sided windows survive a long unremarkable lead-in", () => {
  for (const [profile, limit] of [["sensitive", 25], ["balanced", 50], ["severe", 100]]) {
    const { r, at, report } = setup(profile);
    for (let i = 0; i < 6000; i++) {
      at(i * 10);
      r.event("input", "move", 1, null, 0);
    }
    at(60000);
    r.inputStart({ timeStamp: 59999 });
    r.request();
    r.inputEnd("down");
    r.beginDraw();
    at(60000 + limit - 0.001);
    r.endDraw(true);
    assert.equal(r.counts.automatic, 0);
    at(61000);
    r.inputStart({ timeStamp: 61000 });
    r.request();
    r.inputEnd("down");
    r.beginDraw();
    at(61000 + limit);
    r.endDraw(true);
    assert.equal(r.counts.automatic, 1);
    at(62000);
    r.mark();
    at(64000);
    r.event("input", "up", 1, null, 0);
    at(64001);
    r.event("input", "cancel", 1, null, 0);
    const s = report();
    const samples = events(s, "input");
    assert.equal(samples[0].timeMs, 56000);
    assert.equal(samples.at(-1).timeMs, 64000);
    assert.equal(s.loss.incompleteWindows, 0);
    assert.equal(s.incidents.length, 1);
  }
});

test("a long worker wait keeps its starting depths and backdates the incident", () => {
  const { r, m, t, at, draw, edit, report } = setup();
  edit(1);
  const depths = [...t.depths.flat()];
  for (let i = 1; i < 7500; i++) {
    at(i * 2);
    r.event("input", "move", 0, null, 0);
  }
  m.gridCache = { revision: 1, path: "worker" };
  draw(15001);
  const s = report();
  assert.equal(s.summary.terrain.maxMs, 15000);
  assert.equal(s.incidents[0].fromMs, 0);
  assert.deepEqual(s.states[events(s,"waitEnd")[0].state].depths, depths);
  assert.equal(s.loss.incompleteWindows, 1);
});

test("a prepared cache from before recording is never relabelled with a newer model", () => {
  const { m, t } = setup();
  t.brushAt(10,10);
  const r = new game.GameRecorder(m, "balanced", () => 0);
  r.mark();
  r.stop();
  const s = game.GameTrace.expand(r.pack());
  assert.equal(s.loss.partialSnapshots, 1);
  assert.equal(events(s, "grid")[0].gridState, undefined);
  assert.equal(events(s, "unknownGrid")[0].revision, 0);
});

test("worker preloading is confined to entering High, with no early render dispatch", () => {
  const { m, t } = setup();
  let attempts = 0;
  m.selectTrench = () => {};
  m.terrainPipeline.ensureTerrainWorker = () => { attempts++; };
  for (const mode of ["lite", "full", "high"]) {
    m.performanceMode = mode;
    m.trenchScene.enter(t);
  }
  assert.equal(attempts, 1);
  assert.equal(m.terrainStats.workerDispatches, 0);
});

test("a manual marker after a long idle pause retains its snapshot without any redraw", () => {
  const { at, r, report } = setup();
  at(32000);
  r.mark();
  const s = report();
  assert.equal(s.summary.draw.count, 0);
  assert.equal(events(s, "marker")[0].timeMs, 32000);
  assert.equal(s.states[events(s, "grid")[0].gridState].depths.length, 400);
});

test("camera and rendering settings stay separate across a resize or quality change", () => {
  const { r, m, edit, draw, report } = setup();
  draw(1, 1, true);
  edit(4);
  m.performanceMode = "full";
  m.display = { width: 667, height: 320, density: 2, gameDensity: 1 };
  r.boundary("quality");
  draw(200);
  r.mark();
  const s = report();
  assert.equal(s.summary.interrupted, 1);
  assert.equal(s.summary.frames.count, 0);
  assert.equal(s.contexts[1].quality, "full");
  assert.equal(s.contexts[1].pixelWidth, 1334);
  assert.equal(s.contexts[0].pixelWidth, 960);
});

test("the telemetry control waits for release and cannot reopen on a cancelled gesture", () => {
  const { m } = setup();
  let opens = 0;
  m.telemetryPanel = { open() { opens++; }, boundary() {} };
  m.pointer = { pressed: true };
  m.activateDebugOption("telemetry");
  assert.equal(opens, 0);
  m.pointerCancel(0, 0, "touch");
  assert.equal(opens, 0);
  m.pointer = { pressed: true };
  m.activateDebugOption("telemetry");
  m.pointerEnd(0, 0, "touch");
  assert.equal(opens, 1);
});
