window.SceneManager = class SceneManager {
  constructor(config) {
    this.config = config;
    this.renderer = new window.GameRenderer();
    this.currentScene = "site";
    this.pointerAction = null;
    this.tapFeedback = null;
    this.collectionOrderByArtefactId = new Map();
    this.nextCollectionSequence = 0;
    this.message = "Choose a trench to begin your dig.";
    this.messageTone = "neutral";
    this.pointer = null;
    this.showDepthDebug = false;
    this.terrainSmoothingMode = "focus";
    this.pillarRenderMode = "round";
    this.ridgeDirectionMode = "current";
    this.performanceMode = "full";
    this.mapRenderMode = "relief";
    this.isoOnPause = false;
    this.debugMenuOpen = false;
    this.debugMessage = "Temporary visual and performance controls.";
    this.frameRequestPending = false;
    this.frameRequestHandle = null;
    this.frameRequestKind = null;
    this.frameRequestGeneration = 0;
    this.frameStats = {
      requests: 0,
      coalesced: 0,
      presented: 0,
      profileCacheHits: 0,
      profileColumnsDrawn: 0,
      inventorySorts: 0,
      inventoryRebuilds: 0,
      profileRebuilds: 0
    };
    this.mapTiles = [];
    this.layout = {};
    this.cleaningModel = new window.CleaningModel(config.cleaning || {});
    this.cleaningScene = new window.CleaningScene(this);
    this.trenchScene = new window.TrenchScene(this);
    this.effectStats = {
      brushParticleActive: 0,
      brushParticleHighWater: 0,
      clumpActive: 0,
      clumpHighWater: 0,
      cleaningEffectActive: 0,
      cleaningParticleHighWater: 0,
      allocatedCanvasPixels: 0
    };
    this.artefactCatalogue = new window.ArtefactCatalogue(config);
    this.trenches = config.trenches.map((definition) => new window.TrenchModel(definition, config, this.artefactCatalogue));
    this.siteScene = new window.SiteMapScene(this);
    this.previewStats = this.siteScene.pipeline.stats;
    this.allCollectedArtefacts().forEach((artefact) => {
      this.cleaningModel.ensureState(artefact);
      this.assignCollectionSequence(artefact);
    });
  }

  handleResize() {
    if (this.pointerAction) this.pointerCancel(0, 0, "touch");
    this.pointer = null;
    this.cancelFrameRequest();
    this.tapFeedback = null;
    this.debugMenuOpen = false;
    this.mapTiles = [];
    this.layout = {};
    const retainGrid = this.currentScene === "trench" && this.gridCache?.bitmap &&
      this.gridCache.compatibilityKey === this.gridCacheCompatibilityKey(this.activeTrench, this.trenchLayout().grid);
    this.invalidateTerrainCache({ releaseGrid: !retainGrid, releaseAmbient: !retainGrid });
    this.trenchScene.handleResize();
    this.cleaningScene.handleResize();
    this.siteScene.handleResize();
    this.updateCanvasPixelStats();
  }

  draw() {
    const recorder = this.telemetry;
    if (!recorder) return this.drawScene();
    recorder.beginDraw();
    let finished = false;
    try {
      this.drawScene();
      finished = true;
    } finally {
      recorder.endDraw(finished);
    }
  }

  drawScene() {
    // A direct p5 redraw (for example after a discrete button press or resize)
    // satisfies any queued pointer/effect frame. Consume it here so the old
    // callback cannot repaint the whole scene again on the following frame.
    this.cancelFrameRequest();
    this.renderer.drawBackground();
    if (this.currentScene === "site") this.drawSiteMap();
    else if (this.currentScene === "cleaning") this.cleaningScene.draw();
    else this.trenchScene.draw();
    if (this.currentScene === "site" && !this.siteScene.isReady()) return;
    this.drawDebugMenu();
    this.drawCustomPointer();
  }

  requestFrame(reason) {
    this.telemetry?.request(reason);
    this.frameStats ||= {
      requests: 0,
      coalesced: 0,
      presented: 0,
      profileCacheHits: 0,
      profileColumnsDrawn: 0,
      inventorySorts: 0,
      inventoryRebuilds: 0,
      profileRebuilds: 0
    };
    this.frameStats.requests += 1;
    if (this.frameRequestPending) {
      this.frameStats.coalesced += 1;
      return;
    }
    this.frameRequestPending = true;
    const generation = ++this.frameRequestGeneration;
    const present = () => {
      if (!this.frameRequestPending || generation !== this.frameRequestGeneration) return;
      this.frameRequestPending = false;
      this.frameRequestHandle = null;
      this.frameRequestKind = null;
      this.frameStats.presented += 1;
      this.telemetry?.callback();
      if (typeof redraw === "function") redraw();
    };
    if (typeof requestAnimationFrame === "function") {
      this.frameRequestKind = "animation-frame";
      this.frameRequestHandle = requestAnimationFrame(present);
    } else if (typeof setTimeout === "function") {
      this.frameRequestKind = "timeout";
      this.frameRequestHandle = setTimeout(present, 16);
    } else present();
  }

  cancelFrameRequest() {
    if (!this.frameRequestPending) return false;
    const handle = this.frameRequestHandle;
    if (handle !== null && this.frameRequestKind === "animation-frame" && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(handle);
    } else if (handle !== null && this.frameRequestKind === "timeout" && typeof clearTimeout === "function") {
      clearTimeout(handle);
    }
    this.frameRequestPending = false;
    this.frameRequestHandle = null;
    this.frameRequestKind = null;
    this.frameRequestGeneration += 1;
    return true;
  }

  compactActive(items, keep) {
    let writeIndex = 0;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!keep(item)) continue;
      items[writeIndex] = item;
      writeIndex += 1;
    }
    items.length = writeIndex;
    return items;
  }

  trenchEffectLimits() {
    const effects = this.config.trench.effects || {};
    return this.performanceMode === "lite"
      ? {
          brushParticles: effects.brushParticleLimitLite || 128,
          clumps: effects.clumpLimitLite || 8
        }
      : {
          brushParticles: effects.brushParticleLimitFull || 384,
          clumps: effects.clumpLimitFull || 16
        };
  }

  recordEffectHighWater() {
    if (!this.effectStats) return;
    this.effectStats.brushParticleActive = this.brushParticles.length;
    this.effectStats.clumpActive = this.depositedClumps.length;
    this.effectStats.cleaningEffectActive =
      this.cleaningWaterDrops.length + this.cleaningRipples.length + this.cleaningDirtParticles.length;
    this.effectStats.brushParticleHighWater = Math.max(this.effectStats.brushParticleHighWater, this.brushParticles.length);
    this.effectStats.clumpHighWater = Math.max(this.effectStats.clumpHighWater, this.depositedClumps.length);
    this.effectStats.cleaningParticleHighWater = Math.max(
      this.effectStats.cleaningParticleHighWater,
      this.cleaningWaterDrops.length + this.cleaningRipples.length + this.cleaningDirtParticles.length
    );
  }

  trimEffectsForMode() {
    const trenchLimits = this.trenchEffectLimits();
    if (this.brushParticles.length > trenchLimits.brushParticles) {
      this.brushParticles.splice(0, this.brushParticles.length - trenchLimits.brushParticles);
    }
    if (this.depositedClumps.length > trenchLimits.clumps) {
      this.depositedClumps.splice(0, this.depositedClumps.length - trenchLimits.clumps);
    }
    const cleaning = this.cleaningEffectsConfig();
    if (this.cleaningDirtParticles.length > cleaning.dirtParticleLimit) {
      this.cleaningDirtParticles.splice(0, this.cleaningDirtParticles.length - cleaning.dirtParticleLimit);
    }
    if (this.cleaningWaterDrops.length > cleaning.waterDropletLimit) {
      this.cleaningWaterDrops.splice(0, this.cleaningWaterDrops.length - cleaning.waterDropletLimit);
    }
    if (this.cleaningRipples.length > cleaning.waterRippleLimit) {
      this.cleaningRipples.splice(0, this.cleaningRipples.length - cleaning.waterRippleLimit);
    }
    this.recordEffectHighWater();
  }

  drawHeading(title, subtitle) {
    const titleSize = Math.max(17, Math.min(28, width * 0.035));
    const subtitleSize = Math.max(10, Math.min(14, width * 0.016));
    fill("#fff9e9");
    noStroke();
    textAlign(LEFT, TOP);
    textStyle(BOLD);
    textSize(titleSize);
    text(title, 18, 14);
    textStyle(NORMAL);
    fill("#c9d9d8");
    textSize(subtitleSize);
    text(subtitle, 18, 17 + titleSize);
  }

  panelCacheBounds(panel) {
    const density = typeof pixelDensity === "function" ? pixelDensity() : 1;
    const x = Math.floor(panel.x * density), y = Math.floor(panel.y * density);
    // Include the panel shadow and keep both copies aligned to backing pixels.
    const pixelWidth = Math.ceil((panel.x + panel.width + 4) * density) - x;
    const pixelHeight = Math.ceil((panel.y + panel.height + 5) * density) - y;
    return { x: x / density, y: y / density, width: pixelWidth / density,
      height: pixelHeight / density, pixelWidth, pixelHeight, density };
  }

  capturePanel(cache, bounds, key) {
    const { x, y, width, height, pixelWidth, pixelHeight, density } = bounds;
    if (typeof document === "undefined" || !drawingContext.canvas) {
      this.releaseCanvasBuffer(cache);
      return typeof get === "function" ? { key, image: get(x, y, width, height) } : null;
    }
    if (!cache?.canvas || cache.pixelWidth !== pixelWidth || cache.pixelHeight !== pixelHeight || cache.density !== density) {
      this.releaseCanvasBuffer(cache);
      const canvas = document.createElement("canvas");
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      cache = { canvas, pixelWidth, pixelHeight, density, context: canvas.getContext("2d") };
    }
    cache.context.clearRect(0, 0, pixelWidth, pixelHeight);
    cache.context.drawImage(drawingContext.canvas, Math.round(x * density), Math.round(y * density),
      pixelWidth, pixelHeight, 0, 0, pixelWidth, pixelHeight);
    cache.key = key;
    return cache;
  }

  drawPanelCache(cache, bounds) {
    if (cache.canvas) drawingContext.drawImage(cache.canvas, bounds.x, bounds.y, bounds.width, bounds.height);
    else image(cache.image, bounds.x, bounds.y, bounds.width, bounds.height);
  }

  allCollectedArtefacts() {
    return this.trenches.flatMap((trench) => trench.artefacts.filter((artefact) => artefact.exposure === "collected"));
  }

  assignCollectionSequence(artefact) {
    if (!artefact?.id) return Number.MAX_SAFE_INTEGER;
    if (!this.collectionOrderByArtefactId.has(artefact.id)) {
      this.collectionOrderByArtefactId.set(artefact.id, this.nextCollectionSequence);
      this.nextCollectionSequence += 1;
    }
    return this.collectionOrderByArtefactId.get(artefact.id);
  }

  collectionSequence(artefact) {
    if (this.collectionOrderByArtefactId?.has(artefact?.id)) return this.collectionOrderByArtefactId.get(artefact.id);
    let sourceIndex = 0;
    for (const trench of this.trenches || []) {
      for (const item of trench.artefacts || []) {
        if (item === artefact || item.id === artefact?.id) return Number.MAX_SAFE_INTEGER / 2 + sourceIndex;
        sourceIndex += 1;
      }
    }
    return Number.MAX_SAFE_INTEGER;
  }

  cleanableCollectedArtefacts() {
    return this.allCollectedArtefacts().filter((artefact) => artefact.cleanable);
  }

  pendingCleaningCount() {
    return this.cleanableCollectedArtefacts().filter((artefact) => this.cleaningModel.isPending(artefact)).length;
  }

  activeCleaningArtefact() {
    if (this.pointerAction?.type === "cleaning-item") return this.pointerAction.artefact;
    const inventory = window.CleaningConstants.LOCATION.INVENTORY;
    return this.cleanableCollectedArtefacts().find((artefact) => this.cleaningModel.workflowLocation(artefact) !== inventory) || null;
  }

  drawSiteMap() {
    this.siteScene.draw();
  }

  enterSiteMap() {
    this.siteScene.enter();
  }

  drawMapTile(tile) {
    this.siteScene.drawFlatTile(tile);
  }

  debugMenuLayout() {
    const buttonSize = 44;
    const margin = 6;
    const button = {
      x: width - buttonSize - margin,
      y: height - buttonSize - margin,
      width: buttonSize,
      height: buttonSize
    };
    if (!this.debugMenuOpen) return { button, panel: null, options: [] };
    const panelWidth = Math.min(340, width - 24);
    const panelHeight = Math.min(298, height - 68);
    const panel = {
      x: Math.max(12, width - panelWidth - 12 - (height < 380 ? this.display?.screenInset || 0 : 0)),
      y: Math.max(12, button.y - panelHeight - 6),
      width: panelWidth,
      height: panelHeight
    };
    const quality = { lite: "Low", full: "Medium", high: "High" };
    const definitions = [
      { id: "depth", label: this.showDepthDebug ? "Depths: On" : "Depths: Off" },
      { id: "performance", label: `Quality: ${quality[this.performanceMode]}` },
      { id: "smoothing", label: this.terrainSmoothingMode === "all" ? "Smooth A: All" : "Smooth B: Focus", disabled: this.performanceMode === "lite" },
      { id: "pillar", label: this.pillarRenderMode === "round" ? "Pillars A: Round" : "Pillars B: Merge", disabled: this.performanceMode === "lite" },
      { id: "ridge", label: this.ridgeDirectionMode === "current" ? "Ridges A: Current" : "Ridges B: High cut", disabled: this.performanceMode === "lite" },
      { id: "water", label: this.bucketOcclusionMode === "obscured" ? "Water B: Obscured" : "Water A: Visible" },
      { id: "map", label: this.mapRenderMode === "relief" ? "Map: Relief" : "Map: Flat" },
      { id: "iso-pause", label: this.isoOnPause ? "ISO on pause: On" : "ISO on pause: Off" }
    ];
    const inset = 10;
    const gap = 6;
    const top = panel.y + 42;
    const footerHeight = 58;
    const optionRows = Math.ceil(definitions.length / 2);
    const rowHeight = Math.max(24, (panel.height - 42 - footerHeight - inset - gap * (optionRows - 1)) / optionRows);
    const columnWidth = (panel.width - inset * 2 - gap) / 2;
    const options = definitions.map((entry, index) => ({
      ...entry,
      bounds: {
        x: panel.x + inset + (index % 2) * (columnWidth + gap),
        y: top + Math.floor(index / 2) * (rowHeight + gap),
        width: columnWidth,
        height: rowHeight
      }
    }));
    options.push({
      id: "telemetry", label: this.telemetry ? "Telemetry · On" : "Telemetry",
      bounds: { x: panel.x + panel.width - 123, y: panel.y + 4, width: 113, height: 33 }
    });
    return { button, panel, options };
  }

  drawDebugMenu() {
    const debug = this.debugMenuLayout();
    this.layout.debugButton = debug.button;
    this.layout.debugPanel = debug.panel;
    this.layout.debugOptions = debug.options;
    if (debug.panel) {
      this.renderer.panel(debug.panel.x, debug.panel.y, debug.panel.width, debug.panel.height, "#d9cdb1");
      fill("#25444a");
      noStroke();
      textAlign(LEFT, TOP);
      textStyle(BOLD);
      textSize(Math.max(11, Math.min(15, debug.panel.width * 0.045)));
      text("DEBUG CONTROLS", debug.panel.x + 11, debug.panel.y + 13);
      textStyle(NORMAL);
      debug.options.forEach((option) => {
        this.renderer.button(
          option.bounds,
          option.label,
          ["depth", "performance", "smoothing", "pillar", "ridge", "water", "map", "iso-pause"].some((id) => id === option.id && (
            (id === "depth" && this.showDepthDebug) ||
            (id === "performance" && this.performanceMode === "lite") ||
            (id === "smoothing" && this.terrainSmoothingMode === "focus") ||
            (id === "pillar" && this.pillarRenderMode === "merge") ||
            (id === "ridge" && this.ridgeDirectionMode === "high-cut") ||
            (id === "water" && this.bucketOcclusionMode === "obscured") ||
            (id === "map" && this.mapRenderMode === "relief") ||
            (id === "iso-pause" && this.isoOnPause)
          )),
          true,
          option.disabled,
          { minimumSize: 7.5, maximumSize: 11 }
        );
      });
      fill("#40585c");
      textAlign(LEFT, TOP);
      textSize(Math.max(7.5, Math.min(10, debug.panel.width * 0.03)));
      text(this.debugMessage, debug.panel.x + 11, debug.panel.y + debug.panel.height - 51, debug.panel.width - 22, 20);
      const previews = this.previewStats;
      const memory = ((previews.retainedBytes + previews.bitmapBytes) / 1048576).toFixed(1);
      text(`Map builds: ${previews.terrainRebuilds} · cache hits: ${previews.cacheHits} · ${memory} MB`, debug.panel.x + 11, debug.panel.y + debug.panel.height - 29);
      text(`ISO active: ${previews.lastComputeMs.toFixed(1)} ms · total: ${previews.lastLatencyMs.toFixed(1)} ms · cancelled: ${previews.cancelledJobs}`, debug.panel.x + 11, debug.panel.y + debug.panel.height - 15);
    }

    const centerX = debug.button.x + debug.button.width / 2;
    const centerY = debug.button.y + debug.button.height / 2;
    stroke(this.debugMenuOpen ? "#f4b942" : "#8fa6a5");
    strokeWeight(this.debugMenuOpen ? 2.5 : 1.5);
    fill("#173843");
    circle(centerX, centerY, 26);
    noStroke();
    fill(this.debugMenuOpen ? "#f4b942" : "#d5dfdc");
    textAlign(CENTER, CENTER);
    textStyle(BOLD);
    textSize(17);
    text(this.debugMenuOpen ? "×" : "•••", centerX, centerY - (this.debugMenuOpen ? 1 : 3));
    textStyle(NORMAL);
  }

  activateDebugOption(id) {
    if (id === "telemetry") {
      this.debugMenuOpen = false;
      // Opening a modal over a pressed canvas can steal pointerup or
      // send the same tap through to the panel's Close button.
      if (this.pointer?.pressed) this.openTelemetryOnRelease = true;
      else this.telemetryPanel?.open();
    } else if (id === "depth") {
      this.showDepthDebug = !this.showDepthDebug;
      this.debugMessage = this.showDepthDebug ? "Depth labels enabled." : "Depth labels hidden.";
    } else if (id === "performance") {
      const next = { lite: "full", full: "high", high: "lite" }[this.performanceMode];
      if (this.changeQuality) {
        this.changeQuality(next);
        this.debugMenuOpen = true;
      } else this.performanceMode = next;
      this.invalidateTerrainCache({ releaseAmbient: true });
      this.trimEffectsForMode();
      this.siteScene.pipeline.presentationChanged();
      this.debugMessage = {
        lite: "Low uses simple cells and edge shading.",
        full: "Medium keeps smooth terrain and sharp controls.",
        high: "High matches the display with a 960 px minimum."
      }[next];
    } else if (id === "smoothing") {
      this.terrainSmoothingMode = this.terrainSmoothingMode === "all" ? "focus" : "all";
      this.invalidateTerrainCache();
      this.debugMessage = this.terrainSmoothingMode === "all" ? "All junctions are smoothed." : "Only focused features are smoothed.";
    } else if (id === "pillar") {
      this.pillarRenderMode = this.pillarRenderMode === "round" ? "merge" : "round";
      this.invalidateTerrainCache();
      this.debugMessage = this.pillarRenderMode === "round" ? "Small features remain rounded." : "Isolated extrema merge visually.";
    } else if (id === "ridge") {
      this.ridgeDirectionMode = this.ridgeDirectionMode === "current" ? "high-cut" : "current";
      this.invalidateTerrainCache();
      this.debugMessage = this.ridgeDirectionMode === "high-cut" ? "Shallower ridges are cut inward." : "Original ridge ownership restored.";
    } else if (id === "map") {
      this.mapRenderMode = this.mapRenderMode === "relief" ? "flat" : "relief";
      this.siteScene.pipeline.presentationChanged();
      this.debugMessage = this.mapRenderMode === "relief" ? "Excavated trench previews restored." : "Original flat map comparison.";
    } else if (id === "iso-pause") {
      this.isoOnPause = !this.isoOnPause;
      this.siteScene.pipeline.pauseModeChanged();
      this.debugMessage = this.isoOnPause ? "Previews prepare 250 ms after release." : "Previews prepare in the lab and on the map.";
    } else if (id === "water") {
      this.bucketOcclusionMode = this.bucketOcclusionMode === "obscured" ? "visible" : "obscured";
      this.debugMessage = this.bucketOcclusionMode === "obscured" ? "Bucket foreground obscures immersed finds." : "Immersed finds remain visible.";
    }
  }

  handleDebugPointerStart(x, y) {
    if (this.layout.debugButton && this.pointIn(this.layout.debugButton, x, y)) {
      this.debugMenuOpen = !this.debugMenuOpen;
      this.telemetryPanel?.boundary(this.debugMenuOpen ? "debug" : "resume");
      this.requestFrame();
      return true;
    }
    if (!this.debugMenuOpen) return false;
    const option = (this.layout.debugOptions || []).find((entry) => this.pointIn(entry.bounds, x, y));
    if (option) {
      if (option.disabled) this.debugMessage = "Select Medium or High to change terrain details.";
      else {
        this.telemetry?.note("debug", option.id);
        this.activateDebugOption(option.id);
        this.telemetryPanel?.boundary("debug");
      }
      this.requestFrame();
      return true;
    }
    this.debugMenuOpen = false;
    this.telemetryPanel?.boundary("resume");
    this.requestFrame();
    return true;
  }

  hitMapTile(x, y) {
    return this.mapTiles.find((tile) =>
      Math.abs((x - tile.x) / (tile.width / 2)) + Math.abs((y - tile.y) / (tile.height / 2)) <= 1
    );
  }

  pointIn(bounds, x, y) {
    return x >= bounds.x && x <= bounds.x + bounds.width && y >= bounds.y && y <= bounds.y + bounds.height;
  }

  pointInEllipse(bounds, x, y) {
    const radiusX = bounds.width / 2;
    const radiusY = bounds.height / 2;
    if (radiusX <= 0 || radiusY <= 0) return false;
    const centerX = bounds.x + radiusX;
    const centerY = bounds.y + radiusY;
    return ((x - centerX) / radiusX) ** 2 + ((y - centerY) / radiusY) ** 2 <= 1;
  }


  interactionNow() {
    if (typeof performance !== "undefined" && typeof performance.now === "function") return performance.now();
    if (typeof millis === "function") return millis();
    return Date.now();
  }

  selectTrench(trench) {
    if (this.currentScene === "cleaning") this.cleaningScene.leave();
    if (this.currentScene === "trench" && this.activeTrench !== trench) this.trenchScene.leave();
    this.activeTrench = trench;
    this.currentScene = "trench";
    this.telemetry?.boundary("scene");
    this.siteScene.sceneChanged();
    this.tool = "scoop";
    this.activeArtefactCoach = this.artefactCoaches?.get(trench.id || trench) || null;
    this.collectionFlights.length = 0;
    this.message = "Drag a safe shovel-load outside the trench, or flick it aside.";
    this.messageTone = "neutral";
    this.requestFrame();
  }


  pointerHover(x, y) {
    this.pointer = { x, y, source: "mouse", pressed: false };
    this.requestFrame();
  }

  pointerLeave() {
    if (this.pointer?.source !== "mouse" || this.pointer?.pressed) return;
    this.pointer = null;
    this.requestFrame();
  }

  customPointerTool() {
    return this.customPointerPresentation().tool;
  }

  setPointerToolUse(tool, pose = null) {
    if (!this.pointer) return;
    this.pointer.interactionTool = tool;
    this.pointer.interactionVariant = "in-use";
    this.pointer.interactionPose = pose;
    if (this.pointer.source === "touch") this.tapFeedback = null;
  }

  customPointerPresentation() {
    if (this.pointerAction?.type === "brush") return { tool: "brush", variant: "in-use", pose: null };
    if (this.pointerAction?.type === "scoop") return { tool: "scoop", variant: "in-use", pose: null };
    if (this.pointerAction?.type === "cleaning-brush") {
      return { tool: this.pointerAction.tool, variant: "in-use", pose: null };
    }
    if (this.pointerAction?.type === "cleaning-item") return { tool: "hand", variant: "in-use", pose: "closed" };
    if (this.pointer?.interactionTool) {
      return {
        tool: this.pointer.interactionTool,
        variant: this.pointer.interactionVariant || "idle",
        pose: this.pointer.interactionPose || null
      };
    }
    if (this.currentScene === "trench") return this.trenchScene.cursorPresentation(this.pointer);
    if (this.currentScene === "cleaning") return this.cleaningScene.cursorPresentation(this.pointer);
    return { tool: "hand", variant: "idle", pose: "open" };
  }

  drawCustomPointer() {
    const now = this.interactionNow();
    const tapFeedbackActive = this.tapFeedback
      && now - this.tapFeedback.startedAt < this.tapFeedback.duration;
    if (this.tapFeedback && !tapFeedbackActive) this.tapFeedback = null;
    const activeTouch = this.pointer?.source === "touch" && this.pointer.pressed;
    if (activeTouch) {
      const presentation = this.customPointerPresentation();
      if (presentation.variant === "in-use") {
        this.renderer.drawToolCursor(
          presentation.tool,
          this.pointer.x,
          this.pointer.y,
          true,
          presentation.pose
        );
      } else if (tapFeedbackActive) {
        this.renderer.drawToolCursor("hand", this.pointer.x, this.pointer.y, false, "pointing");
        this.scheduleEffectFrame();
      }
      return;
    }
    if (tapFeedbackActive) {
      this.renderer.drawToolCursor("hand", this.tapFeedback.x, this.tapFeedback.y, false, "pointing");
      this.scheduleEffectFrame();
    }
    if (!this.pointer || this.pointer.source !== "mouse") return;
    if (this.pointer.x < 0 || this.pointer.x > width || this.pointer.y < 0 || this.pointer.y > height) return;
    const presentation = this.customPointerPresentation();
    this.renderer.drawToolCursor(
      presentation.tool,
      this.pointer.x,
      this.pointer.y,
      presentation.variant === "in-use",
      presentation.pose
    );
  }

  pointerStart(x, y, source = "mouse") {
    if (this.currentScene === "site" && !this.siteScene.isReady()) return;
    this.pointer = {
      x,
      y,
      source,
      pressed: true,
      interactionTool: "hand",
      interactionVariant: "pointing",
      interactionPose: "pointing"
    };
    if (source === "touch") {
      this.tapFeedback = { x, y, startedAt: this.interactionNow(), duration: 180 };
      this.scheduleEffectFrame();
    }
    if (this.handleDebugPointerStart(x, y)) return;
    if (this.currentScene === "site") {
      if (this.layout.labButton && this.pointIn(this.layout.labButton, x, y)) {
        this.cleaningScene.enter();
        return;
      }
      const tile = this.hitMapTile(x, y);
      if (tile) this.trenchScene.enter(tile.trench);
      return;
    }
    if (this.currentScene === "cleaning") {
      this.cleaningScene.pointerStart(x, y);
      return;
    }

    this.trenchScene.pointerStart(x, y, source);
  }

  pointerMove(x, y, source = "mouse") {
    const previousPointer = this.pointer;
    this.pointer = {
      x,
      y,
      source,
      pressed: true,
      interactionTool: previousPointer?.interactionTool,
      interactionVariant: previousPointer?.interactionVariant,
      interactionPose: previousPointer?.interactionPose
    };
    if (this.currentScene === "cleaning") {
      this.cleaningScene.pointerMove(x, y);
      return;
    }
    if (this.currentScene === "trench") this.trenchScene.pointerMove(x, y, source);
    else this.requestFrame();
  }

  pointerEnd(x, y, source = "mouse") {
    this.pointer = { x, y, source, pressed: false };
    if (this.openTelemetryOnRelease) {
      this.openTelemetryOnRelease = false;
      this.tapFeedback = this.pointer = null;
      this.telemetryPanel?.open();
      this.requestFrame();
      return;
    }
    if (this.currentScene === "cleaning") {
      this.cleaningScene.pointerEnd(x, y);
      if (source === "touch") this.pointer = null;
      return;
    }
    if (this.currentScene === "trench") this.trenchScene.pointerEnd(x, y, source);
    else {
      if (source === "touch") this.pointer = null;
      this.requestFrame();
    }
  }

  pointerCancel(x, y, source = "mouse") {
    if (this.openTelemetryOnRelease) {
      this.openTelemetryOnRelease = false;
      this.telemetryPanel?.boundary("resume");
    }
    if (this.currentScene === "cleaning") {
      this.cleaningScene.pointerCancel();
      this.pointer = source === "touch" ? null : { x, y, source, pressed: false };
      return;
    }
    if (this.currentScene === "trench") this.trenchScene.pointerCancel(x, y, source);
    else {
      this.pointerAction = null;
      this.pointer = source === "touch" ? null : { x, y, source, pressed: false };
      this.messageTone = "neutral";
      this.requestFrame();
    }
  }

};

// Compatibility shims preserve the historical browser API while the extracted
// modules remain the sole implementation owners.
window.TerrainGraphics?.sharedMethodNames.forEach((name) => {
  Object.defineProperty(window.SceneManager.prototype, name, {
    configurable: true,
    writable: true,
    value: name === "defaultDrawingContext"
      ? function sceneDrawingContext() { return drawingContext; }
      : window.TerrainGraphics.TerrainEngine.prototype[name]
  });
});
window.TerrainPipeline?.installSceneManagerCompatibility(window.SceneManager.prototype);
window.CleaningScene?.installSceneManagerPrototype(window.SceneManager.prototype);
window.TrenchScene?.installSceneManagerPrototype(window.SceneManager.prototype);
