# Graphics quality and fullscreen measurements

These measurements predate the adoption of half-resolution shadows in Medium. The Medium figures below use the original full-resolution shadows for comparison.

Measurements used this Mac with headless Chromium 153.0.8010.12 and WebKit 26.6. Phone sizes describe the viewport and pixel ratio. These runs used desktop processors without CPU throttling. Physical iPhone 8 performance, thermal behaviour, Safari toolbar transitions and Home Screen launch still need hardware testing.

## Excavation

The comparison uses [v0.1.0](https://github.com/green-eggs-and-ham/archaeology-game/tree/1d01106805758df16ee4fb72e8b8f0e2c4b97339) and the new Medium and High settings. Each Chromium case used three warm-ups followed by 20 measured terrain revisions. The fixtures isolate terrain by removing finds. Each cell in the timing columns gives the median / nearest-rank 95th percentile in milliseconds.

- Worker measures the renderer in the excavation worker.
- New grid frame measures the main thread drawing the complete scene with a finished worker result. The old version copied the grid back out of the display canvas here.
- Edit to grid measures from changing a revision until the draw containing it finishes. This includes frame scheduling and worker latency. It excludes presentation by the operating system.
- Cached frame measures the following redraw with no terrain change. The site preview rebuild counter stayed at nine throughout each replay, all from initial preparation.

### Phone viewport, 375 × 500 at 2×

| Preset | Terrain | Worker | New grid frame | Edit to grid | Cached frame |
|---|---|---:|---:|---:|---:|
| Release Full | deep-checkerboard | 40.8 / 42.2 | 2.7 / 2.8 | 52.7 / 53.0 | 0.2 / 0.3 |
| Release Full | deep-mosaic | 16.3 / 16.6 | 3.4 / 3.5 | 36.7 / 37.8 | 0.2 / 0.3 |
| Release Full | deep-floor | 4.0 / 4.3 | 4.5 / 4.7 | 21.1 / 21.4 | 0.2 / 0.3 |
| Release Full | cliff-checkerboard | 36.7 / 37.4 | 2.8 / 2.9 | 52.8 / 53.0 | 0.2 / 0.2 |
| Release Full | deep-comb | 26.1 / 27.4 | 2.9 / 3.0 | 36.2 / 36.4 | 0.2 / 0.3 |
| Medium | deep-checkerboard | 41.4 / 42.3 | 0.2 / 0.4 | 50.2 / 51.0 | 0.2 / 0.3 |
| Medium | deep-mosaic | 17.1 / 18.0 | 0.2 / 0.3 | 33.5 / 34.0 | 0.2 / 0.3 |
| Medium | deep-floor | 4.7 / 5.1 | 0.2 / 0.3 | 16.9 / 17.1 | 0.2 / 0.3 |
| Medium | cliff-checkerboard | 37.1 / 37.6 | 0.2 / 0.2 | 50.2 / 50.9 | 0.2 / 0.3 |
| Medium | deep-comb | 26.7 / 27.4 | 0.2 / 0.3 | 33.5 / 33.9 | 0.2 / 0.3 |
| High | deep-checkerboard | 56.6 / 57.8 | 0.2 / 0.3 | 66.9 / 67.8 | 0.2 / 0.4 |
| High | deep-mosaic | 20.0 / 20.6 | 0.3 / 0.3 | 33.5 / 34.1 | 0.2 / 0.3 |
| High | deep-floor | 6.2 / 6.5 | 0.3 / 0.5 | 17.0 / 18.0 | 0.3 / 0.5 |
| High | cliff-checkerboard | 46.3 / 48.8 | 0.2 / 0.3 | 50.6 / 66.9 | 0.2 / 0.4 |
| High | deep-comb | 32.1 / 33.4 | 0.2 / 0.3 | 49.6 / 50.8 | 0.2 / 0.2 |

Release Full used a 568 px grid and about 25.0 MiB. Medium used a 568 px grid and about 24.1 MiB. High used a 727 px grid and about 29.2 MiB.

### Desktop viewport, 960 × 540 at 1×

| Preset | Terrain | Worker | New grid frame | Edit to grid | Cached frame |
|---|---|---:|---:|---:|---:|
| Release Full | deep-checkerboard | 27.3 / 28.0 | 0.9 / 1.1 | 34.2 / 34.4 | 0.2 / 0.5 |
| Release Full | deep-mosaic | 11.2 / 12.5 | 1.2 / 1.4 | 17.9 / 18.0 | 0.3 / 0.5 |
| Release Full | deep-floor | 2.7 / 3.4 | 2.2 / 3.9 | 19.1 / 20.4 | 1.0 / 1.6 |
| Release Full | cliff-checkerboard | 25.2 / 25.8 | 0.8 / 1.0 | 34.2 / 34.4 | 0.2 / 0.3 |
| Release Full | deep-comb | 15.4 / 17.2 | 0.9 / 1.1 | 17.7 / 34.5 | 0.2 / 0.4 |
| Medium | deep-checkerboard | 27.4 / 28.4 | 0.3 / 0.5 | 33.6 / 34.0 | 0.2 / 0.5 |
| Medium | deep-mosaic | 11.7 / 12.3 | 0.3 / 0.4 | 17.0 / 17.4 | 0.3 / 0.4 |
| Medium | deep-floor | 3.9 / 4.4 | 1.1 / 1.7 | 17.8 / 18.3 | 1.2 / 1.4 |
| Medium | cliff-checkerboard | 25.7 / 26.7 | 0.2 / 0.4 | 33.5 / 33.7 | 0.2 / 0.3 |
| Medium | deep-comb | 17.0 / 18.8 | 0.3 / 0.6 | 33.6 / 34.4 | 0.3 / 0.7 |
| High | deep-checkerboard | 53.3 / 55.4 | 0.3 / 0.5 | 66.9 / 67.2 | 0.3 / 0.4 |
| High | deep-mosaic | 18.2 / 20.2 | 0.4 / 0.5 | 33.8 / 34.3 | 0.4 / 0.4 |
| High | deep-floor | 6.5 / 7.1 | 0.3 / 0.5 | 17.0 / 17.4 | 0.3 / 0.5 |
| High | cliff-checkerboard | 45.5 / 46.1 | 0.3 / 0.4 | 50.3 / 50.9 | 0.3 / 0.3 |
| High | deep-comb | 28.0 / 28.3 | 0.3 / 0.4 | 33.6 / 34.2 | 0.2 / 0.4 |

Release Full used a 385 px grid and about 25.1 MiB. Medium used a 387 px grid and about 23.1 MiB. High used a 689 px grid and about 35.3 MiB.

The bitmap change saved time on the frame that presents fresh terrain. The worker still has to compute each changed grid. The desktop comparison includes a two-pixel grid difference caused by the new margins. At 375 × 500, a pixel comparison of the cached checkerboard grid interior, with touch feedback removed, matched the release exactly in both engines. Worker and local grid paths matched in WebKit. In Chromium the largest channel difference was 4/255 for both Medium and High.

## Resolution and memory

Peak estimates combine the main canvas, cached background, grid, profile, inventory, site surface, both worker surfaces and preview buffers. The release estimate uses the same components at steady state. These numbers exclude temporary transfers, browser compositor copies, JavaScript objects and GPU overhead. They estimate the render buffers only. Releasing the walkway surface during excavation reduced the 4K estimate by 31.6 MiB.

| CSS viewport | DPR | Preset | Canvas | Excavation grid side | ISO source | Estimated peak |
|---|---:|---|---|---:|---|---:|
| 375 × 667 | 2 | High | 960 × 1708 | 899 px | 512 × 256 | 34.2 MiB |
| 1920 × 1080 | 1 | Medium | 1920 × 1080 | 604 px | 512 × 256 | 39.9 MiB |
| 3840 × 2160 | 1 | High | 3840 × 2160 | 1943 px | 1280 × 640 | 245.3 MiB |
| 5120 × 2880 | 1 | High | 3840 × 2160 | 1976 px | 1280 × 640 | 246.9 MiB |

At 1080p, Medium uses a 1280 × 720 gameplay budget. Only the square region containing the excavation needs its own terrain image. High at 375 × 667 renders about 64% more pixels than the physical 750 × 1334 display.

## First launch and sustained play

Two paired startup checks at 375 × 667 and 2× used a locally supplied copy of the same p5 script. Chromium reached the first ready map in 1259 ms and a reload with the saved High choice in 115 ms. The calibration itself took 1130 ms. WebKit reached the map in 731 ms and 107 ms with a saved Low choice. Its calibration took 586 ms. These are individual observations. First-run choices can vary with machine load, especially when a worker response is close to the cutoff. A manual choice skips further testing.

A separate longer replay used 120 measured updates per scene and preset, letting each edit reach the display before issuing the next. The input traversed the same uneven row, wrapping every 14 frames. Timing entries are median / p95 in milliseconds. Edits counts completed responses within the dig window. The shorter startup probe samples only 12 intervals per scene and can choose conservatively.

| Engine | Preset | Dig frame interval | Lab frame interval | Edit to grid | Edits |
|---|---|---:|---:|---:|---:|
| Chromium | Medium | 16.7 / 16.7 | 16.7 / 16.7 | 17.9 / 18.9 | 59 |
| Chromium | High | 16.7 / 16.8 | 16.7 / 16.8 | 34.1 / 34.9 | 40 |
| WebKit | Medium | 17 / 18 | 17 / 18 | 34 / 35 | 40 |
| WebKit | High | 17 / 20 | 17 / 18 | 35 / 41 | 40 |

The longer WebKit High run had 18 of 40 terrain responses above the two-frame tolerance. A smooth tool cursor alone would have obscured this delay.

## Visual checks

The existing area-average wall test covered openings of 58.31, 80.625, 104, 162 and 260 pixels at four subpixel phases. At the default 256 and 512 pixel source sizes, the worst 95th-percentile channel errors were 1.36/255 for Chromium and 2.49/255 for WebKit, within the 5/255 target.

Chromium and WebKit exercised map selection, a brush edit, collection from a prepared exposed footprint, lifting a find through the water, placing it on the mat, brushing both faces and returning it to inventory at 240 × 320, 375 × 667, 667 × 300, 667 × 375 and 768 × 1024. The two map return routes reused the fresh previews. The edited trench accounted for one additional terrain rebuild. Both browsers also exercised native fullscreen entry and exit, rotation during a drag, blocked storage and worker-free rendering.

## Experimental shadows

A separate Chromium test rendered trench A1 at High, 375 × 667 at 2×, on a local canvas. The fixture contains isolated pillars, deep steps, bedrock, partial finds and thin sediment markings. It changes only the shadow surface scale. Three warm-ups and 20 renders included a synchronous pixel read to finish drawing. The following timings exclude worker messaging.

| Shadow scale per axis | Render median / p95 | Shadow buffer |
|---|---:|---:|
| Full | 6.8 / 7.5 ms | 3.08 MiB |
| Half | 5.4 / 5.6 ms | 0.77 MiB |

Half-size shadows soften the edges around individual pillars. Medium now uses half-size shadows. High retains the original shadows.

## Reproduction

Use a disposable local game tab. The display benchmark takes control of its frame scheduler and changes its models until reload. Select a preset and reload, then load these scripts in order through DevTools.

```js
for (const path of [
  "tests/fixtures/iso-adversarial-terrain.js",
  "scripts/benchmark-trench-previews.js",
  "scripts/benchmark-display.js"
]) {
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = path;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}
console.log(await DisplayBenchmark.excavation());
```

Keep the page visible at 60 Hz and compare the returned logical and canvas dimensions. For v0.1.0, load the new display harness alongside the old benchmark and remove the page card padding and width cap to match the viewport. Call `windowResized()` after changing the shell. Check the displayed walls with `TrenchPreviewBenchmark.wallFidelity(80.625, "full")`.

For the shadow comparison start from a fresh High tab and load the same scripts. Call `DisplayBenchmark.shadowFixture()`, then `DisplayBenchmark.shadows(1)` and capture the canvas. Repeat with `DisplayBenchmark.shadows(0.5)`. The matching native-resolution crops start at pixel (201, 466) and measure 520 × 450.
