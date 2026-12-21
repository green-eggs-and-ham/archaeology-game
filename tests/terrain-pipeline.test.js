const {
  assert,
  fs,
  path,
  test,
  vm,
  mobileWebKitTerrainFixture,
  operations,
  drawingContext,
  sandbox,
  sceneManagerSource,
  rendererSource,
  terrainGraphicsSource,
  terrainPipelineSource,
  cleaningSceneSource,
  trenchSceneSource,
  terrainWorkerSource,
  mainSource,
  indexSource,
  stylesSource,
  SceneManager,
  manager,
  surface,
  trench,
  grid
} = require("./helpers/scene-harness.js");

test("Focus smoothing and current ridges are the defaults and participate in the terrain cache key", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = { id: "ridge-cache", visualRevision: 2 };
  assert.equal(scene.terrainSmoothingMode, "focus");
  assert.equal(scene.ridgeDirectionMode, "current");

  const currentKey = scene.gridCacheKey(testTrench, testGrid);
  scene.ridgeDirectionMode = "high-cut";
  assert.notEqual(scene.gridCacheKey(testTrench, testGrid), currentKey);
});

test("terrain cache identity ignores overlay-only state and follows terrain revisions", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = { id: "terrain-only-cache", terrainRevision: 4, visualRevision: 7 };
  const initial = scene.gridCacheKey(testTrench, testGrid);

  scene.showDepthDebug = true;
  testTrench.visualRevision += 1;
  assert.equal(scene.gridCacheKey(testTrench, testGrid), initial);

  testTrench.terrainRevision += 1;
  assert.notEqual(scene.gridCacheKey(testTrench, testGrid), initial);
});

test("cached effect frames do not rebuild terrain topology", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = { id: "cache-test", visualRevision: 3 };
  let rebuilds = 0;
  scene.terrainPipeline.renderLocalGrid = (_, __, key, compatibilityKey) => {
    rebuilds++;
    scene.gridCache = { key, compatibilityKey, bitmap: {} };
  };
  scene.drawGridCache = () => {};

  scene.drawExcavationGrid(testTrench, testGrid);
  scene.drawExcavationGrid(testTrench, testGrid);

  assert.equal(rebuilds, 1);
  assert.equal(scene.terrainStats.cacheMisses, 1);
  assert.equal(scene.terrainStats.cacheHits, 1);
});

test("the terrain cache reuses its backing canvas until its pixel dimensions change", () => {
  const scene = manager();
  let allocations = 0;
  const canvases = [];
  sandbox.document = {
    createElement() {
      allocations += 1;
      const canvas = { width: 0, height: 0, getContext: () => drawingContext };
      canvases.push(canvas);
      return canvas;
    }
  };

  const first = scene.ensureGridCacheSurface({ width: 200, height: 180 });
  first.key = "old-revision";
  scene.invalidateTerrainCache();
  const reused = scene.ensureGridCacheSurface({ width: 200, height: 180 });
  assert.equal(reused, first);
  assert.equal(reused.key, "old-revision", "ordinary invalidation retains a compatible stale frame");
  assert.equal(allocations, 1);

  const replacement = scene.ensureGridCacheSurface({ width: 220, height: 180 });
  assert.notEqual(replacement, first);
  assert.equal(allocations, 2);
  assert.equal(canvases[0].width, 1, "the replaced backing surface is explicitly released");
  assert.equal(scene.effectStats.allocatedCanvasPixels, 220 * 180);
  delete sandbox.document;
});

test("releasing a fallback p5 image cache disposes its backing image", () => {
  const scene = manager();
  let removals = 0;

  scene.releaseCanvasBuffer({
    image: {
      remove() {
        removals += 1;
      }
    }
  });

  assert.equal(removals, 1);
});

test("profile rendering is rebuilt only when its visual identity changes", () => {
  const scene = manager();
  const profile = { x: 20, y: 30, width: 240, height: 180 };
  const testTrench = { id: "profile-cache", visualRevision: 2, rows: 1, depths: [[0]], artefacts: [], getDiscoveredLayers: () => [] };
  scene.layout = { isPortrait: false };
  let rebuilds = 0;
  scene.drawProfile = () => { rebuilds += 1; };
  sandbox.get = () => ({ cachedProfile: true });
  sandbox.image = () => {};

  scene.drawCachedProfile(testTrench, profile);
  scene.drawCachedProfile(testTrench, profile);
  assert.equal(rebuilds, 1);
  assert.equal(scene.frameStats.profileRebuilds, 1);
  assert.equal(scene.frameStats.profileCacheHits, 1);

  testTrench.visualRevision += 1;
  scene.drawCachedProfile(testTrench, profile);
  assert.equal(rebuilds, 1, "a change outside the displayed profile reuses the panel");
  testTrench.depths[0][0] += 1;
  scene.drawCachedProfile(testTrench, profile);
  assert.equal(rebuilds, 2);
});

