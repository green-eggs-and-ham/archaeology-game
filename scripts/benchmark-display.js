/* Load after the ISO fixtures and benchmark in a disposable, visible game tab.
 * This replaces the current dig and drives frames manually until reloaded. */
(function registerDisplayBenchmark(root) {
  "use strict";
  const frame = () => new Promise(requestAnimationFrame);
  const summary = (values) => root.TrenchPreviewBenchmark.summary(values);

  async function excavation({ samples = 20, warmups = 3 } = {}) {
    const m = root.sceneManager;
    m.cancelFrameRequest();
    m.requestFrame = () => {};
    const trench = m.trenches[0];
    m.selectTrench(trench);
    trench.artefacts = [];
    m.draw();
    const grid = m.layout.grid;
    const results = {};
    for (const [name, pattern] of Object.entries(root.IsoAdversarialTerrain.patterns)) {
      trench.depths.forEach((row, y) => row.forEach((_, x) => { row[x] = pattern(x, y); }));
      const worker = [], adoption = [], response = [], cached = [];
      for (let i = -warmups; i < samples; i++) {
        await frame();
        const start = performance.now();
        trench.terrainRevision++;
        const key = m.gridCacheKey(trench, grid);
        m.draw();
        let beforeResult = start;
        while (m.gridCache?.key !== key) {
          await frame();
          beforeResult = performance.now();
          if (beforeResult - start > 2000) throw new Error("Terrain did not settle");
          m.draw();
        }
        const visible = performance.now();
        if (i < 0) continue;
        worker.push(m.terrainStats.workerLastRenderMs);
        adoption.push(visible - beforeResult);
        response.push(visible - start);
        await frame();
        const hit = performance.now();
        m.draw();
        cached.push(performance.now() - hit);
      }
      results[name] = { worker: summary(worker), adoption: summary(adoption), response: summary(response),
        cached: summary(cached) };
    }
    m.updateCanvasPixelStats();
    const canvas = drawingContext.canvas;
    return { mode: m.performanceMode, canvas: [canvas.width, canvas.height], logical: [width, height],
      gridWidth: grid.width, gridPixels: m.terrainWorkerPayload("test", trench, grid).pixelWidth,
      results, effects: m.effectStats, previews: m.previewStats, workerCompletions: m.terrainStats.workerCompleted };
  }

  function shadowFixture() {
    const m = root.sceneManager;
    m.cancelFrameRequest();
    m.requestFrame = () => {};
    const trench = m.trenches[0];
    m.selectTrench(trench);
    trench.depths.forEach((row, y) => row.forEach((_, x) => {
      const r = (x - 9) ** 2 + (y - 10) ** 2;
      row[x] = r > 76 ? 0 : r > 64 ? 3 : r > 50 ? 4 : r > 36 ? 6 : r > 23 ? 10 : 14;
      if ((x === 10 && y === 10) || (x === 8 && y === 12) || (x === 5 && y === 7)) row[x] = 1;
      if (y === 8 && x >= 9 && x <= 14) row[x] = 16;
      if (x === 7 && y >= 7 && y <= 9) row[x] = 5;
      trench.discoverLayer(trench.getSurfaceAt(x, y));
    }));
    trench.terrainRevision++;
    trench.refreshArtefactExposures();
    m.tool = "brush";
    m.pointer = null;
    m.message = "Drag over soil to uncover finds.";
    m.draw();
  }

  // Change only the scale of the independent ambient occlusion surface.
  function shadows(scale = 1, samples = 20) {
    const m = root.sceneManager;
    const trench = m.activeTrench;
    const request = m.terrainWorkerPayload("shadow", trench, m.layout.grid);
    request.performanceMode = "high"; // Apply the experimental scale exactly once.
    const engine = root.TerrainGraphics.createEngine();
    const allocate = engine.ensureAmbientBuffer;
    engine.ensureAmbientBuffer = function(grid) {
      this.currentTerrainRasterDensity = request.density * scale;
      try { return allocate.call(this, grid); }
      finally { this.currentTerrainRasterDensity = request.density; }
    };
    const canvas = document.createElement("canvas");
    canvas.width = request.pixelWidth;
    canvas.height = request.pixelHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const times = [];
    for (let i = -3; i < samples; i++) {
      const start = performance.now();
      engine.render(request, canvas);
      ctx.getImageData(0, 0, 1, 1); // Include deferred drawing in both measurements.
      if (i >= 0) times.push(performance.now() - start);
    }
    const buffer = engine.ambientBuffer;
    const result = { time: summary(times), bytes: buffer.pixelWidth * buffer.pixelHeight * 4 };
    engine.releaseCanvasBuffer(buffer);
    m.terrainPipeline.acceptGrid(trench, m.layout.grid, m.gridCacheKey(trench, m.layout.grid),
      m.gridCacheCompatibilityKey(trench, m.layout.grid), { bitmap: canvas });
    m.draw();
    return result;
  }

  root.DisplayBenchmark = { excavation, shadowFixture, shadows };
})(window);
