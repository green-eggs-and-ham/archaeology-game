(function registerRecorder(root) {
  "use strict";

  const profiles = {
    sensitive: { frameMs: 25, inputMs: 25, editMs: 35 },
    balanced: { frameMs: 50, inputMs: 50, editMs: 50, repeatMs: 25, withinMs: 1000 },
    severe: { frameMs: 100, inputMs: 100, editMs: 100 }
  };
  const exposure = ["hidden", "partial", "revealed", "collected"];

  class Recorder {
    constructor(host, profile = "balanced", clock = () => performance.now()) {
      this.host = host;
      this.clock = clock;
      this.origin = clock();
      this.trace = new root.GameTrace.Trace();
      this.metrics = new root.GameMetrics();
      this.counts = this.metrics.counts;
      this.profile = profile;
      this.contexts = [];
      this.history = [];
      this.triggers = [];
      this.waits = [];
      this.states = new Map();
      this.jobs = new WeakMap();
      this.stateId = 0;
      this.baseline = this.diagnostics();
      this.terrainBase = host.terrainWorkerSequence || 0;
      this.previewBase = host.siteScene.pipeline.sequence;
      this.saving = false;
      this.stopped = false;
      this.boundary("start");
      this.setProfile(profile);
      this.captureScene();
    }

    now() { return this.clock() - this.origin; }

    event(name, ...fields) {
      if (!this.stopped) this.trace.event(this.now(), name, ...fields);
    }

    note(type, value, durationMs) {
      if (this.history.length < 1024) this.history.push({ timeMs: this.now(), type, value, durationMs });
      else this.counts.droppedContext++;
    }

    setProfile(name) {
      if (!Object.hasOwn(profiles, name)) return;
      this.profile = name;
      this.previousGap = null;
      this.note("profile", name);
      this.event("setting", "profile", name);
    }

    boundary(reason, suspended = false) {
      const m = this.host;
      const now = this.now();
      if (this.inputs) this.event("interruptedInput", now - this.oldest, this.inputs, reason);
      // Opening the panel breaks pacing but a pending grid can still
      // arrive behind it. Only interrupt edits when their view is lost.
      if (!["debug", "panel", "resume"].includes(reason)) this.finishEdits(now, null, reason);
      this.suspended = suspended;
      this.inputs = this.requests = 0;
      this.previousGap = this.lastStart = this.callbackAt = null;
      if (reason !== "scene") this.inputAt = null;
      this.entry = reason === "scene" ? this.inputAt ?? now : null;
      this.lastMap = null;
      this.observePending = suspended && (reason === "debug" || reason === "panel");
      const display = m.display || {};
      const grid = m.currentScene === "trench" && m.activeTrench ? m.trenchLayout().grid : null;
      const context = {
        timeMs: now, reason, scene: m.currentScene, quality: m.performanceMode, ...display,
        pixelWidth: Math.floor(display.width * display.density),
        pixelHeight: Math.floor(display.height * display.density),
        dpr: root.devicePixelRatio || 1, grid, trench: grid ? m.activeTrench.id : null,
        smoothing: m.terrainSmoothingMode, pillar: m.pillarRenderMode, ridge: m.ridgeDirectionMode,
        showDepth: m.showDepthDebug, water: m.bucketOcclusionMode, map: m.mapRenderMode,
        isoOnPause: m.isoOnPause, workerDisabled: m.terrainWorkerDisabled, previewDisabled: m.siteScene.pipeline.workerDisabled
      };
      if (this.contexts.length < 256) this.trace.context = this.contexts.push(context) - 1;
      else { this.trace.context = 65535; this.counts.droppedContext++; }
      this.trace.scene = m.currentScene;
      this.event("boundary", reason);
      if (grid) this.state(m.activeTrench);
    }

    trigger(type, startMs, timeMs, delayMs, profile = this.profile) {
      const manual = type === "manual";
      this.counts[manual ? "manual" : "automatic"]++;
      const trigger = { type, startMs, timeMs, delayMs, profile, context: this.trace.context };
      if (this.triggers.length < 4096) this.triggers.push(trigger);
      else {
        this.counts.droppedTriggers++;
        // Continue sampling the tail of a long session even after a flood
        // of automatic triggers. Never replace a marker with an auto event.
        this.cursor = (this.cursor || 0) % this.triggers.length;
        if (manual || this.triggers[this.cursor].type !== "manual") this.triggers[this.cursor] = trigger;
        this.cursor++;
      }
      this.trace.retain(startMs, timeMs, manual ? 1e9 : Math.max(1, delayMs));
      return trigger;
    }

    mark() {
      if (this.stopped) return;
      const time = this.now();
      this.trigger("manual", time, time, 0);
      this.event("marker", this.counts.manual);
      this.captureScene();
    }

    // A revision owns its bytes. No game objects, pointer positions or
    // transferable bitmaps are retained by the recording.
    state(trench) {
      if (!trench) return null;
      const saved = this.states.get(trench.id);
      if (saved && saved.terrain === trench.terrainRevision && saved.visual === trench.visualRevision) return saved;
      const cells = trench.rows * trench.columns;
      const data = new Uint8Array(cells + trench.artefacts.length);
      for (let i = 0; i < trench.rows; i++) data.set(trench.depths[i], i * trench.columns);
      trench.artefacts.forEach((find, i) => {
        data[cells + i] = exposure.indexOf(find.exposure) << 4;
        if (find.exposure === "partial" || find.exposure === "revealed") {
          for (const q of trench.artefactVisibleQuadrants(find)) data[cells + i] |= 1 << q;
        }
      });
      const state = { id: ++this.stateId, kind: "trench", trench: trench.id, seed: trench.seed,
        terrain: trench.terrainRevision, visual: trench.visualRevision, layers: [...trench.discoveredLayerIds], data };
      this.states.set(trench.id, state);
      return state;
    }

    labState() {
      const find = this.host.activeCleaningArtefact();
      const clean = find?.cleaning;
      if (!clean) return null;
      const n = clean.faces?.front.length || 0;
      const prev = this.lab;
      const reuse = prev && prev.find === find.id && prev.status === clean.status &&
        prev.face === clean.activeFace && prev.location === clean.location && prev.data.length === n * 2;
      let data = reuse ? prev.data : new Float32Array(n * 2);
      for (let i = 0; i < 2 * n; i++) {
        const remaining = Math.fround((i < n ? clean.faces.front[i] : clean.faces.back[i - n]).remaining);
        if (data[i] === remaining) continue;
        if (data === prev?.data) data = data.slice();
        data[i] = remaining;
      }
      if (data !== prev?.data) this.lab = { kind: "lab", id: ++this.stateId, find: find.id,
        status: clean.status, face: clean.activeFace, location: clean.location, data };
      return this.lab;
    }

    captureScene() {
      const m = this.host;
      if (m.currentScene === "site") {
        for (const trench of m.trenches) {
          const record = m.siteScene.pipeline.cache.get(trench.id);
          this.event("map", this.state(trench), record?.terrainRevision, record?.visualRevision);
        }
      } else if (m.currentScene === "cleaning") {
        this.event("lab", this.labState(), m.cleaningTool, m.pointerAction?.type, m.cleaningInventoryPage,
          m.pointerAction?.dunkPhase, m.cleaningInventorySort);
      } else this.captureGrid();
    }

    captureGrid(path = this.host.gridCache?.path) {
      const m = this.host, cache = m.gridCache;
      const overlay = this.state(m.activeTrench);
      const displayed = this.jobs.get(cache) || (overlay.terrain === cache?.revision ? overlay : null);
      if (displayed && cache) this.jobs.set(cache, displayed);
      if (cache && !displayed && !this.jobs.has(cache)) {
        // Recording can begin while a pre-session edit is in flight.
        // Never attach the newest model to an older bitmap.
        this.jobs.set(cache, null);
        this.counts.partialSnapshots++;
        this.event("unknownGrid", cache.revision);
      }
      this.event("grid", path, this.jobId(cache), displayed, overlay,
        this.jobs.get(m.terrainWorkerActive), this.jobs.get(m.terrainWorkerPending),
        m.frameStats.profileRebuilds > this.profilesAtStart, cache?.pixelWidth, cache?.pixelHeight, m.tool, overlay.visual);
      return displayed;
    }

    edited(trench) {
      const at = this.now();
      const previous = this.states.get(trench.id);
      const state = this.state(trench);
      if (previous === state) return;
      let changes = 0;
      if (previous) for (let i = 0; i < trench.rows * trench.columns; i++) changes += state.data[i] !== previous.data[i];
      this.event("edit", previous, state, this.host.tool, changes);
      if (previous?.terrain === state.terrain || this.suspended) return;
      if (this.host.tool === "brush") this.counts.stamps++;
      this.counts.edits++;
      if (this.waits.length >= 256) {
        // Preserve the oldest outstanding stamp even if a worker hangs.
        this.waits.splice(1, 1);
        this.counts.droppedWaits++;
      }
      this.waits.push({ at, state, profile: this.profile });
      this.checkWait(at);
    }

    checkWait(now) {
      const wait = this.waits[0];
      if (!wait || wait.trigger || now - wait.at < profiles[wait.profile].editMs) return;
      wait.trigger = this.trigger("terrain", wait.at, now, now - wait.at, wait.profile);
      this.event("waiting", wait.state, wait.at, now - wait.at);
    }

    finishEdits(now, displayed, interruption) {
      this.checkWait(now);
      this.completed = this.longest = 0;
      let i = 0;
      for (const wait of this.waits) {
        if (!interruption && (!displayed || wait.state.trench !== displayed.trench || wait.state.terrain > displayed.terrain)) break;
        const delay = now - wait.at;
        if (interruption) this.counts.interrupted++;
        else {
          this.metrics.edit.add(delay);
          this.longest = Math.max(this.longest, delay);
          this.completed++;
        }
        if (!wait.trigger && delay >= profiles[wait.profile].editMs) {
          wait.trigger = this.trigger("terrain", wait.at, now, delay, wait.profile);
        }
        if (wait.trigger) {
          wait.trigger.timeMs = now;
          wait.trigger.delayMs = delay;
          this.trace.retain(wait.at, now, delay);
        }
        this.event("waitEnd", wait.state, wait.at, delay, interruption || "drawn", displayed);
        i++;
      }
      if (i) this.waits.splice(0, i);
    }

    inputStart(event) {
      if (this.suspended) return;
      this.inputAt = this.now();
      this.stampsAtStart = this.counts.stamps;
      const delta = this.inputAt + this.origin - event.timeStamp;
      this.dispatchDelay = event.timeStamp > 0 && delta >= 0 && delta < 60000 ? delta : null;
    }

    inputEnd(action) {
      if (this.inputAt == null) return;
      const now = this.now();
      this.counts.inputs++;
      if (this.dispatchDelay != null) this.metrics.dispatch.add(this.dispatchDelay);
      this.event("input", action, now - this.inputAt, this.dispatchDelay, this.counts.stamps - this.stampsAtStart);
      if (this.requests) {
        if (this.inputs++ === 0) this.oldest = this.inputAt;
        this.newest = this.inputAt;
      }
      this.inputAt = null;
      this.checkWait(now);
    }

    request(reason) {
      if (this.suspended) return;
      if (!this.requests) {
        this.requestAt = this.now();
        this.reason = reason || (this.inputAt != null ? "input" : this.drawing ? "effect" : "game");
        // No pending redraw after a draw means p5 sleeps. Only bridge a
        // short input gap, or a request made while the draw was running.
        this.continuing = this.drawing || (this.lastStart != null && this.inputAt != null &&
          this.inputAt - this.lastEnd <= 20);
      }
      this.event("request", reason || this.reason, this.requests++ > 0);
    }

    callback() {
      if (this.suspended) return;
      this.callbackAt = this.now();
      this.event("callback", this.requests);
    }

    beginDraw() {
      if (this.suspended) return;
      const now = this.now();
      const frame = this.frame ||= {};
      frame.start = now;
      frame.gap = this.lastStart != null && this.requests && this.continuing ? now - this.lastStart : 0;
      frame.requests = this.requests;
      frame.requestMs = this.requests ? now - this.requestAt : null;
      frame.reason = this.callbackAt == null ? "direct" : this.reason;
      frame.callbackMs = this.callbackAt == null ? null : now - this.callbackAt;
      frame.inputs = this.inputs;
      frame.oldest = this.oldest;
      frame.newest = this.newest;
      this.callbackAt = null;
      this.inputs = this.requests = 0;
      this.drawing = true;
      this.path = null;
      this.profilesAtStart = this.host.frameStats.profileRebuilds;
      this.inventoryAtStart = this.host.frameStats.inventoryRebuilds;
    }

    endDraw(finished) {
      if (!this.drawing) {
        if (finished && this.observePending && this.waits.length && this.host.gridCache?.path !== "preview") {
          this.finishEdits(this.now(), this.captureGrid());
        }
        return;
      }
      this.drawing = false;
      const m = this.host, f = this.frame, now = this.now(), cost = now - f.start;
      if (!finished) {
        this.event("abandonedDraw", cost);
        this.boundary("aborted");
        return;
      }
      const ready = m.currentScene !== "site" || m.mapTiles.length > 0 || m.siteScene.isReady();
      const oldest = f.inputs ? now - f.oldest : null, newest = f.inputs ? now - f.newest : null;
      this.event("draw", f.start, cost, f.gap || null, !!f.gap, f.requestMs, f.requests, f.callbackMs,
        oldest, newest, f.inputs, f.reason);
      const entryDraw = this.entry != null;
      if (entryDraw) {
        this.event("scene", now - this.entry, !!ready);
        if (ready) {
          this.note("entry", m.currentScene, now - this.entry);
          if (now - this.entry >= profiles[this.profile].inputMs) {
            this.trigger("scene", this.entry, now, now - this.entry);
          }
          this.entry = null;
        }
      }
      let grid;
      if (m.currentScene === "trench") grid = this.captureGrid(this.path || m.gridCache?.path);
      else {
        this.path = m.currentScene === "site" ? "map" : "lab";
        if (this.path === "lab" || !this.lastMap || now - this.lastMap > 1000 || entryDraw || !ready) {
          this.captureScene();
          if (this.path === "map") this.lastMap = now;
        }
      }
      this.event("effects", m.brushParticles.length, m.depositedClumps.length, m.collectionFlights.length,
        m.cleaningWaterDrops.length, m.cleaningRipples.length, m.cleaningDirtParticles.length,
        m.frameStats.inventoryRebuilds > this.inventoryAtStart, this.saving);
      this.finishEdits(now, m.gridCache?.path === "preview" ? null : grid);
      const limit = profiles[this.profile];
      if (f.gap >= limit.frameMs) this.trigger("frame", this.lastStart, f.start, f.gap);
      else if (f.gap >= limit.repeatMs && this.previousGap != null && f.start - this.previousGap <= limit.withinMs) {
        this.trigger("repeated", this.lastStart, f.start, f.gap);
      }
      if (f.gap >= limit.repeatMs) this.previousGap = f.start;
      if (f.inputs && !entryDraw) {
        this.metrics.input.add(oldest);
        if (oldest >= limit.inputMs) this.trigger("input", f.oldest, now, oldest);
      }
      this.metrics.sample(now, this.trace.context, this.path, f.gap, entryDraw ? 0 : oldest || 0, this.longest, this.completed, cost, this.saving);
      this.lastStart = ready ? f.start : null;
      this.lastEnd = now;
    }

    jobId(job, preview = false) {
      if (!job?.jobId) return null;
      return Math.max(0, job.jobId - (preview ? this.previewBase : this.terrainBase));
    }

    queued(request) {
      const state = this.state(request.trench);
      this.jobs.set(request, state);
      request.queuedMs = this.now();
      this.event("terrainQueue", state, request.terrainRevision);
    }

    sent(payload, trench, start, path, queued = start) {
      const state = this.state(trench);
      this.jobs.set(payload, state);
      this.event("terrainSend", this.jobId(payload), state, Math.max(0, start - queued), this.now() - start,
        path, payload.pixelWidth, payload.pixelHeight);
    }

    result(job, result, status, roundTrip) {
      const state = this.jobs.get(job);
      if (state && result) this.jobs.set(result, state);
      const t = result?.timings;
      this.event("terrainResult", this.jobId(job), status, roundTrip, t?.total, result?.transferMs,
        t?.field, t?.topology, t?.ambient, t?.composite, state);
      this.checkWait(this.now());
    }

    dropped(job, reason) {
      if (job) this.event("terrainDrop", this.jobId(job), this.jobs.get(job), reason);
    }

    adopted(cache, job) {
      const state = this.jobs.get(job);
      if (state) this.jobs.set(cache, state);
      this.path = cache.path;
    }

    preview(request, trench, path) {
      this.event("previewSend", this.jobId(request, true), this.state(trench), request.origin, path,
        request.dispatchedAt - request.queuedAt, request.sourceWidth);
    }

    previewResult(job, status, result, latency) {
      this.event("previewResult", this.jobId(job, true), status, result?.computeMs, latency,
        result?.maxChunkMs, result?.rebuilt);
    }

    stop() {
      if (this.stopped) return;
      this.boundary("stop", true);
      this.note("export", "freeze");
      this.duration = this.now();
      this.stopped = true;
    }

    diagnostics() {
      const { terrainStats: grid, previewStats: map, frameStats: frame } = this.host;
      return {
        terrainSent: grid.workerDispatches, terrainCompleted: grid.workerCompleted,
        terrainStale: grid.workerStaleResults, terrainFallbacks: grid.workerFallbacks,
        profileRebuilds: frame.profileRebuilds, inventoryRebuilds: frame.inventoryRebuilds,
        previewRebuilds: map.terrainRebuilds, previewCompositions: map.compositions,
        previewCancelled: map.cancelledJobs, previewFallbacks: map.fallbacks, previewStale: map.staleResults
      };
    }

    pack() {
      const rendering = this.diagnostics();
      for (const key of Object.keys(rendering)) rendering[key] -= this.baseline[key];
      const { columns, rows, maxDepth, depthResolutionScale } = this.host.config.trench;
      return {
        format: "archaeology-telemetry", version: 1, build: "0.2.0+telemetry.1", units: "ms",
        config: { columns, rows, maxDepth, depthResolutionScale, previewVersion: root.TrenchPreviewGraphics?.VERSION },
        durationMs: this.duration ?? this.now(), complete: this.stopped, profiles, rendering,
        contexts: this.contexts.slice(), history: this.history.slice(), ...this.metrics.report(),
        triggers: this.triggers.map(t => ({ ...t })), trace: this.trace.pack(),
        loss: { partialSnapshots: this.counts.partialSnapshots, triggers: this.counts.droppedTriggers, waits: this.counts.droppedWaits, context: this.counts.droppedContext }
      };
    }
  }
  root.GameRecorder = Recorder;
})(window);
