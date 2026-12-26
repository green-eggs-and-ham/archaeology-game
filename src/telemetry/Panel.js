(function registerPanel(root) {
  "use strict";

  const control = id => document.getElementById("telemetry-" + id);
  const ms = value => value == null ? "—" : value.toFixed(1) + " ms";
  const fps = value => value == null ? "—" : value.toFixed(1);
  const elapsed = ms => Math.floor(ms / 60000) + "m " + Math.floor(ms / 1000) % 60 + "s";

  function shareFile(json, name, nav = navigator) {
    if (!nav.share || !nav.canShare || typeof File !== "function") return null;
    for (const [extension, type] of [["json", "application/json"], ["txt", "text/plain"]]) {
      try {
        const file = new File([json], name + "." + extension, { type });
        if (nav.canShare({ files: [file] })) return file;
      } catch { /* Fall through to the next format. */ }
    }
    return null;
  }

  class TelemetryPanel {
    constructor(host) {
      this.host = host;
      this.recovery = new root.TelemetryRecovery(host);
      this.dialog = control("panel");
      this.marker = control("marker");
      this.profile = control("profile");
      this.dialog.addEventListener("close", () => this.boundary("resume"));
      // A browser may synthesize a click at the release position even
      // when the tap started on the canvas. Accept keyboard clicks too.
      this.dialog.addEventListener("pointerdown", () => { this.panelPress = true; });
      this.dialog.addEventListener("click", event => {
        if (!this.panelPress && event.detail) {
          event.preventDefault();
          event.stopPropagation();
        }
        this.panelPress = false;
      }, true);
      this.profile.addEventListener("change", () => {
        this.host.telemetry?.setProfile(this.profile.value);
        this.update();
      });
      control("record").addEventListener("click", () => this.host.telemetry ? this.stop() : this.start());
      control("clear").addEventListener("click", () => this.clear());
      control("share").addEventListener("click", () => this.share());
      control("copy").addEventListener("click", () => {
        const output = control("text");
        output.hidden = false;
        output.value = this.json;
        output.focus();
        output.select();
        output.setSelectionRange(0, output.value.length);
      });
      // A secondary touch need not generate a click. Keep its pointer
      // entirely outside p5's captured canvas pointer and suppress duplicates.
      this.marker.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        this.mark();
      });
      this.marker.addEventListener("click", event => { if (!event.detail) this.mark(); });
      document.addEventListener("visibilitychange", () => this.boundary(document.hidden ? "hidden" : "visible"));
      root.addEventListener("pagehide", () => this.boundary("pagehide"));
      root.addEventListener("pageshow", event => { if (event.persisted) this.boundary("pageshow"); });
    }

    boundary(reason) {
      this.host.telemetry?.boundary(reason, document.hidden || reason === "pagehide" ||
        this.dialog.open || this.host.debugMenuOpen);
    }

    async open() {
      this.panelPress = false;
      this.dialog.showModal();
      this.dialog.scrollTop = 0;
      this.boundary("panel");
      this.confirmClear = false;
      this.notice = "";
      if (!this.loaded && !this.busy) {
        this.busy = true;
        this.update();
        const prior = await this.recovery.load();
        if (prior) {
          prior.recovery.recovered = true;
          this.prepare(prior);
        }
        this.busy = false;
        this.loaded = true;
      }
      this.update();
    }

    start() {
      if (this.report || this.busy || this.host.telemetry) return;
      const recorder = this.host.telemetry = new root.GameRecorder(this.host, this.profile.value);
      this.recovery.schedule(recorder);
      this.marker.hidden = false;
      this.marker.textContent = "Mark stutter";
      this.dialog.close();
    }

    mark() {
      const recorder = this.host.telemetry;
      if (!recorder) return;
      recorder.mark();
      this.marker.textContent = "Marked · " + recorder.counts.manual;
      this.marker.classList.add("marked");
      clearTimeout(this.feedback);
      this.feedback = setTimeout(() => {
        this.marker.textContent = "Mark stutter";
        this.marker.classList.remove("marked");
      }, 900);
    }

    async stop() {
      const recorder = this.host.telemetry;
      this.host.telemetry = null;
      recorder.stop();
      this.recovery.cancel();
      this.marker.hidden = true;
      this.busy = true;
      this.update();
      // Freeze before doing any formatting, sorting or file work. The share
      // action below runs on a separate, fresh user gesture.
      const checkpoint = await this.recovery.save(recorder);
      this.prepare(checkpoint);
      this.busy = false;
      this.update();
    }

    prepare(checkpoint) {
      this.report = root.GameTrace.expand(checkpoint);
      this.json = JSON.stringify(this.report);
      // The frozen file is the source of truth for all export options.
      // Don't retain a second expanded event graph while playing.
      const { incidents, summary: stats, history, recovery, loss, complete } = this.report;
      this.report = { incidentCount: incidents.length, summary: stats, history, recovery, loss, complete };
      const name = "dig-site-" + new Date(checkpoint.recovery.savedAt || Date.now()).toISOString().replace(/[:.]/g, "-");
      this.file = shareFile(this.json, name);
      const link = control("download");
      link.download = name + ".json";
      link.href = URL.createObjectURL(new Blob([this.json], { type: "application/json" }));
      this.profile.value = this.report.history.filter(h => h.type === "profile").pop()?.value || "balanced";
      const s = this.report.summary;
      const fields = {
        "Active play": elapsed(s.frames.totalMs), "Average FPS": fps(s.frames.averageFps),
        "1% low FPS": fps(s.frames.low1Fps), "Worst frame": ms(s.frames.count ? s.frames.maxMs : null),
        "Input to draw": ms(s.input.count ? s.input.maxMs : null), "Edit to grid": ms(s.terrain.count ? s.terrain.maxMs : null),
        "Auto triggers": s.automatic, "Manual marks": s.manual, "Incidents": this.report.incidentCount
      };
      const summary = control("stats");
      summary.replaceChildren();
      for (const [label, value] of Object.entries(fields)) {
        const cell = document.createElement("div");
        const title = document.createElement("dt"), result = document.createElement("dd");
        title.textContent = label;
        result.textContent = value;
        cell.append(title, result);
        summary.append(cell);
      }
    }

    async share() {
      if (!this.file) return;
      try {
        await navigator.share({ files: [this.file] });
        this.notice = "Recording retained for another export.";
      } catch (error) {
        this.notice = error.name === "AbortError" ? "Sharing cancelled. Recording retained." :
          "Sharing unavailable. Download the file or select the JSON text.";
      }
      this.update();
    }

    async clear() {
      if (!this.confirmClear) {
        this.confirmClear = true;
        this.notice = "Clearing deletes this recording and its recovery copy.";
        this.update();
        return;
      }
      this.busy = true;
      this.update();
      if (await this.recovery.clear()) {
        URL.revokeObjectURL(control("download").href);
        control("download").removeAttribute("href");
        control("text").value = "";
        control("text").hidden = true;
        this.json = this.report = this.file = null;
        this.notice = "Recording cleared.";
      } else this.notice = "Could not remove the saved copy. Try again.";
      this.confirmClear = this.busy = false;
      this.update();
    }

    update() {
      const recorder = this.host.telemetry, report = this.report;
      const recovered = report?.recovery.recovered;
      control("state").textContent = this.busy ? "Preparing…" : recorder ? "Recording" :
        recovered ? "Recovered" : report ? "Stopped" : "Off";
      control("record").hidden = !!report;
      control("record").disabled = !!this.busy;
      control("record").textContent = recorder ? "Stop & review" : "Start recording";
      control("settings").hidden = !!report;
      control("review").hidden = !report;
      control("share").hidden = !this.file;
      control("clear").disabled = !!this.busy;
      control("clear").textContent = this.confirmClear ? "Confirm deletion" : "Clear recording";
      control("rule").textContent = {
        sensitive: "Capture frame or input delays from 25 ms and terrain delays from 35 ms.",
        balanced: "Capture delays from 50 ms or two slow frames of 25 ms or more in one second.",
        severe: "Capture frame, input or terrain delays from 100 ms."
      }[this.profile.value];
      const notes = [];
      if (recorder) notes.push(recorder.counts.manual + " marked · " + recorder.counts.automatic + " automatic triggers.");
      if (report) {
        const frames = report.summary.frames;
        notes.push(frames.count + " active intervals. Input and terrain times show the longest waits.");
        if (frames.shortSample) notes.push("Short sample. Aim for 1,000 intervals to judge the 1% low.");
        if (frames.tailExceeded) notes.push("Session too long to calculate an exact 1% low.");
        if (Object.values(report.loss).some(Boolean)) notes.push("Some detail was dropped. See the export for gaps.");
        if (!report.complete) notes.push("Recovered through the last save. Later activity may be missing.");
      }
      if (this.recovery.lastSaved) notes.push("Saved locally at " + new Date(this.recovery.lastSaved).toLocaleTimeString() + ".");
      if (this.recovery.failure) notes.push("Recovery unavailable. Export before leaving this page.");
      control("status").textContent = [this.notice, ...notes].filter(Boolean).join(" ");
    }
  }

  root.TelemetryPanel = TelemetryPanel;
  TelemetryPanel.shareFile = shareFile;
})(window);
