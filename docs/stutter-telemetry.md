# Stutter telemetry

## Taking a recording on iPhone

1. Open **••• → Telemetry**. Recording starts off. Use **Balanced** for a first test at High.
2. Tap **Start recording**. Brush, shovel, visit the Finds Lab, clean a find, return to the map and try a second trench. The red dot on **Mark stutter** indicates that recording is active.
3. Tap **Mark stutter** when you notice a hitch. You can finish a gesture first or tap with a second finger. Changing sensitivity during a run keeps earlier measurements.
4. Open **••• → Telemetry → Stop & review**. Aim for at least 1,000 active intervals. Idle time and open menus do not contribute to this count.
5. Tap **Share** and choose Files or AirDrop. When JSON files cannot be shared, the same JSON may be offered as a text file. **Download JSON** and **Select text** are available as alternatives. Check the saved file opens before using **Clear recording** and **Confirm deletion**.

Run Safari and Home Screen tests separately. Each launch may have its own storage. Open Telemetry in the same launch mode after a reload to export the most recent complete local save. A recovery copy restores only the recording. It cannot resume a dig. Clearing also removes the local recovery copy.

There are no uploads or raw pointer paths. A recording contains game state, rendering settings, relative times, a local save timestamp and diagnostics. Share the file only with people who should see that information.

## What triggers a capture

| Profile | Active frame gap | Input to draw | Edit to grid | Additional rule |
| --- | ---: | ---: | ---: | --- |
| Sensitive | ≥25 ms | ≥25 ms | ≥35 ms | |
| Balanced | ≥50 ms | ≥50 ms | ≥50 ms | Two active gaps of at least 25 ms within 1 second |
| Severe only | ≥100 ms | ≥100 ms | ≥100 ms | |

Changes apply to new measurements. An edit already in flight keeps its original threshold. Entry to a scene uses the input threshold and is reported separately. A manual mark always requests detail. Overlapping windows share one incident, so a single incident can contain several triggers.

## Reading a version 1 export

- All event times are elapsed main-thread milliseconds. A worker supplies durations. Match the worker type and recording-local job number to its send and result. Job 0 denotes work that predates the recording. The difference between round trip and compute can include scheduling, copying and message delivery.
- `summary.frames` measures intervals between actual draw starts with continuing demand. This includes requests issued during drawing and input arriving within 20 ms of the previous draw ending. A pending request stays eligible through a stall. Isolated wake-ups, sleeping between worker jobs, menu draws and interrupted intervals are excluded. A direct draw consumes an outstanding request once.
- Average FPS is 1,000 times the active interval count divided by total active milliseconds. The 1% low is 1,000 divided by the mean duration of the slowest 1% of active intervals, rounding the count up. The exact tail holds 8,192 samples. Beyond 819,200 intervals the report flags the limit and omits the 1% low. Percentiles use lower bin edges at 0.1 ms resolution up to 1 s, then 10 ms up to 60 s. The maximum is exact.
- `summary.input` starts at the oldest handler contributing to a responsive draw. The event also includes the newest input delay, coalesced count and separate event dispatch delays where timestamps agree. `summary.terrain` ends at the first completed draw containing that edit or a later cumulative revision. An old worker response, overlay refresh or temporary simplified grid cannot end an edit wait. Interrupted waits have a reason. These are software timings. They cannot establish physical display latency or identify thermal throttling, GPU load or garbage collection on their own.
- `contexts` records scene boundaries, software settings and display dimensions. `byPath` separates cache, worker, local, temporary, fallback, map and lab draws. `rendering` holds counter changes since Start. `history` includes sensitivity, entry and recovery activity. `buckets.values` is a flat array with the stride and column order given by `buckets.keys`. Older buckets are combined in pairs under pressure. A negative category indicates a mixture.
- Follow a brush edit through `edit`, `terrainQueue`, `terrainSend`, `terrainResult`, `grid` and `waitEnd`. A grid can reference four immutable states for the displayed image, live overlay, active work and queued work. Resolve them in `states`. Cell indices run left to right, then top to bottom. Recreate the matching seeded trench in the same build, restore depths, discovered layers and find exposures by index, then use the context's grid and render settings. The Lab records both faces' remaining dirt, workflow status including wetness, drag phase, tool and inventory page. Map preparation and concurrent preview work use separate preview job IDs.
- Keep an eye on `loss`, `incidents[].missing` and `summary.interrupted`. The recorder aims for five seconds before each trigger and two seconds after it. Stop seals the available portion immediately. With sustained overload the recorder prioritises manual detail, slow events and scene coverage. Summary statistics are independent of event retention. The trigger log caps at 4,096 entries and the outstanding edit list at 256, preserving the earliest unresolved edit. Loss counters disclose any truncation.
- The recorder uses 60 pages of 256 numeric rows and up to 32 referenced snapshots per page. Eighteen pages roll through recent history. With the current terrain and Lab configuration the page rows, maximum snapshot payloads, metric arrays and pending edit payloads fit the 4 MiB buffer target. JavaScript objects, the game, storage cloning and export have separate memory costs.
- IndexedDB checkpoints become due after 30 seconds of activity. Saving waits for idle gestures, frame requests and rendering jobs. One transaction replaces the last complete checkpoint. A failed write leaves the previous one available and the live recording stays in memory. A recovery may omit everything since the last successful save.

