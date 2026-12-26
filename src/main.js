let sceneManager;
let firstFramePresented = false;
let canvasResizeObserver = null;
let densityQuery = null;
let resizeFrame = null;
let calibrating = false;
let calibrationController = null;
let calibrationSize;
let disposed = false;

function getCanvasSize() {
  const area = document.getElementById("game-area");
  const cssWidth = area.clientWidth || window.innerWidth;
  const cssHeight = area.clientHeight || window.innerHeight;
  // Keep a usable logical workbench even in a very small split-screen view.
  const landscape = cssWidth / cssHeight >= 1.45;
  const scale = landscape ? Math.max(1, 510 / cssWidth, 300 / cssHeight)
    : Math.max(1, 320 / cssWidth, 440 / cssHeight);
  return { width: Math.round(cssWidth * scale), height: Math.round(cssHeight * scale), cssWidth, cssHeight };
}

function displaySettings(size, mode) {
  const config = window.GameConfig.canvas;
  const { width, height, cssWidth = width, cssHeight = height } = size;
  const area = width * height;
  const native = (window.devicePixelRatio || 1) * cssWidth / width;
  const cap = Math.sqrt(config.maxDisplayPixels / area);
  const compact = cssWidth <= config.compactBreakpoint;
  const phone = Math.min(native, config.compactPixelDensity);
  const standard = compact && area * phone * phone <= config.maxCompactCanvasPixels
    ? phone : Math.min(cssWidth / width, Math.sqrt(config.desktopGamePixels / area));
  const high = Math.max(native, config.highMinimumEdge / Math.min(width, height));
  const target = mode === "high" ? high : mode === "lite" ? standard : native;
  // p5 truncates canvas dimensions. Choose a common scale that gives both
  // rounded dimensions without stretching either axis or exceeding the cap.
  const rounded = (edge) => {
    const pixels = Math.round(edge * target);
    const ratio = pixels / edge;
    return edge * ratio < pixels ? ratio * (1 + Number.EPSILON) : ratio;
  };
  const density = Math.min(cap, Math.max(rounded(width), rounded(height)));
  return { ...size, mode, density, gameDensity: mode === "full" ? Math.min(density, standard) : density };
}

function applyDisplay(manager, mode) {
  const next = displaySettings(getCanvasSize(), mode);
  next.screenInset = document.getElementById("screen-toggle").hidden ? 0 : Math.ceil(44 * next.width / next.cssWidth);
  const previous = manager.display;
  if (previous && Object.keys(next).every((key) => previous[key] === next[key])) return false;
  manager.performanceMode = mode;
  manager.display = next;
  if (pixelDensity() !== next.density) {
    // pixelDensity also resizes the old surface. Avoid allocating a portrait
    // density on a previous, potentially enormous desktop canvas.
    if (width !== 1 || height !== 1) resizeCanvas(1, 1, true);
    pixelDensity(next.density);
  }
  if (width !== next.width || height !== next.height) resizeCanvas(next.width, next.height, true);
  if (previous) {
    manager.handleResize();
    manager.telemetryPanel?.boundary(previous.mode === mode ? "resize" : "quality");
  }
  return true;
}

function watchDisplayDensity() {
  densityQuery?.removeEventListener("change", displayDensityChanged);
  densityQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  densityQuery?.addEventListener("change", displayDensityChanged);
}

function displayDensityChanged() {
  watchDisplayDensity();
  windowResized();
}

function installFullscreen() {
  const shell = document.getElementById("game-shell");
  const button = document.getElementById("screen-toggle");
  const help = document.getElementById("screen-help");
  const standalone = window.matchMedia("(display-mode: standalone)");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const supported = document.fullscreenEnabled && shell.requestFullscreen;
  const active = () => document.fullscreenElement === shell;
  const sync = () => {
    button.hidden = standalone.matches || navigator.standalone || (!supported && !ios);
    const label = active() ? "Exit fullscreen" : supported ? "Enter fullscreen" : "Add to Home Screen";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(active()));
    windowResized();
  };
  if (ios) document.getElementById("screen-instructions").textContent =
    "In Safari, tap Share, then Add to Home Screen. Open Dig Site from your Home Screen before starting a dig. It opens a separate session. Your current dig stays in this tab.";
  button.addEventListener("click", async () => {
    try {
      if (active()) await document.exitFullscreen();
      else if (supported) await shell.requestFullscreen();
      else help.showModal();
    } catch {
      if (!active()) help.showModal();
    }
    sync();
  });
  document.addEventListener("fullscreenchange", sync);
  standalone.addEventListener("change", sync);
  sync();
}

function startGame(mode, report) {
  if (disposed) return;
  sceneManager = new window.SceneManager(window.GameConfig);
  window.sceneManager = sceneManager;
  sceneManager.calibration = report;
  applyDisplay(sceneManager, mode);
  sceneManager.changeQuality = (quality) => {
    applyDisplay(sceneManager, quality);
    window.GraphicsCalibration.save(quality, "manual");
  };
  sceneManager.telemetryPanel = new window.TelemetryPanel(sceneManager);
  sceneManager.previewBootTracking = true;
  window.GameBoot?.resourceLoaded();
  calibrating = false;
  sceneManager.siteScene.prepare();
  redraw();
}

