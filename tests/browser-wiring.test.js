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

test("scene controllers expose one consistent lifecycle and pointer contract", () => {
  const scene = manager();
  const contract = [
    "enter", "leave", "draw", "handleResize",
    "pointerStart", "pointerMove", "pointerEnd", "pointerCancel", "cursorPresentation"
  ];
  for (const controller of [scene.trenchScene, scene.cleaningScene]) {
    contract.forEach((method) => assert.equal(typeof controller[method], "function", `${controller.constructor.name}.${method}`));
  }
  assert.equal(scene.trenchScene.terrainPipeline, scene.terrainPipeline);
  assert.equal(scene.trenchScene.brushParticles, scene.brushParticles);
  assert.equal(scene.cleaningScene.cleaningDirtParticles, scene.cleaningDirtParticles);
});

test("scene controllers route lifecycle and pointer behavior through a real coordinator", () => {
  const scene = manager();
  const calls = [];
  const methods = {
    selectTrench: (...args) => calls.push(["trench-enter", ...args]),
    drawTrench: () => calls.push(["trench-draw"]),
    trenchPointerStart: (...args) => calls.push(["trench-start", ...args]),
    trenchPointerMove: (...args) => calls.push(["trench-move", ...args]),
    trenchPointerEnd: (...args) => calls.push(["trench-end", ...args]),
    trenchPointerCancel: (...args) => calls.push(["trench-cancel", ...args]),
    enterCleaningLab: () => calls.push(["cleaning-enter"]),
    drawCleaning: () => calls.push(["cleaning-draw"]),
    cleaningPointerStart: (...args) => calls.push(["cleaning-start", ...args]),
    cleaningPointerMove: (...args) => calls.push(["cleaning-move", ...args]),
    cleaningPointerEnd: (...args) => calls.push(["cleaning-end", ...args])
  };
  Object.assign(scene, methods);

  const trench = { id: "controller-contract" };
  scene.trenchScene.enter(trench);
  scene.trenchScene.draw();
  scene.trenchScene.pointerStart(1, 2, "mouse");
  scene.trenchScene.pointerMove(3, 4, "touch");
  scene.trenchScene.pointerEnd(5, 6, "mouse");
  scene.trenchScene.pointerCancel(7, 8, "touch");
  scene.cleaningScene.enter();
  scene.cleaningScene.draw();
  scene.cleaningScene.pointerStart(9, 10);
  scene.cleaningScene.pointerMove(11, 12);
  scene.cleaningScene.pointerEnd(13, 14);

  assert.deepEqual(calls, [
    ["trench-enter", trench],
    ["trench-draw"],
    ["trench-start", 1, 2, "mouse"],
    ["trench-move", 3, 4, "touch"],
    ["trench-end", 5, 6, "mouse"],
    ["trench-cancel", 7, 8, "touch"],
    ["cleaning-enter"],
    ["cleaning-draw"],
    ["cleaning-start", 9, 10],
    ["cleaning-move", 11, 12],
    ["cleaning-end", 13, 14]
  ]);

  scene.profileCache = { canvas: { width: 20, height: 20 } };
  scene.collectionFlights.push({});
  scene.brushParticles.push({});
  scene.depositedClumps.push({});
  scene.trenchScene.handleResize();
  assert.equal(scene.profileCache, null);
  assert.equal(scene.collectionFlights.length, 0);
  assert.equal(scene.brushParticles.length, 0);
  assert.equal(scene.depositedClumps.length, 0);

  scene.cleaningInventorySortChooserOpen = true;
  scene.cleaningWaterDrops.push({});
  scene.cleaningRipples.push({});
  scene.cleaningDirtParticles.push({});
  scene.cleaningScene.handleResize();
  assert.equal(scene.cleaningInventorySortChooserOpen, false);
  assert.equal(scene.cleaningWaterDrops.length, 0);
  assert.equal(scene.cleaningRipples.length, 0);
  assert.equal(scene.cleaningDirtParticles.length, 0);
});

test("canvas pointers convert to floating-point cell-centre coordinates", () => {
  const scene = manager();
  scene.layout.grid = { x: 100, y: 50, width: 200, height: 200, cellSize: 10 };

  const cellCentre = scene.toolCenterAt(105, 55);
  const junction = scene.toolCenterAt(110, 60);
  assert.equal(cellCentre.x, 0);
  assert.equal(cellCentre.y, 0);
  assert.equal(junction.x, 0.5);
  assert.equal(junction.y, 0.5);
});

