(function registerTerrainPipeline(root) {
  "use strict";

  const STATE_PROPERTIES = [
    "gridCache",
    "ambientBuffer",
    "terrainWorker",
    "terrainWorkerDisabled",
    "terrainWorkerActive",
    "terrainWorkerPending",
    "terrainWorkerResult",
    "terrainWorkerDesiredKey",
    "terrainWorkerSequence",
    "terrainStats"
  ];

  const COMPATIBILITY_METHODS = [
    "releaseCanvasBuffer",
    "invalidateTerrainCache",
    "terrainWorkerSupported",
    "ensureTerrainWorker",
    "disableTerrainWorker",
    "terrainWorkerPayload",
    "requestWorkerTerrain",
    "dispatchTerrainWorkerRequest",
    "terrainWorkerRequestIsCurrent",
    "handleTerrainWorkerMessage",
    "updateCanvasPixelStats",
    "drawGridCache",
    "renderWorkerExcavationGrid",
    "ensureGridCacheSurface",
    "gridCacheKey",
    "gridCacheCompatibilityKey"
  ];

  /**
   * Owns the raster cache and asynchronous rendering lifecycle for one trench
   * scene. The host supplies terrain data, Canvas/p5 drawing primitives and the
   * shared frame scheduler; no pointer or navigation state is retained here.
   */
  class TerrainPipeline {
    constructor(host) {
      if (!host) throw new Error("TerrainPipeline requires a scene host.");
      this.host = host;
      this.gridCache = null;
      this.ambientBuffer = null;
      this.terrainWorker = null;
      this.workerPixels = 0;
      this.terrainWorkerDisabled = false;
      this.terrainWorkerActive = null;
      this.terrainWorkerPending = null;
      this.terrainWorkerResult = null;
      this.terrainWorkerDesiredKey = null;
      this.terrainWorkerSequence = 0;
      this.terrainStats = {
        junctionsVisited: 0,
        junctionsSmoothed: 0,
        edgeChecks: 0,
        cacheHits: 0,
        cacheMisses: 0,
        lastTimings: {},
        averageTimings: {},
        timingSamples: 0,
        workerDispatches: 0,
        workerCompleted: 0,
        workerStaleResults: 0,
        workerFallbacks: 0,
        workerLastRenderMs: 0,
        workerLastLatencyMs: 0
      };
    }

    releaseCanvasBuffer(record) {
      record?.bitmap?.close?.();
      if (record?.image && typeof record.image.remove === "function") {
        try {
          record.image.remove();
        } catch (_error) {
          // p5 image cleanup is best-effort.
        }
      }
      const canvas = record?.canvas || (record?.bitmap?.getContext && record.bitmap);
      if (!canvas) return;
      try {
        canvas.width = 1;
        canvas.height = 1;
      } catch (_error) {
        // Canvas cleanup is best-effort across browser implementations.
      }
    }

    invalidateTerrainCache(options = {}) {
      const { releaseGrid = false, releaseAmbient = false } = options;
      this.host.telemetry?.dropped(this.terrainWorkerPending, "invalidated");
      this.host.telemetry?.dropped(this.terrainWorkerResult, "invalidated");
      if (releaseGrid) {
        this.releaseCanvasBuffer(this.gridCache);
        this.gridCache = null;
      }
      if (releaseAmbient) {
        this.releaseCanvasBuffer(this.ambientBuffer);
        this.ambientBuffer = null;
      }
      this.terrainWorkerDesiredKey = null;
      this.terrainWorkerPending = null;
      if (this.terrainWorkerResult?.bitmap?.close) this.terrainWorkerResult.bitmap.close();
      this.terrainWorkerResult = null;
      this.updateCanvasPixelStats();
    }

    terrainWorkerSupported() {
      const host = this.host;
      return !this.terrainWorkerDisabled && host.performanceMode !== "lite" &&
        typeof Worker === "function" && typeof OffscreenCanvas === "function" && Boolean(root.TerrainGraphics);
    }

    ensureTerrainWorker() {
      if (!this.terrainWorkerSupported()) return null;
      if (this.terrainWorker) return this.terrainWorker;
      try {
        const worker = new Worker("./src/game/TerrainWorker.js");
        worker.onmessage = (event) => this.handleTerrainWorkerMessage(event.data);
        worker.onerror = (event) => {
          // A failed calibration worker is recoverable under the boot loader.
          event?.preventDefault?.();
          this.disableTerrainWorker();
        };
        worker.onmessageerror = () => this.disableTerrainWorker();
        this.terrainWorker = worker;
        return worker;
      } catch (_error) {
        this.disableTerrainWorker();
        return null;
      }
    }

    disableTerrainWorker() {
      if (this.terrainWorkerDisabled) return;
      this.host.telemetry?.dropped(this.terrainWorkerActive, "failed");
      this.host.telemetry?.dropped(this.terrainWorkerPending, "cancelled");
      this.terrainWorkerDisabled = true;
      this.terrainStats.workerFallbacks += 1;
      if (this.terrainWorker) this.terrainWorker.terminate();
      this.terrainWorker = null;
      this.workerPixels = 0;
      this.terrainWorkerActive = null;
      this.terrainWorkerPending = null;
      this.terrainWorkerDesiredKey = null;
      if (this.terrainWorkerResult?.bitmap?.close) this.terrainWorkerResult.bitmap.close();
      this.terrainWorkerResult = null;
      this.host.requestFrame();
    }

    terrainWorkerPayload(key, trench, grid) {
      const host = this.host;
      const density = host.terrainRasterDensity();
      const source = host.buildVisibleSurfaceField(trench, { lightweight: true });
      const layers = [];
      const seenLayers = new Set();
      host.terrainLayers(trench).forEach((layer) => {
        if (!layer || seenLayers.has(layer.id)) return;
        seenLayers.add(layer.id);
        layers.push({ id: layer.id, colour: layer.colour, pattern: layer.pattern || null });
      });
      return {
        type: "render-terrain",
        jobId: ++this.terrainWorkerSequence,
        key,
        width: grid.width,
        height: grid.height,
        pixelWidth: Math.max(1, Math.ceil(grid.width * density)),
        pixelHeight: Math.max(1, Math.ceil(grid.height * density)),
        density,
        cellSize: grid.cellSize,
        rows: trench.rows,
        columns: trench.columns,
        maxDepth: trench.maxDepth,
        depthResolutionScale: trench.depthResolutionScale || host.config.trench.depthResolutionScale || 1,
        terrainSmoothingMode: host.terrainSmoothingMode,
        pillarRenderMode: host.pillarRenderMode,
        ridgeDirectionMode: host.ridgeDirectionMode,
        performanceMode: host.performanceMode,
        layers,
        cells: source.flat().map((surface) => ({
          x: surface.x,
          y: surface.y,
          depth: surface.depth,
          layerId: surface.layer.id,
          renderColour: surface.renderColour
        })),
        config: {
          trench: {
            depthResolutionScale: trench.depthResolutionScale || host.config.trench.depthResolutionScale || 1,
            maxDepthDarkening: host.config.trench.maxDepthDarkening || 0
          }
        },
        requestedAt: host.terrainTimingNow()
      };
    }

    requestWorkerTerrain(key, trench, grid) {
      this.terrainWorkerDesiredKey = key;
      if (this.terrainWorkerResult && this.terrainWorkerResult.key !== key) {
        this.host.telemetry?.dropped(this.terrainWorkerResult, "unpresented");
        if (this.terrainWorkerResult.bitmap?.close) this.terrainWorkerResult.bitmap.close();
        this.terrainWorkerResult = null;
        this.terrainStats.workerStaleResults += 1;
      }
      if (this.terrainWorkerResult?.key === key || this.terrainWorkerActive?.key === key || this.terrainWorkerPending?.key === key) {
        return true;
      }
      const worker = this.ensureTerrainWorker();
      if (!worker) return false;
      const request = {
        key,
        trench,
        terrainRevision: trench.terrainRevision ?? trench.visualRevision ?? 0,
        grid: { ...grid }
      };
      this.host.telemetry?.queued(request);
      if (this.terrainWorkerActive) {
        this.host.telemetry?.dropped(this.terrainWorkerPending, "superseded");
        this.terrainWorkerPending = request;
        return true;
      }
      this.dispatchTerrainWorkerRequest(request);
      return true;
    }

    dispatchTerrainWorkerRequest(request) {
      if (!this.terrainWorker || !request) return;
      const began = this.host.telemetry?.now();
      const payload = request.type === "render-terrain"
        ? request
        : this.terrainWorkerPayload(request.key, request.trench, request.grid);
      if (this.host.telemetry) {
        payload.measure = true;
        this.host.telemetry.sent(payload, request.trench || this.host.activeTrench, began, "worker", request.queuedMs);
      }
      this.terrainWorkerActive = payload;
      // A cold High frame can create a local shadow surface even while an
      // existing worker is idle. The worker owns subsequent shadows.
      this.releaseCanvasBuffer(this.ambientBuffer);
      this.ambientBuffer = null;
      // Offscreen colour surface and its ambient occlusion buffer.
      const divisor = payload.performanceMode === "full" ? 2 : 1;
      this.workerPixels = payload.pixelWidth * payload.pixelHeight +
        Math.ceil(payload.pixelWidth / divisor) * Math.ceil(payload.pixelHeight / divisor);
      this.updateCanvasPixelStats();
      this.terrainStats.workerDispatches += 1;
      try {
        this.terrainWorker.postMessage(payload);
      } catch {
        this.disableTerrainWorker();
      }
    }

    terrainWorkerRequestIsCurrent(request) {
      const host = this.host;
      if (!request || request.key !== this.terrainWorkerDesiredKey) return false;
      if (host.currentScene !== "trench" || !host.activeTrench || !host.layout.grid) return false;
      return request.key === this.gridCacheKey(host.activeTrench, host.layout.grid);
    }

    handleTerrainWorkerMessage(result) {
      const active = this.terrainWorkerActive;
      this.terrainWorkerActive = null;
      if (result?.type === "terrain-error") {
        this.host.telemetry?.result(active, result, "failed");
        this.disableTerrainWorker();
        return;
      }
      if (!result || result.type !== "terrain-result") return;
      this.terrainStats.workerCompleted += 1;
      this.terrainStats.workerLastRenderMs = result.timings?.total || 0;
      this.terrainStats.workerLastLatencyMs = active
        ? this.host.terrainTimingNow() - active.requestedAt
        : result.timings?.total || 0;
      const current = this.terrainWorkerRequestIsCurrent(result);
      this.host.telemetry?.result(active, result, current ? "received" : "discarded", this.terrainStats.workerLastLatencyMs);
      if (current) {
        if (this.terrainWorkerResult?.bitmap?.close) this.terrainWorkerResult.bitmap.close();
        this.terrainWorkerResult = result;
        if (result.stats) Object.assign(this.terrainStats, result.stats);
        this.host.requestFrame("terrain");
      } else {
        if (result.bitmap?.close) result.bitmap.close();
        this.terrainStats.workerStaleResults += 1;
      }
      const pending = this.terrainWorkerPending;
      this.terrainWorkerPending = null;
      if (this.terrainWorkerRequestIsCurrent(pending)) this.dispatchTerrainWorkerRequest(pending);
      else this.host.telemetry?.dropped(pending, "superseded");
    }

    updateCanvasPixelStats() {
      const host = this.host;
      if (!host.effectStats) return;
      const gridPixels = (this.gridCache?.pixelWidth || 0) * (this.gridCache?.pixelHeight || 0);
      const ambientPixels = (this.ambientBuffer?.pixelWidth || 0) * (this.ambientBuffer?.pixelHeight || 0);
      const profilePixels = (host.profileCache?.pixelWidth || 0) * (host.profileCache?.pixelHeight || 0);
      const geologyPixels = (host.profileGeology?.pixelWidth || 0) * (host.profileGeology?.pixelHeight || 0);
      const inventoryPixels = (host.inventoryPanel?.pixelWidth || 0) * (host.inventoryPanel?.pixelHeight || 0);
      const previewPixels = (host.previewStats?.bitmapBytes || 0) / 4;
      const sitePixels = (host.siteScene?.ground?.width || 0) * (host.siteScene?.ground?.height || 0);
      host.effectStats.allocatedCanvasPixels = gridPixels + ambientPixels + profilePixels + geologyPixels + inventoryPixels + previewPixels + sitePixels;
      host.effectStats.previewRetainedBytes = host.previewStats?.retainedBytes || 0;
      const main = typeof drawingContext !== "undefined" && drawingContext.canvas;
      const background = host.renderer?.backgroundLayer;
      const screenPixels = (main ? main.width * main.height : 0) + (background ? background.width * background.height : 0);
      const totalPixels = screenPixels + host.effectStats.allocatedCanvasPixels + (this.workerPixels || 0);
      host.effectStats.estimatedBytes = totalPixels * 4 + host.effectStats.previewRetainedBytes;
      host.effectStats.peakBytes = Math.max(host.effectStats.peakBytes || 0, host.effectStats.estimatedBytes);
    }

    drawGridCache(grid) {
      if (this.host.telemetry) this.host.telemetry.path = "cache";
      this.renderWorkerExcavationGrid(this.host.activeTrench, grid, this.gridCache);
    }

    // Retain the exact terrain image. Copying it back from the UI canvas
    // would resample Medium twice and include unrelated pixels at the edges.
    acceptGrid(trench, grid, key, compatibilityKey, result) {
      this.releaseCanvasBuffer(this.gridCache);
      this.gridCache = {
        key, compatibilityKey, bitmap: result.bitmap, path: "worker", jobId: result.jobId, revision: trench.terrainRevision,
        pixelWidth: result.bitmap.width, pixelHeight: result.bitmap.height
      };
      this.host.telemetry?.adopted(this.gridCache, result);
      this.renderWorkerExcavationGrid(trench, grid, result);
      this.updateCanvasPixelStats();
    }

    renderLocalGrid(trench, grid, key, compatibilityKey, mode = this.host.performanceMode) {
      const began = this.host.telemetry?.now();
      const request = this.terrainWorkerPayload(key, trench, grid);
      const path = mode !== this.host.performanceMode ? "preview" :
        mode !== "lite" && !this.terrainWorkerSupported() ? "fallback" : "local";
      this.host.telemetry?.sent(request, trench, began, path);
      request.performanceMode = mode;
      const cache = this.ensureGridCacheSurface(grid);
      const engine = root.TerrainGraphics.createEngine();
      engine.ambientBuffer = this.ambientBuffer;
      const result = engine.render(request, cache.bitmap);
      this.ambientBuffer = engine.ambientBuffer;
      Object.assign(this.terrainStats, result.stats);
      Object.assign(cache, { key, compatibilityKey, path, jobId: request.jobId, revision: trench.terrainRevision });
      this.host.telemetry?.result(request, result, path);
      this.host.telemetry?.adopted(cache, request);
      this.renderWorkerExcavationGrid(trench, grid, { ...result, bitmap: cache.bitmap });
      this.updateCanvasPixelStats();
    }

    renderWorkerExcavationGrid(trench, grid, result) {
      const host = this.host;
      const startedAt = host.terrainTimingNow();
      host.drawExcavationGridBackdrop(grid);
      const context = drawingContext;
      context.save();
      context.beginPath();
      context.rect(grid.x, grid.y, grid.width, grid.height);
      context.clip();
      context.drawImage(
        result.bitmap,
        0,
        0,
        result.sourcePixelWidth || result.bitmap.width,
        result.sourcePixelHeight || result.bitmap.height,
        grid.x,
        grid.y,
        grid.width,
        grid.height
      );
      context.restore();
      host.drawExcavationGridBorder(grid);
      const mainCompositeMs = host.terrainTimingNow() - startedAt;
      if (!result.timings) return;
      host.recordTerrainTimings({
        total: (result.timings?.total || 0) + mainCompositeMs,
        field: result.timings?.field || 0,
        topology: result.timings?.topology || 0,
        ambient: result.timings?.ambient || 0,
        composite: (result.timings?.composite || 0) + mainCompositeMs
      });
    }

    ensureGridCacheSurface(bounds) {
      const density = this.host.terrainRasterDensity();
      const pixelWidth = Math.max(1, Math.ceil(bounds.width * density));
      const pixelHeight = Math.max(1, Math.ceil(bounds.height * density));
      const existing = this.gridCache;
      if (existing?.bitmap?.getContext && existing.pixelWidth === pixelWidth && existing.pixelHeight === pixelHeight && existing.density === density) {
        return existing;
      }
      this.releaseCanvasBuffer(existing);
      const bitmap = document.createElement("canvas");
      bitmap.width = pixelWidth;
      bitmap.height = pixelHeight;
      this.gridCache = { key: null, bitmap, pixelWidth, pixelHeight, density };
      this.updateCanvasPixelStats();
      return this.gridCache;
    }

    gridCacheKey(trench, grid) {
      const host = this.host;
      const density = host.terrainRasterDensity();
      return [
        trench.id,
        trench.terrainRevision ?? trench.visualRevision ?? 0,
        density,
        Math.ceil(grid.width * density),
        Math.ceil(grid.height * density),
        host.performanceMode,
        host.terrainSmoothingMode,
        host.pillarRenderMode,
        host.ridgeDirectionMode,
        grid.width.toFixed(2),
        grid.height.toFixed(2)
      ].join(":");
    }

    gridCacheCompatibilityKey(trench, grid) {
      const density = this.host.terrainRasterDensity();
      return [
        trench.id,
        trench.rows,
        trench.columns,
        this.host.performanceMode,
        density,
        Math.ceil(grid.width * density),
        Math.ceil(grid.height * density)
      ].join(":");
    }

    dispose() {
      this.releaseCanvasBuffer(this.gridCache);
      this.releaseCanvasBuffer(this.ambientBuffer);
      this.gridCache = null;
      this.ambientBuffer = null;
      if (this.terrainWorker) this.terrainWorker.terminate();
      this.terrainWorker = null;
      this.workerPixels = 0;
      this.terrainWorkerActive = null;
      this.terrainWorkerPending = null;
      this.terrainWorkerDesiredKey = null;
      if (this.terrainWorkerResult?.bitmap?.close) this.terrainWorkerResult.bitmap.close();
      this.terrainWorkerResult = null;
      this.updateCanvasPixelStats();
    }

    static installSceneManagerCompatibility(prototype) {
      if (!prototype) throw new Error("A SceneManager prototype is required.");
      STATE_PROPERTIES.forEach((name) => {
        Object.defineProperty(prototype, name, {
          configurable: true,
          get() {
            return this.terrainPipeline?.[name];
          },
          set(value) {
            if (!this.terrainPipeline) {
              throw new Error(`TerrainPipeline must be created before assigning ${name}.`);
            }
            this.terrainPipeline[name] = value;
          }
        });
      });
      COMPATIBILITY_METHODS.forEach((name) => {
        Object.defineProperty(prototype, name, {
          configurable: true,
          writable: true,
          value(...args) {
            if (!this.terrainPipeline) throw new Error("SceneManager has no TerrainPipeline.");
            return this.terrainPipeline[name](...args);
          }
        });
      });
      return prototype;
    }
  }

  TerrainPipeline.stateProperties = [...STATE_PROPERTIES];
  TerrainPipeline.compatibilityMethods = [...COMPATIBILITY_METHODS];
  root.TerrainPipeline = TerrainPipeline;
})(typeof self !== "undefined" ? self : window);