## Reproduction

Use a disposable tab at 375 × 667 CSS pixels, DPR 2, High. Load [the benchmark script](../scripts/benchmark-telemetry.js) into the running page, including when testing the baseline. Reload between runs. The stroke and first-edit tests change the dig.

```js
await TelemetryBenchmark.stroke(true, 1024)
```

Use `false` on the candidate and on v0.2.0 for comparison. The harness drives a fixed zigzag and measures draw starts, the wait from input to the first up-to-date grid, recorder calls and idle redraws. It wraps recorder callbacks for measurement. `TelemetryBenchmark.refit()` alternates between 375 and 381 logical pixels, skipping the first two fits. `await TelemetryBenchmark.firstEdit()` alternates preloaded and deferred workers with a 250 ms delay after entry. Keep the tab visible. These desktop workloads do not reproduce phone hardware.

## Local verification

Desktop headless Chromium and WebKit used the High phone viewport specified above. Two shorter 240-tick runs per setting went in forward and reverse order. The longer check below used one 1,024-tick run per setting, with 1,022 measured draw intervals and 365 edits each. These figures are a check for large regressions. The small variations between runs are not evidence of an FPS improvement.

| Browser | Build | Frame p95 / p99 (ms) | 1% low (FPS) | Edit wait p95 (ms) |
| --- | --- | ---: | ---: | ---: |
| Chromium | v0.2.0 | 17.1 / 17.5 | 56.9 | 34.3 |
| Chromium | Off | 17.2 / 17.6 | 56.0 | 34.3 |
| Chromium | On | 17.2 / 17.5 | 56.6 | 34.6 |
| WebKit | v0.2.0 | 17 / 18 | 54.2 | 35 |
| WebKit | Off | 17 / 18 | 53.7 | 35 |
| WebKit | On | 17 / 18 | 54.2 | 35 |

No extra idle draws appeared in the 250 ms idle checks. Chromium reported 0.1 ms p95 and 0.2 ms p99 in recorder callbacks per frame. WebKit's whole-millisecond timer produced p95 readings of 0 or 1 ms. This cannot verify the 0.5 ms overhead target in WebKit. Checkpoint runs recovered a manual mark and dig state on reload after the first 30-second save. The small test sessions took about 2–4 ms for that save. Real recordings and phones can take longer.

### Two targeted performance changes

- **Map resize.** The same horizontal weights were calculated in every row, and High could filter overlapping source rows repeatedly. Reusing coefficients and a bounded row cache reduced the median time to refit nine previews from 31.2 to 9.9 ms in Chromium and 24 to 10 ms in WebKit. All nine fitted bitmap checksums matched the baseline at both sizes in each browser. This measures the filtering and drawing loop alone.
- **First brush stamp.** High now starts its terrain worker when entering a trench while keeping the full-detail initial local draw. With nine first edits per case and 250 ms to look at the trench, median first-edit latency went from 41 to 33 ms in WebKit and from 49.0 to 48.3 ms in Chromium. Improvement depends on startup and browser scheduling. Calibration keeps its own workload.

Desktop checks included a simulated standalone launch, unavailable workers and storage, download and JSON parsing, and a simulated cancelled share. The physical iPhone 8, the native share sheet, real Home Screen storage and battery behaviour still require on-device testing.