test("pointer and effect redraw requests share one animation-frame gate", () => {
  const scene = manager();
  const callbacks = [];
  let redraws = 0;
  sandbox.requestAnimationFrame = (callback) => {
    callbacks.push(callback);
    return callbacks.length;
  };
  sandbox.redraw = () => { redraws += 1; };

  for (let index = 0; index < 100; index += 1) scene.pointerHover(index, index + 1);
  scene.scheduleEffectFrame();
  assert.equal(callbacks.length, 1);
  assert.equal(redraws, 0);
  assert.equal(scene.pointer.x, 99);
  assert.equal(scene.pointer.y, 100);
  callbacks.shift()();
  assert.equal(redraws, 1);
  assert.equal(scene.frameStats.requests, 101);
  assert.equal(scene.frameStats.coalesced, 100);

  delete sandbox.requestAnimationFrame;
  sandbox.redraw = () => {};
});

test("a direct draw consumes a queued frame instead of presenting a duplicate redraw", () => {
  const scene = manager();
  const callbacks = new Map();
  let nextFrameId = 0;
  let redraws = 0;
  sandbox.requestAnimationFrame = (callback) => {
    nextFrameId += 1;
    callbacks.set(nextFrameId, callback);
    return nextFrameId;
  };
  sandbox.cancelAnimationFrame = (frameId) => {
    callbacks.delete(frameId);
  };
  sandbox.redraw = () => { redraws += 1; };
  scene.renderer.drawBackground = () => {};
  scene.drawSiteMap = () => {};
  scene.drawDebugMenu = () => {};
  scene.drawCustomPointer = () => {};

  scene.requestFrame();
  assert.equal(scene.frameRequestPending, true);
  assert.equal(callbacks.size, 1);

  scene.draw();
  assert.equal(scene.frameRequestPending, false);

  [...callbacks.values()].forEach((callback) => callback());
  assert.equal(redraws, 0);

  delete sandbox.requestAnimationFrame;
  delete sandbox.cancelAnimationFrame;
  sandbox.redraw = () => {};
});

test("coalesced brush movement processes every input segment before one visual frame", () => {
  const scene = manager();
  const callbacks = [];
  const samples = [];
  sandbox.requestAnimationFrame = (callback) => { callbacks.push(callback); };
  scene.currentScene = "trench";
  scene.pointer = { x: 0, y: 0, source: "mouse", pressed: true };
  scene.pointerAction = { type: "brush" };
  scene.advanceBrushPath = (x, y) => {
    samples.push([x, y]);
    scene.requestFrame();
  };

  for (let index = 0; index < 20; index += 1) scene.pointerMove(index, index * 2, "mouse");
  assert.equal(samples.length, 20);
  assert.equal(callbacks.length, 1);

  delete sandbox.requestAnimationFrame;
});

function displayHarness() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../data/game-config.js"), "utf8"), context);
  vm.runInContext(mainSource, context);
  return context;
}

test("Medium isolates the compact and desktop terrain budgets from the interface", () => {
  const { window, displaySettings } = displayHarness();
  window.devicePixelRatio = 3;
  const phone = displaySettings({ width: 375, height: 667 }, "full");
  assert.equal(phone.gameDensity, 2);
  assert.equal(phone.density, 3);
  assert.equal(displaySettings({ width: 560, height: 747 }, "full").gameDensity, 1);
  window.devicePixelRatio = 1;
  const desktop = displaySettings({ width: 1920, height: 1080 }, "full");
  assert.equal(desktop.gameDensity, 2 / 3);
  assert.equal(desktop.density, 1);
  window.devicePixelRatio = 1.25;
  assert.equal(displaySettings({ width: 960, height: 540 }, "full").density, 1.25);
});

test("High scales both orientations to 960 pixels and caps large screens before allocation", () => {
  const { window, displaySettings } = displayHarness();
  window.devicePixelRatio = 2;
  for (const [width, height] of [[375,667], [667,375], [2560,1440], [5120,2160], [1920,1080]]) {
    const { density, gameDensity } = displaySettings({ width, height }, "high");
    assert.equal(density, gameDensity);
    const pixels = [width, height].map(value => Math.floor(value * density));
    assert.ok(pixels[0] * pixels[1] <= 3840 * 2160);
    if (width === 375 || height === 375) assert.deepEqual(pixels.sort((a,b) => a-b), [960,1708]);
    else assert.ok(pixels[0] * pixels[1] > 8280000);
  }
});

