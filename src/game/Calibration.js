// Exercise the live rendering paths on disposable models behind the loader.
(function registerCalibration(root) {
  "use strict";

  const storageKey = "archaeology.graphics.v1";
  const modes = ["lite", "full", "high"];
  const frameMs = 1000 / 60;
  const samples = 12;
  const warmup = 2;

  function read() {
    try {
      const saved = JSON.parse(root.localStorage.getItem(storageKey));
      if (modes.includes(saved?.mode) && ["manual", "automatic"].includes(saved.source)) return saved;
    } catch { /* Private browsing can deny storage. */ }
    return null;
  }

  function save(mode, source) {
    try {
      root.localStorage.setItem(storageKey, JSON.stringify({ mode, source }));
    } catch { /* Session-only quality is still available. */ }
  }

  function passes(result) {
    const timely = (values, limit) => values.filter(ms => ms <= limit).length;
    return [result.dig, result.lab].every(times => timely(times, frameMs + 2) >= samples - 1) &&
      result.terrain.length >= 4 && timely(result.terrain, 2 * frameMs + 2) >= result.terrain.length * 0.9;
  }

  function prepareDig(scene) {
    const trench = scene.trenches[0];
    trench.artefacts = [];
    trench.depths.forEach((row, y) => row.forEach((_, x) => {
      row[x] = 3 + ((x * 7 + y * 11 + x * y) % 11);
    }));
    scene.selectTrench(trench);
    scene.tool = "brush";
    scene.layout = scene.trenchLayout();
  }

  function prepareLab(scene) {
    scene.trenchScene.leave();
    scene.currentScene = "cleaning";
    for (const trench of scene.trenches) {
      for (const item of trench.artefacts) {
        item.exposure = "collected";
        scene.assignCollectionSequence(item);
        if (item.cleanable) scene.cleaningModel.ensureState(item);
      }
    }
    const find = scene.cleanableCollectedArtefacts()[0];
    scene.cleaningModel.immerse(find);
    scene.cleaningModel.placeOnMat(find);
    scene.cleaningTool = find.cleaningTool;
  }

  function run(applyDisplay, signal) {
    const start = performance.now();
    const deadline = start + 1450; // Reserve the end of the 1.5 s allowance for teardown.
    const results = [];
    return new Promise((resolve) => {
      let scene, frame, timer, finished = false;
      let mode = "full", phase = "dig", index = 0, last = 0, next = 0, editedAt = null, result;

      function release() {
        if (!scene) return;
        scene.cancelFrameRequest();
        scene.releaseInventory();
        scene.releaseProfile();
        scene.siteScene.dispose();
        scene.terrainPipeline.dispose();
        scene.renderer.backgroundLayer?.remove();
        scene = null;
      }

      function finish(choice = "full", reliable = false) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        document.removeEventListener("visibilitychange", interrupt);
        signal.removeEventListener("abort", interrupt);
        release();
        resolve({ mode: choice, reliable, results, duration: performance.now() - start });
      }

      function interrupt() {
        finish("full"); // Never persist a partially completed or interrupted run.
      }

      function begin() {
        scene = new root.SceneManager(root.GameConfig);
        scene.requestFrame = () => {}; // This replay drives its own frame clock.
        applyDisplay(scene, mode);
        prepareDig(scene);
        result = { mode, dig: [], lab: [], terrain: [], peakBytes: 0 };
        phase = "dig";
        index = last = next = 0;
        editedAt = null;
      }

      function dig() {
        const trench = scene.activeTrench;
        const grid = scene.layout.grid;
        if (editedAt === null) {
          const x = 3 + index;
          const y = Math.floor(trench.rows / 2);
          editedAt = performance.now();
          scene.pointer = { x: grid.x + (x + 0.5) * grid.cellSize,
            y: grid.y + (y + 0.5) * grid.cellSize, source: "mouse", pressed: true };
          scene.applyBrush({ x, y }, false);
        }
        scene.draw();
        if (scene.gridCache?.key === scene.gridCacheKey(trench, grid)) {
          if (index >= warmup) result.terrain.push(performance.now() - editedAt);
          editedAt = null;
        }
      }

      function clean() {
        const item = scene.layout.cleaningItemBounds;
        if (item) {
          const x = item.x + item.width * (0.25 + (index % 6) * 0.1);
          const y = item.y + item.height / 2;
          scene.pointer = { x, y, source: "mouse", pressed: true };
          if (scene.pointerAction) scene.cleaningPointerMove(x, y);
          else scene.cleaningPointerStart(x, y);
        }
        scene.draw();
      }

      function rejectPreset() {
        result.passed = false;
        results.push(result);
        finish(mode === "high" ? "full" : "lite", true);
      }

      function tick(time) {
        if (finished) return;
        if (performance.now() >= deadline) return interrupt();
        frame = requestAnimationFrame(tick);
        // Keep a 60 Hz clock on faster panels. Count a missed frame only if
        // the browser didn't offer a callback during the interval.
        const gap = time - last;
        last = time;
        if (time < next - 2) return;
        next = time >= next + frameMs ? time + frameMs : next + frameMs;
        try {
          if (!scene) {
            begin();
            next = time + frameMs;
          }
          // Attribute this interval to the update we drew on the previous tick.
          if (index > warmup) {
            result[phase].push(gap);
            if (result[phase].filter(ms => ms > frameMs + 2).length > 1) return rejectPreset();
          }
          if (index === warmup + samples) {
            if (phase === "dig") {
              if (editedAt !== null && performance.now() - editedAt > 2 * frameMs + 2) {
                result.terrain.push(performance.now() - editedAt);
              }
              if (result.terrain.filter(ms => ms > 2 * frameMs + 2).length >= 2) return rejectPreset();
              prepareLab(scene);
              phase = "lab";
              index = 0;
            } else {
              result.passed = passes(result);
              results.push(result);
              if (mode === "high") return finish(result.passed ? "high" : "full", true);
              if (!result.passed) return finish("lite", true);
              // Skip allocating a High canvas when there isn't even time for
              // the two replays at the target cadence.
              if (deadline - performance.now() < 2 * (samples + warmup) * frameMs) return interrupt();
              release();
              mode = "high";
              return;
            }
          }
          if (phase === "dig") dig();
          else clean();
          result.peakBytes = Math.max(result.peakBytes, scene.effectStats.peakBytes || 0);
          // Give a cold worker two actual edits to warm up.
          if (phase === "dig" && index < warmup && editedAt !== null) return;
          index++;
        } catch (error) {
          console.warn("Graphics check interrupted", error);
          interrupt();
        }
      }
      if (signal.aborted || document.hidden) return interrupt();
      document.addEventListener("visibilitychange", interrupt);
      signal.addEventListener("abort", interrupt);
      timer = setTimeout(interrupt, deadline - performance.now());
      frame = requestAnimationFrame(tick);
    });
  }

  root.GraphicsCalibration = { read, save, passes, run };
})(window);
