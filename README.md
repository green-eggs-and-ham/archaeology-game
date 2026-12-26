# Archaeology Game

A lightweight p5.js archaeology game proof of concept, designed to be embedded in a webpage or served locally.

## Structure

- `index.html` — main page shell and p5.js entry
- `styles.css` — page styling for the embedded game
- `src/` — game logic split into modules
  - `main.js` — responsive p5 canvas lifecycle and pointer forwarding
  - `game/` — domain models, catalogue validation, rendering helpers, terrain pipeline, and scene coordination
  - `telemetry/` — optional local performance recording, recovery and export
  - `scenes/` — scene-specific layout, drawing, and pointer behavior
- `assets/` — image and sound assets
- `data/game-config.js` — authoritative gameplay, presentation, and artefact catalogue configuration

See [Architecture](docs/architecture.md) for module responsibilities and [Adding an artefact](docs/adding-an-artefact.md) for the catalogue extension workflow.

## Run locally

Open `index.html` in a browser, or serve the folder with a simple static server such as:

```bash
cd archaeology-game
python3 -m http.server 8000
```

Then visit `http://localhost:8000`.

## Screen size and graphics

The game fills the available page. Use the upper-right button to enter or leave fullscreen where supported. In Safari on iPhone, tap **Share** and **Add to Home Screen**, then open **Dig Site** before starting a dig. The Home Screen launch opens a separate session. A dig already in Safari stays in its original tab.

Open **•••** in the bottom-right corner and tap **Quality** to cycle through three presets.

| Preset | What changes |
| --- | --- |
| Low | The former Lite setting uses rectangular cells, simple edge shading and smaller previews. |
| Medium | Smooth terrain uses the former Full budget with half-resolution shadows. Text, tools and controls can use the display resolution. |
| High | Full-resolution shadows, terrain and interface follow the screen pixel density, with at least 960 pixels on the short side and a total limit of 8,294,400 pixels. The limit takes priority on extreme aspect ratios. |

First launch runs a short digging and cleaning check targeting 60 FPS. The game remembers the selected preset locally when storage is available. A manual choice takes priority. Detail stays fixed throughout play. If High feels slow, try Medium. [Performance measurements and reproduction steps](docs/display-performance.md)

The excavation grid stays square on rotation. Short landscape screens place the collected finds, water and cleaning mat side by side. Finish a stroke or drop a find before rotating if you want the action to complete. An interrupted drag returns to its starting location.

## Recording a stutter

Open **••• → Telemetry → Start recording**. Play normally and tap **Mark stutter** when something feels slow. Use **••• → Telemetry → Stop & review** to see active FPS, 1% lows and input and terrain delays. Share or download the JSON before clearing it. Recording is off by default and stays local. See [the phone test and export guide](docs/stutter-telemetry.md) for sensitivity rules, recovery and timing definitions.

## Checks

The project has no package dependencies. With Node.js installed, run:

```bash
npm run check
```

Focused `test:models`, `test:scenes`, and `test:terrain` scripts are also available.

## Development notes

- The game uses event-driven redraws (`noLoop`) and placeholder shapes/colours, so it stays lightweight on mobile browsers.
- Mouse and touch input share the same interaction flow: brush soil with cumulative back-and-forth movement, drag shovel-loads outside the trench, or flick a load aside with a quick swipe. Mouse users also get simple glove and tool cursors drawn by the game.
- Each trench has gently varying, mostly continuous sediment bands over unremovable bedrock; the profile only reveals the excavated cross-section and its relative depth levels.
- The profile key reveals visual layer swatches as they are encountered, and narrow portrait screens use a stacked trench-and-profile layout.
- Trenches use a 20×20 logical grid with 2×2 artefact footprints. Deterministic bare, half-covered, and fully grassed surface variants sit over the unchanged geology, while emerging finds reveal the quadrants matching their excavated footprint cells.
- Opaque terrain coverage, shared depth boundaries, and low-side shading keep excavation depth readable without rendering gaps. Reusable terrain/AO canvases and bounded effect collections prevent repeated excavation and cleaning effects from growing memory indefinitely.
- Game state lasts until a browser refresh; each map trench keeps its progress while navigating the site map.
- The site map shows cached 2.5D previews of the actual excavation, including layered pit walls, raised soil, remaining grass and exposed finds. Fine wall markings blend into their sediment colours as the openings shrink on small screens. Letters on the upper-left edge identify rows and numbers on the upper-right edge identify columns. Ground-level walkways connect the trenches. Previews prepare during startup, in the Finds Lab and on map entry; the map waits for current previews before appearing. Collecting finds reuses the terrain cache, and resizing reuses existing previews while their source resolution still fits. **ISO on pause: Off/On** is an experimental debug option, defaulting to Off each refresh. On prepares dirty previews after 250 ms following excavation release; another brush or shovel press cancels speculative work. The debug menu's **Map: Relief/Flat** control retains the original flat comparison, and **Quality: Low** lowers preview resolution and texture detail. Browsers without worker support use cancellable slices on the main thread. See [ISO performance measurements](docs/iso-preview-performance.md) for stress fixtures and timing methodology.
- The **Finds lab** aggregates collected finds from every trench. Use the Hand tool to move finds, dunk repeatedly for slow brushless washing of both faces, or place a wet find on the mat and scrub it with a safe care-profile tool. Toothbrushes clean robust finds fastest, while fragile and delicate finds require the fine paintbrush; completed cleaning automatically returns control to the Hand.
- The global debug overlay contains temporary visual and performance comparisons, including the water presentation switch. Its default realistic view lets the bucket front hide the submerged portion while a dashed outline keeps the find's position legible.
- The page reserves the final canvas proportions immediately and reports boot progress, avoiding a late layout jump while the drawing library and game scripts load.
- Cleaning progress is session-only and survives scene changes and resizing. Beads and arrowheads remain visible in the lab but are intentionally unavailable for cleaning in this prototype.
- Pottery and coin variants use provisional canvas geometry rather than final artwork. Identification, drying, chemical treatment, polishing, and waxing are outside this prototype; the two specialist-treatment coins are marked for later work after washing.
