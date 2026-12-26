(function registerMetrics(root) {
  "use strict";

  // Keep exact totals and an exact slow tail. Histograms have 0.1 ms bins
  // up to 1 s, then 10 ms bins up to 60 s. Never clamp the maximum.
  class Distribution {
    constructor(tail = 0) {
      this.bins = new Uint32Array(15901);
      this.tail = new Float64Array(tail);
      this.count = this.total = this.max = 0;
    }

    add(ms) {
      this.count++;
      this.total += ms;
      this.max = Math.max(this.max, ms);
      const bin = ms < 1000 ? Math.floor(ms * 10) : Math.min(15900, 9900 + Math.floor(ms / 10));
      this.bins[bin]++;
      const heap = this.tail;
      if (!heap.length) return;
      if (this.count <= heap.length) {
        let i = this.count - 1;
        while (i && heap[(i - 1) >> 1] > ms) {
          heap[i] = heap[(i - 1) >> 1];
          i = (i - 1) >> 1;
        }
        heap[i] = ms;
      } else if (ms > heap[0]) {
        let i = 0;
        while (2 * i + 1 < heap.length) {
          let child = 2 * i + 1;
          if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
          if (heap[child] >= ms) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = ms;
      }
    }

    percentile(fraction) {
      let n = Math.ceil(fraction * this.count);
      if (!n) return null;
      for (let i = 0; i < this.bins.length; i++) {
        n -= this.bins[i];
        if (n <= 0) return i < 10000 ? i / 10 : (i - 9900) * 10;
      }
    }

    report() {
      return { count: this.count, totalMs: this.total, maxMs: this.max,
        p50Ms: this.percentile(0.5), p95Ms: this.percentile(0.95), p99Ms: this.percentile(0.99),
        over60s: this.bins[15900] };
    }

    pacing() {
      const n = Math.ceil(this.count / 100);
      const exact = n <= this.tail.length;
      const samples = this.tail.slice(0, Math.min(this.count, this.tail.length));
      samples.sort();
      const slow = exact ? samples.subarray(samples.length - n).reduce((a, b) => a + b, 0) : 0;
      return { ...this.report(), averageFps: this.total ? 1000 * this.count / this.total : null,
        low1Fps: slow ? 1000 * n / slow : null, shortSample: this.count < 1000, tailExceeded: !exact };
    }
  }

  const keys = ["fromMs", "toMs", "context", "path", "frames", "activeMs", "maxGapMs", "maxInputMs",
    "maxEditMs", "edits", "draws", "maxDrawMs", "saveOverlap"];
  const stride = keys.length;
  const paths = ["none", "cache", "worker", "local", "preview", "fallback", "map", "lab", "mixed"];

  class Metrics {
    constructor() {
      this.frame = new Distribution(8192);
      this.input = new Distribution();
      this.edit = new Distribution();
      this.draw = new Distribution();
      this.dispatch = new Distribution();
      this.buckets = new Float64Array(2048 * stride);
      this.offset = -stride;
      this.duration = 1000;
      this.byPath = new Map();
      this.counts = { inputs: 0, stamps: 0, edits: 0, interrupted: 0, missed: 0, wakes: 0,
        manual: 0, automatic: 0, partialSnapshots: 0, droppedTriggers: 0, droppedWaits: 0, droppedContext: 0 };
    }

    compact() {
      const b = this.buckets;
      for (let i = 0; i < b.length; i += 2 * stride) {
        const to = i / 2;
        b[to] = b[i];
        b[to + 1] = b[i + stride + 1];
        for (let k = 2; k < stride; k++) {
          const a = b[i + k], c = b[i + stride + k];
          if (k === 2 || k === 3) b[to + k] = a === c ? a : -1;
          else if (k === 4 || k === 5 || k === 9 || k === 10) b[to + k] = a + c;
          else b[to + k] = Math.max(a, c);
        }
      }
      this.offset = b.length / 2 - stride;
      this.duration *= 2;
    }

    sample(time, context, path, gap, input, wait, edits, draw, saving) {
      const b = this.buckets;
      let i = this.offset;
      const mode = paths.indexOf(path);
      const id = context * paths.length + mode;
      let group = this.byPath.get(id);
      if (!group) {
        group = { context, path, draws: 0, drawMs: 0, maxDrawMs: 0, maxGapMs: 0, maxEditMs: 0 };
        this.byPath.set(id, group);
      }
      group.draws++;
      group.drawMs += draw;
      group.maxDrawMs = Math.max(group.maxDrawMs, draw);
      group.maxGapMs = Math.max(group.maxGapMs, gap);
      group.maxEditMs = Math.max(group.maxEditMs, wait);
      if (i < 0 || time - b[i] >= this.duration || b[i + 2] !== context) {
        if (i + stride >= b.length) this.compact();
        i = this.offset += stride;
        b.fill(0, i, i + stride);
        b[i] = time;
        b[i + 2] = context;
        b[i + 3] = mode;
      }
      b[i + 1] = time;
      if (b[i + 3] !== mode) b[i + 3] = paths.indexOf("mixed");
      if (gap > 0) {
        this.frame.add(gap);
        if (gap >= 25) this.counts.missed++;
        b[i + 4]++;
        b[i + 5] += gap;
        b[i + 6] = Math.max(b[i + 6], gap);
      } else this.counts.wakes++;
      b[i + 7] = Math.max(b[i + 7], input);
      b[i + 8] = Math.max(b[i + 8], wait);
      b[i + 9] += edits;
      b[i + 10]++;
      b[i + 11] = Math.max(b[i + 11], draw);
      if (saving) b[i + 12] = 1;
      this.draw.add(draw);
    }

    report() {
      return {
        summary: { ...this.counts, frames: this.frame.pacing(), input: this.input.report(),
          terrain: this.edit.report(), draw: this.draw.report(), eventDelay: this.dispatch.report() },
        byPath: Array.from(this.byPath.values(), group => ({ ...group })),
        buckets: { keys, paths, widthMs: this.duration, values: Array.from(this.buckets.subarray(0, this.offset + stride)) }
      };
    }
  }
  root.GameMetrics = Metrics;
})(window);