test("browser profile caching copies device pixels and reuses its backing surface", () => {
  const scene = manager();
  const profile = { x: 20.25, y: 30.5, width: 240, height: 180 };
  const testTrench = { id: "browser-profile-cache", rows: 1, depths: [[0]], artefacts: [], getDiscoveredLayers: () => [] };
  const sourceCanvas = { width: 1600, height: 1200 };
  const previousSourceCanvas = drawingContext.canvas;
  const previousPixelDensity = sandbox.pixelDensity;
  const previousDocument = sandbox.document;
  const cacheCanvases = [];
  const cacheDraws = [];
  sandbox.pixelDensity = () => 2;
  sandbox.document = {
    createElement() {
      const context = {
        setTransform() {},
        clearRect() {},
        drawImage(...args) { cacheDraws.push(args); }
      };
      const canvas = { width: 0, height: 0, getContext: () => context };
      cacheCanvases.push(canvas);
      return canvas;
    }
  };
  drawingContext.canvas = sourceCanvas;
  scene.layout = { isPortrait: false };
  scene.drawProfile = () => {};

  try {
    const bounds = scene.panelCacheBounds(profile);
    scene.drawCachedProfile(testTrench, profile);
    assert.equal(cacheCanvases.length, 1);
    assert.deepEqual(cacheDraws[0], [
      sourceCanvas,
      bounds.x * 2,
      bounds.y * 2,
      bounds.width * 2,
      bounds.height * 2,
      0,
      0,
      bounds.width * 2,
      bounds.height * 2
    ]);

    scene.drawCachedProfile(testTrench, profile);
    assert.equal(cacheCanvases.length, 1, "the same profile dimensions reuse the canvas");

    profile.width += 12;
    scene.drawCachedProfile(testTrench, profile);
    assert.equal(cacheCanvases.length, 2);
    assert.equal(cacheCanvases[0].width, 1, "a resized profile explicitly releases the old surface");
    assert.equal(cacheCanvases[0].height, 1);
  } finally {
    drawingContext.canvas = previousSourceCanvas;
    if (previousPixelDensity === undefined) delete sandbox.pixelDensity;
    else sandbox.pixelDensity = previousPixelDensity;
    if (previousDocument === undefined) delete sandbox.document;
    else sandbox.document = previousDocument;
  }
});

test("only changed centre-row columns rebuild geology while discoveries and visible quadrants refresh the profile", () => {
  const scene = manager();
  const soil = { id: "soil", colour: "#ac9770" }, bedrock = { id: "bedrock", colour: "#443322" };
  const layers = [soil];
  let quadrants = [0];
  const model = { id: "section", rows: 3, columns: 5, maxDepth: 4, artefacts: [],
    depths: [[0, 0, 0, 0, 0], [0, 2, 1, 0, 0], [0, 0, 0, 0, 0]],
    getStratumAt: (_x, _y, d) => d >= 4 ? bedrock : soil,
    getDiscoveredLayers: () => layers, artefactVisibleQuadrants: () => quadrants };
  const profile = { x: 5.25, y: 10.5, width: 40, height: 25 };
  const oldDoc = sandbox.document;
  const calls = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, clearRect() {}, setTransform() {},
    fillRect(...args) { calls.push(args); } };
  sandbox.document = { createElement: () => ({ getContext: () => ctx }) };
  scene.mutedColour = (colour) => colour;
  const draw = () => scene.drawProfileGeology(model, profile, 8, 5);
  const key = () => scene.profileCacheKey(model, profile);
  try {
    draw();
    const first = key();
    assert.equal(scene.frameStats.profileColumnsDrawn, 5);
    calls.length = 0;
    model.depths[0][0]++;
    draw();
    assert.equal(key(), first);
    assert.equal(calls.length, 0);
    layers.push(bedrock);
    assert.notEqual(key(), first);
    model.artefacts.push({ id: "find", centerX: 3, depth: 2, exposure: "partial" });
    const partial = key();
    quadrants = [0, 2];
    assert.notEqual(key(), partial);
    draw();
    assert.equal(calls.length, 0);
    model.depths[1][2] = 4;
    draw();
    assert.equal(scene.frameStats.profileColumnsDrawn, 6);
    assert.ok(calls.length > 0);
    assert.ok(calls.some(([, y]) => y === profile.y + 4 * 5), "bedrock is visible at full depth");
    const canvas = scene.profileGeology.canvas;
    scene.releaseProfile();
    assert.equal(canvas.width, 1);
  } finally {
    if (oldDoc === undefined) delete sandbox.document;
    else sandbox.document = oldDoc;
  }
});