function setup() {
  try {
    window.GameConfigValidator.validate(window.GameConfig, {
      visualRegistry: window.ArtefactRenderer.visualRegistry()
    });
  } catch (error) {
    window.GameBoot?.resourceFailed("Game configuration");
    throw error;
  }
  const saved = window.GraphicsCalibration.read();
  const canvas = createCanvas(1, 1);
  canvas.parent("game-area");
  canvas.elt.setAttribute("aria-label", "Archaeology excavation and artefact cleaning game");
  noLoop();
  window.GameBoot?.addResources(1 + window.GameConfig.trenches.length);
  installFullscreen();
  if (typeof ResizeObserver === "function") {
    canvasResizeObserver = new ResizeObserver(windowResized);
    canvasResizeObserver.observe(document.getElementById("game-area"));
  }
  watchDisplayDensity();
  window.addEventListener("pagehide", (event) => {
    calibrationController?.abort();
    if (event.persisted) return;
    disposed = true;
    canvasResizeObserver?.disconnect();
    densityQuery?.removeEventListener("change", displayDensityChanged);
    sceneManager?.releaseInventory();
    sceneManager?.releaseProfile();
    sceneManager?.siteScene.dispose();
    sceneManager?.terrainPipeline.dispose();
  });
  installCanvasPointerEvents(canvas.elt);
  if (saved) {
    startGame(saved.mode, saved);
    return;
  }
  calibrating = true;
  calibrationSize = { ...getCanvasSize(), dpr: window.devicePixelRatio };
  document.getElementById("game-loading-status").textContent = "Checking graphics quality…";
  calibrationController = new AbortController();
  window.GraphicsCalibration.run(applyDisplay, calibrationController.signal).then((report) => {
    if (disposed) return;
    const override = window.GraphicsCalibration.read();
    if (override?.source === "manual") return startGame(override.mode, override);
    if (report.reliable) window.GraphicsCalibration.save(report.mode, "automatic");
    startGame(report.mode, report);
  });
}

function canvasPointFromEvent(canvas, event) {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - bounds.left) * width / Math.max(1, bounds.width),
    y: (event.clientY - bounds.top) * height / Math.max(1, bounds.height)
  };
}

function installCanvasPointerEvents(canvas) {
  let capturedPointerId = null;
  const sourceFor = (event) => event.pointerType === "mouse" ? "mouse" : "touch";

  canvas.addEventListener("pointerdown", (event) => {
    if (!firstFramePresented || capturedPointerId !== null) return;
    if (event.button !== undefined && event.button !== 0) return;
    sceneManager.telemetry?.inputStart(event);
    const point = canvasPointFromEvent(canvas, event);
    capturedPointerId = event.pointerId;
    canvas.setPointerCapture?.(event.pointerId);
    sceneManager.pointerStart(point.x, point.y, sourceFor(event));
    sceneManager.telemetry?.inputEnd("down");
    event.preventDefault();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!firstFramePresented || (capturedPointerId !== event.pointerId && event.pointerType !== "mouse")) return;
    sceneManager.telemetry?.inputStart(event);
    const point = canvasPointFromEvent(canvas, event);
    if (capturedPointerId === event.pointerId) {
      sceneManager.pointerMove(point.x, point.y, sourceFor(event));
    } else if (event.pointerType === "mouse") {
      sceneManager.pointerHover(point.x, point.y);
    }
    sceneManager.telemetry?.inputEnd("move");
    event.preventDefault();
  });

  const finishPointer = (event, cancelled = false) => {
    if (capturedPointerId !== event.pointerId) return;
    sceneManager.telemetry?.inputStart(event);
    const point = canvasPointFromEvent(canvas, event);
    if (cancelled) sceneManager.pointerCancel(point.x, point.y, sourceFor(event));
    else sceneManager.pointerEnd(point.x, point.y, sourceFor(event));
    capturedPointerId = null;
    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    sceneManager.telemetry?.inputEnd(cancelled ? "cancel" : "up");
    event.preventDefault();
  };

  canvas.addEventListener("pointerup", (event) => finishPointer(event));
  canvas.addEventListener("pointercancel", (event) => finishPointer(event, true));
  // WebKit can retarget pointerup to a newly opened modal. The canvas
  // must relinquish that touch before the next tool press.
  canvas.addEventListener("lostpointercapture", (event) => finishPointer(event, true));
  canvas.addEventListener("pointerleave", () => {
    if (firstFramePresented && capturedPointerId === null) sceneManager.pointerLeave();
  });
}

function draw() {
  if (!sceneManager || calibrating) return;
  sceneManager.draw();
  if (!firstFramePresented && sceneManager.siteScene.isReady()) {
    firstFramePresented = true;
    window.GameBoot?.markReady();
  }
}

function windowResized() {
  if (calibrating) {
    const size = getCanvasSize();
    if (size.cssWidth !== calibrationSize.cssWidth || size.cssHeight !== calibrationSize.cssHeight ||
        window.devicePixelRatio !== calibrationSize.dpr) calibrationController.abort();
    return;
  }
  if (!sceneManager || resizeFrame !== null || disposed) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = null;
    if (!applyDisplay(sceneManager, sceneManager.performanceMode)) return;
    sceneManager.siteScene.sceneChanged();
    sceneManager.requestFrame();
  });
}
