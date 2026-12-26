// Run in a disposable High tab. Reload between runs. This drives a real
// excavation gesture and changes the trench, including on the v0.2.0 baseline.
(function registerBenchmark(root) {
  const next = () => new Promise(requestAnimationFrame);
  function summary(samples) {
    const sorted = samples.slice().sort((a,b) => a-b);
    const p = f => sorted[Math.ceil(f * sorted.length) - 1];
    const slow = sorted.slice(-Math.ceil(sorted.length / 100));
    return { n: sorted.length, median: p(0.5), p95: p(0.95), p99: p(0.99),
      slowMean: slow.reduce((a,b) => a+b, 0) / slow.length };
  }

  async function stroke(record, frames = 240) {
    const m = root.sceneManager;
    if (m.telemetry) throw new Error("Use a fresh tab with recording off");
    const t = m.trenches[0];
    m.trenchScene.enter(t);
    m.tool = "brush";
    await next();
    await next();
    const grid = m.layout.grid;
    let overhead = 0;
    if (record) {
      const r = m.telemetry = new root.GameRecorder(m);
      // Count wall time in recorder callbacks once, including any nested calls.
      for (const name of ["inputStart","inputEnd","request","callback","beginDraw","endDraw","edited",
        "queued","sent","result","adopted","dropped"]) {
        const method = r[name];
        r[name] = function(...args) {
          const start = performance.now();
          const value = method.apply(this, args);
          overhead += performance.now() - start;
          return value;
        };
      }
    }
    const original = m.draw, gaps = [], draws = [], costs = [], waits = [], pending = [];
    let previous = null, running = true;
    m.draw = function() {
      const start = performance.now();
      original.call(this);
      const end = performance.now();
      if (running) {
        if (previous != null) gaps.push(start - previous);
        previous = start;
        draws.push(end - start);
        costs.push(overhead);
        overhead = 0;
      }
      if (pending.length && m.gridCache?.key === m.gridCacheKey(t, grid)) {
        while (pending.length) waits.push(end - pending.shift());
      }
    };
    for (let i = 0; i < frames; i++) {
      await next();
      const x = grid.x + grid.cellSize * (2 + Math.abs(i % 32 - 16));
      const y = grid.y + grid.cellSize * (3 + Math.floor(i / 16) % 14);
      const before = t.terrainRevision;
      const timeStamp = performance.now();
      m.telemetry?.inputStart({ timeStamp });
      if (i === 0) m.pointerStart(x, y, "touch");
      else if (i === frames - 1) m.pointerEnd(x, y, "touch");
      else m.pointerMove(x, y, "touch");
      m.telemetry?.inputEnd(i === 0 ? "down" : i === frames - 1 ? "up" : "move");
      for (let j = before; j < t.terrainRevision; j++) pending.push(timeStamp);
    }
    running = false;
    for (let i = 0; i < 120 && (pending.length || m.frameRequestPending); i++) await next();
    if (pending.length) throw new Error("Unfinished edit");
    const presented = m.frameStats.presented;
    await new Promise(resolve => setTimeout(resolve, 250));
    if (record) {
      m.telemetry.stop();
      m.telemetry = null;
    }
    m.draw = original;
    return { low1Fps: 1000 / summary(gaps).slowMean, gaps: summary(gaps), draws: summary(draws), edits: summary(waits), recorder: summary(costs),
      stale: m.terrainStats.workerStaleResults, idle: m.frameStats.presented - presented };
  }

  function refit() {
    const site = root.sceneManager.siteScene;
    const scale = site.displayScale();
    const times = [];
    for (let i = 0; i < 14; i++) {
      const tiles = site.computeLayout(375 + (i % 2) * 6, 667).tiles;
      const start = performance.now();
      for (const tile of tiles) site.drawPreview(drawingContext, site.pipeline.cache.get(tile.trench.id), tile, scale);
      if (i >= 2) times.push(performance.now() - start);
    }
    return summary(times);
  }

  async function firstEdit() {
    const m = root.sceneManager, t = m.trenches[0];
    const warm = [], cold = [];
    for (let i = 0; i < 18; i++) {
      const preheat = i % 4 === 0 || i % 4 === 3;
      m.terrainWorker?.terminate();
      m.terrainWorker = null;
      if (preheat) m.trenchScene.enter(t);
      else m.selectTrench(t);
      await next();
      await new Promise(resolve => setTimeout(resolve, 250));
      const begin = performance.now();
      m.applyBrush({ x: 2 + i % 12, y: 8 });
      while (m.gridCache?.key !== m.gridCacheKey(t, m.layout.grid)) {
        await next();
        if (performance.now() - begin > 2000) throw new Error("Unfinished first edit");
      }
      (preheat ? warm : cold).push(performance.now() - begin);
      m.trenchScene.leave();
      await next();
    }
    return { preloaded: summary(warm), deferred: summary(cold) };
  }

  root.TelemetryBenchmark = { stroke, refit, firstEdit };
})(window);