test("terrain worker coalesces requests, closes stale bitmaps, and accepts only the desired key", () => {
  const scene = manager();
  const posted = [];
  scene.terrainWorker = { postMessage: (request) => posted.push(request) };
  scene.terrainPipeline.ensureTerrainWorker = () => scene.terrainWorker;
  let payloadBuilds = 0;
  scene.terrainPipeline.terrainWorkerPayload = (key) => {
    payloadBuilds += 1;
    return { key, jobId: ++scene.terrainWorkerSequence, requestedAt: 0 };
  };
  scene.terrainTimingNow = () => 20;
  const dummyTrench = {};
  const dummyGrid = {};
  scene.currentScene = "trench";
  scene.activeTrench = dummyTrench;
  scene.layout.grid = dummyGrid;
  scene.terrainPipeline.gridCacheKey = () => scene.terrainWorkerDesiredKey;

  assert.equal(scene.requestWorkerTerrain("first", dummyTrench, dummyGrid), true);
  assert.equal(scene.requestWorkerTerrain("second", dummyTrench, dummyGrid), true);
  assert.equal(posted.length, 1);
  assert.equal(scene.terrainWorkerPending.key, "second");
  assert.equal(payloadBuilds, 1, "pending requests remain lazy until dispatch");

  let staleClosed = 0;
  scene.handleTerrainWorkerMessage({
    type: "terrain-result",
    key: "first",
    bitmap: { close: () => { staleClosed += 1; } },
    timings: { total: 4 }
  });
  assert.equal(staleClosed, 1);
  assert.equal(posted.length, 2);
  assert.equal(payloadBuilds, 2);
  assert.equal(posted[1].key, "second");
  assert.equal(scene.terrainWorkerActive.key, "second");

  scene.handleTerrainWorkerMessage({
    type: "terrain-result",
    key: "second",
    bitmap: { close() {} },
    timings: { total: 5 },
    stats: { junctionsVisited: 441 }
  });
  assert.equal(scene.terrainWorkerResult.key, "second");
  assert.equal(scene.terrainStats.junctionsVisited, 441);
});

test("a worker result arriving after leaving the trench is closed as stale", () => {
  const scene = manager();
  let bitmapCloses = 0;
  let frameRequests = 0;
  scene.currentScene = "site";
  scene.terrainWorkerDesiredKey = "departed-trench";
  scene.terrainWorkerActive = { key: "departed-trench", requestedAt: 0 };
  scene.requestFrame = () => { frameRequests += 1; };

  scene.handleTerrainWorkerMessage({
    type: "terrain-result",
    key: "departed-trench",
    bitmap: { close: () => { bitmapCloses += 1; } },
    timings: { total: 4 }
  });

  assert.equal(bitmapCloses, 1);
  assert.equal(scene.terrainWorkerResult, null);
  assert.equal(scene.terrainStats.workerStaleResults, 1);
  assert.equal(frameRequests, 0);
});

test("requesting a newer terrain key closes an unpresented older worker bitmap", () => {
  const scene = manager();
  let closes = 0;
  scene.terrainWorkerResult = {
    key: "old-terrain",
    bitmap: { close: () => { closes += 1; } }
  };
  scene.terrainWorker = { postMessage() {} };
  scene.ensureTerrainWorker = () => scene.terrainWorker;
  scene.terrainWorkerPayload = (key) => ({ key, type: "render-terrain", requestedAt: 0 });

  scene.requestWorkerTerrain("new-terrain", {}, {});

  assert.equal(closes, 1);
  assert.equal(scene.terrainWorkerResult, null);
  assert.equal(scene.terrainStats.workerStaleResults, 1);
});

