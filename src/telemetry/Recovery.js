(function registerRecovery(root) {
  "use strict";

  // One atomic replacement. An aborted write cannot expose half a session.
  function transaction(action, checkpoint) {
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open("archaeology-telemetry", 1);
      let tx, expired = false;
      const timeout = setTimeout(() => {
        expired = true;
        try { tx?.abort(); } catch { /* Already closed. */ }
        reject(new Error("Recovery timed out"));
      }, 5000);
      function fail() {
        expired = true;
        clearTimeout(timeout);
        reject(new Error("Recovery storage unavailable"));
      }
      request.onblocked = request.onerror = fail;
      request.onupgradeneeded = () => request.result.createObjectStore("recordings");
      request.onsuccess = () => {
        const db = request.result;
        try {
          if (expired) return;
          tx = db.transaction("recordings", action === "get" ? "readonly" : "readwrite");
          const store = tx.objectStore("recordings");
          const op = action === "put" ? store.put(checkpoint, "latest") : store[action]("latest");
          tx.onabort = fail;
          tx.oncomplete = () => {
            clearTimeout(timeout);
            resolve(op.result);
          };
        } catch { fail(); }
        finally { db.close(); }
      };
    });
  }

  class Recovery {
    constructor(host, store = transaction) {
      this.host = host;
      this.store = store;
      this.timer = null;
      this.lastSaved = null;
      this.failure = false;
      this.pending = null;
      this.savedEvents = 0;
    }

    async load() {
      try {
        const checkpoint = await this.store("get");
        if (checkpoint?.version === 1 && checkpoint.trace) {
          this.lastSaved = checkpoint.recovery.savedAt;
          return checkpoint;
        }
      } catch { this.failure = true; }
      return null;
    }

    quiet() {
      const m = this.host, iso = m.siteScene.pipeline;
      return !document.hidden && !m.pointerAction && !m.pointer?.pressed && !m.frameRequestPending &&
        !m.terrainWorkerActive && !m.terrainWorkerPending && !m.terrainWorkerResult &&
        !iso.active && iso.debounce == null && !m.telemetry?.drawing && !m.telemetry?.waits.length;
    }

    schedule(recorder, delay = 30000) {
      this.cancel();
      if (this.failure || recorder.stopped) return;
      this.timer = setTimeout(async () => {
        this.timer = null;
        if (recorder.stopped) return;
        if (recorder.trace.total === this.savedEvents || !this.quiet()) {
          this.schedule(recorder, 1000);
          return;
        }
        await this.save(recorder);
        this.schedule(recorder);
      }, delay);
    }

    cancel() {
      clearTimeout(this.timer);
      this.timer = null;
    }

    async save(recorder) {
      if (this.pending) await this.pending;
      if (!recorder.stopped && !this.quiet()) return;
      const began = recorder.now();
      recorder.saving = true;
      recorder.event("save", "start", 0);
      const checkpoint = recorder.pack();
      checkpoint.recovery = { savedAt: Date.now(), recovered: false };
      const events = recorder.trace.total;
      if (!this.failure) {
        this.pending = this.store("put", checkpoint).then(() => {
          this.lastSaved = checkpoint.recovery.savedAt;
        }).catch(() => { this.failure = true; });
        await this.pending;
        this.pending = null;
      }
      const duration = recorder.now() - began;
      const status = this.failure ? "unavailable" : "complete";
      recorder.saving = false;
      recorder.note("save", status, duration);
      recorder.event("save", status, duration);
      this.savedEvents = events + 1;
      checkpoint.recovery = { savedAt: this.lastSaved, recovered: false, status };
      return checkpoint;
    }

    async clear() {
      this.cancel();
      if (this.pending) await this.pending;
      try {
        await this.store("delete");
        this.failure = false;
      } catch {
        this.failure = true;
        if (this.lastSaved) return false;
      }
      this.lastSaved = null;
      this.savedEvents = 0;
      return true;
    }
  }
  root.TelemetryRecovery = Recovery;
})(window);