test("the page reserves its canvas and exposes progressive boot and failure states", () => {
  assert.match(indexSource, /class="canvas-skeleton"/);
  assert.match(indexSource, /id="game-loading-progress"/);
  assert.match(indexSource, /GameBoot\.resourceLoaded\(\)/);
  assert.match(indexSource, /GameBoot\.resourceFailed/);
  assert.match(indexSource, /loader\.remove\(\)/);
  assert.match(indexSource, /querySelectorAll\("#p5_loading"\)/);
  assert.equal((indexSource.match(/<script defer/g) || []).length, 24);
  assert.match(indexSource, /window\.GameBoot\s*=\s*\{[\s\S]*?total:\s*24,/);
  assert.match(indexSource, /GameConfigValidator\.js[\s\S]*ArtefactCatalogue\.js[\s\S]*TrenchModel\.js/);
  assert.match(indexSource, /ArtefactRenderer\.js[\s\S]*Renderer\.js/);
  assert.match(indexSource, /TerrainGraphics\.js[\s\S]*TerrainPipeline\.js/);
  assert.match(indexSource, /CleaningScene\.js[\s\S]*TrenchScene\.js[\s\S]*SceneManager\.js[\s\S]*main\.js/);
  assert.match(mainSource, /GameConfigValidator\.validate\(window\.GameConfig/);
  assert.match(mainSource, /visualRegistry:\s*window\.ArtefactRenderer\.visualRegistry\(\)/);
  assert.doesNotMatch(stylesSource, /aspect-ratio:|max-width:\s*min\(1280px/);
  assert.match(indexSource, /id="screen-toggle"/);
  assert.match(indexSource, /rel="manifest"/);
  assert.match(stylesSource, /env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(indexSource, /A portable excavation and artefact-care prototype/);
  assert.doesNotMatch(indexSource, /<header class="hero">/);
  assert.match(stylesSource, /100dvh/);
});

test("the worker reports the exact rounded backing-surface dimensions", () => {
  assert.match(terrainWorkerSource, /sourcePixelWidth:\s*request\.pixelWidth/);
  assert.match(terrainWorkerSource, /sourcePixelHeight:\s*request\.pixelHeight/);
  assert.doesNotMatch(terrainWorkerSource, /sourcePixelWidth:\s*request\.width\s*\*\s*request\.density/);
});

test("configured clump motion decays at thirty cell units per second squared", () => {
  const jsConfigSource = fs.readFileSync(path.join(__dirname, "../data/game-config.js"), "utf8");
  assert.match(jsConfigSource, /clumpDecelerationCellsPerSecondSquared:\s*30/);
  assert.match(trenchSceneSource, /clumpDecelerationCellsPerSecondSquared \|\| 30/);
  assert.match(jsConfigSource, /brushParticleLimitFull:\s*384/);
  assert.match(jsConfigSource, /brushParticleLimitLite:\s*128/);
});

test("fullscreen follows browser exit, offers iPhone instructions and hides in standalone mode", async () => {
  const harness = displayHarness();
  const listeners = {};
  const attrs = {};
  const standalone = { matches: false, addEventListener(_, fn) { listeners.standalone = fn; } };
  const button = { setAttribute(k, v) { attrs[k] = v; }, addEventListener(_, fn) { listeners.click = fn; } };
  const help = { shown: 0, showModal() { this.shown++; } };
  const shell = { requestFullscreen() { harness.document.fullscreenElement = shell; } };
  const elements = { "game-shell": shell, "screen-toggle": button, "screen-help": help, "screen-instructions": {} };
  harness.window.matchMedia = () => standalone;
  harness.navigator = { userAgent: "Desktop" };
  harness.document = {
    fullscreenEnabled: true,
    getElementById: key => elements[key],
    addEventListener(name, fn) { listeners[name] = fn; },
    exitFullscreen() { this.fullscreenElement = null; }
  };
  harness.installFullscreen();
  assert.equal(attrs["aria-label"], "Enter fullscreen");
  await listeners.click();
  assert.equal(attrs["aria-label"], "Exit fullscreen");
  assert.equal(attrs["aria-pressed"], "true");
  await listeners.click();
  assert.equal(harness.document.fullscreenElement, null);
  await listeners.click();
  harness.document.exitFullscreen();
  listeners.fullscreenchange();
  assert.equal(attrs["aria-pressed"], "false");
  shell.requestFullscreen = () => Promise.reject(Error("blocked"));
  await listeners.click();
  assert.equal(help.shown, 1);
  harness.navigator.userAgent = "iPhone";
  harness.document.fullscreenEnabled = false;
  harness.installFullscreen();
  assert.equal(attrs["aria-label"], "Add to Home Screen");
  await listeners.click();
  assert.equal(help.shown, 2);
  assert.match(elements["screen-instructions"].textContent, /separate session/);
  standalone.matches = true;
  listeners.standalone();
  assert.equal(button.hidden, true);
});

test("resize coalesces observer events, ignores unchanged bounds and uses visible pointer coordinates", () => {
  const ctx = displayHarness();
  const area = { clientWidth: 375, clientHeight: 667 };
  const frames = [];
  let resized = 0, scheduled = 0;
  ctx.document = { getElementById: () => area };
  ctx.window.devicePixelRatio = 2;
  ctx.width = ctx.height = 1;
  let density = 1;
  ctx.pixelDensity = value => { if (value) density = value; return density; };
  ctx.resizeCanvas = (w, h) => { ctx.width = w; ctx.height = h; };
  ctx.requestAnimationFrame = fn => frames.push(fn);
  ctx.game = {
    handleResize() { resized++; },
    siteScene: { sceneChanged() {} },
    requestFrame() { scheduled++; }
  };
  vm.runInContext('sceneManager = game; applyDisplay(game, "high")', ctx);
  ctx.windowResized();
  frames.shift()();
  assert.equal(resized, 0);
  area.clientWidth = 240;
  area.clientHeight = 320;
  for (let i = 0; i < 8; i++) ctx.windowResized();
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(resized, 1);
  assert.equal(scheduled, 1);
  const canvas = { getBoundingClientRect: () => ({ left: 5, top: 8, width: 240, height: 320 }) };
  const point = ctx.canvasPointFromEvent(canvas, { clientX: 125, clientY: 168 });
  assert.deepEqual({ ...point }, { x: ctx.width / 2, y: ctx.height / 2 });
});

test("High keeps the shorter side at the minimum even with fractional p5 truncation", () => {
  const { displaySettings } = displayHarness();
  for (let w = 320; w < 960; w++) {
    const { density } = displaySettings({ width: w, height: w * 2 }, "high");
    assert.equal(Math.floor(w * density), 960);
  }
  const panorama = displaySettings({ width: 10000, height: 500 }, "high");
  assert.ok(Math.floor(panorama.density * 10000) * Math.floor(panorama.density * 500) <= 3840 * 2160);
});

test("the three-column lab and side guidance leave room for a find and square digging cells", () => {
  const m = manager();
  m.activeTrench = { rows: 20, columns: 20 };
  try {
    for (const h of [300, 375]) {
      sandbox.width = 667;
      sandbox.height = h;
      const { grid, profile, sideHeader } = m.trenchLayout();
      assert.ok(sideHeader);
      assert.ok(grid.width > h - 80);
      assert.equal(grid.width, grid.height);
      assert.ok(grid.x + grid.width < profile.x);
      const lab = m.layout = m.cleaningLayout();
      assert.ok(lab.columns);
      assert.ok(lab.inventory.x + lab.inventory.width < lab.bucket.x);
      assert.ok(lab.bucket.x + lab.bucket.width < lab.mat.x);
      assert.ok(lab.matSurface.height >= m.cleaningItemSize() + 24);
      assert.ok(lab.matSurface.y + lab.matSurface.height < h);
      assert.ok(lab.flipButton.x + lab.flipButton.width < lab.mat.x + lab.mat.width);
    }
  } finally {
    delete sandbox.width;
    delete sandbox.height;
  }
});

test("rotation restores a dragged find and cancels a shovel without dropping anything", () => {
  const m = manager();
  const artefact = { cleaning: { location: "dragging" } };
  m.currentScene = "cleaning";
  m.pointerAction = { type: "cleaning-item", artefact, originLocation: "mat" };
  m.handleResize();
  assert.equal(artefact.cleaning.location, "mat");
  assert.equal(m.pointerAction, null);
  m.currentScene = "trench";
  m.tool = "scoop";
  m.activeTrench = { scoop() { assert.fail("unexpected scoop"); } };
  m.pointerAction = { type: "scoop" };
  m.handleResize();
  assert.equal(m.pointerAction, null);
  assert.equal(m.tool, "scoop");
});