test("a terrain worker failure disables the worker once and selects synchronous fallback", () => {
  const scene = manager();
  let terminated = 0;
  let closed = 0;
  scene.terrainWorker = { terminate: () => { terminated += 1; } };
  scene.terrainWorkerActive = { key: "active" };
  scene.terrainWorkerPending = { key: "pending" };
  scene.terrainWorkerResult = { bitmap: { close: () => { closed += 1; } } };

  scene.handleTerrainWorkerMessage({ type: "terrain-error", key: "active", message: "unsupported" });
  assert.equal(scene.terrainWorkerDisabled, true);
  assert.equal(scene.terrainWorker, null);
  assert.equal(scene.terrainWorkerActive, null);
  assert.equal(scene.terrainWorkerPending, null);
  assert.equal(scene.terrainWorkerResult, null);
  assert.equal(scene.terrainStats.workerFallbacks, 1);
  assert.equal(terminated, 1);
  assert.equal(closed, 1);

  scene.disableTerrainWorker();
  assert.equal(scene.terrainStats.workerFallbacks, 1, "repeat error events do not double-count fallback");
});

test("worker-backed Full rendering creates one cold Lite preview when no compatible terrain exists", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = { id: "worker-preview", visualRevision: 3 };
  scene.requestWorkerTerrain = () => true;
  const calls = [];
  scene.terrainPipeline.renderLocalGrid = (_, __, key, compatibilityKey, quality) => {
    calls.push({ key, quality });
    scene.gridCache = { key, compatibilityKey, bitmap: {} };
  };
  scene.drawGridCache = () => {};
  scene.drawExcavationGrid(testTrench, testGrid);
  scene.drawExcavationGrid(testTrench, testGrid);
  assert.equal(calls.length, 1);
  assert.match(calls[0].key, /^cold-preview:/);
  assert.equal(calls[0].quality, "lite");
});

test("worker-backed Full rendering retains compatible terrain instead of repainting a Lite preview", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = {
    id: "worker-retained",
    rows: 20,
    columns: 20,
    terrainRevision: 4,
    artefacts: []
  };
  scene.gridCache = {
    key: "older-full-key",
    compatibilityKey: scene.gridCacheCompatibilityKey(testTrench, testGrid),
    quality: "full",
    bitmap: {}
  };
  scene.requestWorkerTerrain = () => true;
  scene.terrainPipeline.renderLocalGrid = () => { throw new Error("compatible terrain should suppress the Lite preview"); };
  let cacheDraws = 0;
  scene.drawGridCache = () => { cacheDraws += 1; };

  scene.drawExcavationGrid(testTrench, testGrid);
  assert.equal(cacheDraws, 1);
  assert.equal(scene.gridCache.key, "older-full-key");
  assert.equal(scene.gridCache.quality, "full");
});

test("live depth and artefact overlays are redrawn above retained terrain", () => {
  const scene = manager();
  const testGrid = { x: 10, y: 20, width: 200, height: 200, cellSize: 10 };
  const testTrench = {
    id: "worker-live-overlays",
    rows: 20,
    columns: 20,
    terrainRevision: 1,
    artefacts: []
  };
  scene.gridCache = {
    key: "older",
    compatibilityKey: scene.gridCacheCompatibilityKey(testTrench, testGrid),
    bitmap: {}
  };
  scene.requestWorkerTerrain = () => true;
  scene.drawGridCache = () => {};
  let overlays = 0;
  scene.drawExcavationGridOverlays = () => { overlays += 1; };

  scene.drawExcavationGrid(testTrench, testGrid);
  scene.showDepthDebug = true;
  scene.drawExcavationGrid(testTrench, testGrid);
  assert.equal(overlays, 2);
});

test("live excavation overlays do not redraw the cached static grid border", () => {
  const scene = manager();
  let borderDraws = 0;
  scene.showDepthDebug = false;
  scene.drawExcavationGridBorder = () => { borderDraws += 1; };

  scene.drawExcavationGridOverlays({ artefacts: [] }, grid());

  assert.equal(borderDraws, 0);
});

test("the worker and main thread share the authoritative terrain geometry module", () => {
  assert.match(indexSource, /src\/game\/TerrainGraphics\.js/);
  assert.match(terrainWorkerSource, /importScripts\("\.\/TerrainGraphics\.js"\)/);
  assert.doesNotMatch(terrainWorkerSource, /SceneManager\.js/);
  assert.match(terrainWorkerSource, /transferToImageBitmap/);
  assert.match(terrainWorkerSource, /let terrainCanvas = null/);
  assert.match(terrainWorkerSource, /terrainSurface\(request\.pixelWidth, request\.pixelHeight\)/);
  assert.equal(SceneManager.prototype.buildLocalJunctionDescriptors,
    sandbox.window.TerrainGraphics.TerrainEngine.prototype.buildLocalJunctionDescriptors);
  assert.match(terrainGraphicsSource, /buildLocalJunctionDescriptors/);
  assert.match(terrainGraphicsSource, /collectPixelSnappedSurfacePatches/);
  assert.match(terrainGraphicsSource, /drawPixelSnappedSurfacePatches/);
  assert.match(terrainGraphicsSource, /collectAmbientOcclusion/);
});

test("the terrain worker starts without importing or evaluating SceneManager", () => {
  const importedScripts = [];
  const workerGlobal = {};
  const workerSandbox = {
    self: workerGlobal,
    OffscreenCanvas: class OffscreenCanvas {},
    importScripts(...scripts) {
      importedScripts.push(...scripts);
      workerGlobal.TerrainGraphics = {
        createEngine: () => ({ workerOnly: true }),
        render: () => ({ timings: {}, stats: {} })
      };
    }
  };

  assert.doesNotMatch(terrainWorkerSource, /SceneManager/);
  assert.doesNotThrow(() => vm.runInNewContext(terrainWorkerSource, workerSandbox));
  assert.deepEqual(importedScripts, ["./TerrainGraphics.js"]);
  assert.equal(typeof workerGlobal.onmessage, "function");
  assert.equal("SceneManager" in workerGlobal, false);
});

test("High keeps the exact worker bitmap until a replacement or scene exit", () => {
  const m = manager();
  m.performanceMode = "high";
  m.display = { gameDensity: 1.25 };
  const model = m.activeTrench = { id: "retained", terrainRevision: 0, artefacts: [] };
  const layout = grid();
  let closed = 0;
  const seen = [];
  m.terrainPipeline.renderWorkerExcavationGrid = (_, __, result) => seen.push(result.bitmap);
  const publish = () => {
    const bitmap = { width: 250, height: 250, close() { closed++; } };
    m.terrainWorkerResult = { bitmap, key: m.gridCacheKey(model, layout) };
    m.drawExcavationGrid(model, layout);
    assert.equal(m.terrainWorkerResult, null);
    assert.equal(m.gridCache.bitmap, bitmap);
  };
  publish();
  m.drawExcavationGrid(model, { ...layout, x: 10 });
  assert.equal(seen[0], seen[1]);
  assert.equal(closed, 0);
  model.terrainRevision++;
  publish();
  assert.equal(closed, 1);
  assert.equal(m.effectStats.allocatedCanvasPixels, 250 * 250);
  m.trenchScene.leave();
  assert.equal(closed, 2);
  assert.equal(m.gridCache, null);
});

test("worker and local terrain share fractional dimensions and High never uses a cold Lite frame", () => {
  const m = manager();
  const g = grid(10.25);
  const t = { id: "sizes", rows: 20, columns: 20, artefacts: [] };
  m.terrainLayers = () => [];
  m.buildVisibleSurfaceField = () => [];
  const previous = sandbox.document;
  sandbox.document = { createElement: () => ({ getContext() {} }) };
  try {
    for (const [mode, density] of [["lite", 1], ["full", 2 / 3], ["high", 2.56]]) {
      m.performanceMode = mode;
      m.display = { gameDensity: density };
      const request = m.terrainWorkerPayload("test", t, g);
      const cache = m.ensureGridCacheSurface(g);
      assert.equal(request.pixelWidth, Math.ceil(205 * density));
      assert.equal(cache.bitmap.width, request.pixelWidth);
      assert.equal(cache.bitmap.height, request.pixelHeight);
    }
    let quality;
    m.terrainPipeline.renderLocalGrid = (_, __, key, compatibility, forced) => {
      assert.equal(key, m.gridCacheKey(t, g));
      quality = forced ?? m.performanceMode;
    };
    m.requestWorkerTerrain = () => assert.fail("cold High must not show Lite");
    m.drawExcavationGrid(t, g);
    assert.equal(quality, "high");
  } finally {
    sandbox.document = previous;
  }
});

test("a calibration worker that fails to send falls back without failing game boot", () => {
  const scene = manager();
  scene.requestFrame = () => {};
  let terminated = false;
  scene.terrainWorker = {
    postMessage() { throw Error("worker unavailable"); },
    terminate() { terminated = true; }
  };
  scene.dispatchTerrainWorkerRequest({ type: "render-terrain", pixelWidth: 640, pixelHeight: 640 });
  assert.equal(terminated, true);
  assert.equal(scene.terrainWorkerActive, null);
  assert.equal(scene.terrainWorkerDisabled, true);
  assert.equal(scene.terrainStats.workerFallbacks, 1);
});
