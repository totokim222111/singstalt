# Notes for agents working on Singstalt

This file is for AI agents (and people) changing Singstalt's own code. To *use* Singstalt for design work, call the MCP tool `get_guide()` instead; the README explains setup.

## What it is

One Node.js process (`server/`) serves four things on `127.0.0.1:4610`:

- the MCP endpoint (`/mcp`, Streamable HTTP; `bin/singstalt-mcp.mjs` bridges stdio clients to it and starts the server if needed),
- an HTTP API and static viewer pages,
- a WebSocket that broadcasts every operation batch to open viewers,
- a headless Chrome (playwright-core, `channel: 'chrome'`) for text measurement, screenshots and export.

A document is an append-only log of operation batches (`data/<id>/ops.jsonl`) plus assets and a small `state.json` (live or done). The scene is the result of folding that log with the reducer in `core/`. The viewer (`viewer/`) replays the same operations in the browser with animation, which is what people watch.

| Path | What lives there |
|---|---|
| `core/` | Scene model, operation reducer, layout, rendering helpers. Shared by server and browser, so no Node-only imports. |
| `server/` | HTTP/WS/MCP server, tool definitions, measurement and export. `server/guide/*.md` is the guide agents read through `get_guide`. `server/prompt-templates/*.md` are the mockup prompt templates. |
| `viewer/` | Document list, workspace (`/d/<id>`), full view (`/d/<id>/live`), prototype (`/d/<id>/play`). Plain ES modules and one stylesheet, no build step. |
| `kits/`, `library/` | Design kits, font and icon catalogues. |
| `bin/` | MCP launcher, stop command, command-line tool caller (`singstalt-call.mjs`). |
| `scripts/` | Live recording, sample install, Ming runner, evidence captures, clean-copy check, pixel baseline update. |
| `test/` | Unit tests (`unit.test.js`) and end-to-end suites (`*.e2e.js`, all imported by `e2e.test.js`). |

## Rules

- **Node 24, ES modules, JavaScript with JSDoc types.** `tsconfig.json` type-checks the JS (`npm run check`). Keep it passing; do not convert files to TypeScript.
- **No new dependencies** unless the user agrees.
- **Do not stop or restart a running Singstalt server** (`npm run stop`, killing the process) unless the user asks. Several agent sessions may share it. Tests and scripts start their own server on a free port (`startServer({ port: 0, dataDir })`).
- **Never edit `ops.jsonl` by hand.** Change documents through tools or operations.
- **The viewer only serves flat files**: `viewer/<name>.js` and `viewer/<name>.css`. Images, fonts and subfolders under `viewer/` are not served.
- **When a tool's behaviour changes, update the guide** in `server/guide/` (that is what other agents follow), the tool's schema description, and the tool table in both READMEs.
- **New e2e files must be imported in `test/e2e.test.js`**, or `npm run test:e2e` will not run them.
- **Motion never plays on the canvas.** A node's `motion` runs only in the prototype page and in exported HTML (`viewer/motion.js`, serialized into the page). The workspace, the full view, screenshots and PowerPoint show the still state, and a document without `motion` must render and export exactly as before.
- **User-visible text in the viewer is Korean.** Keep the existing wording style: short, plain, active.

## Viewer design rules

The workspace design was drawn on the Singstalt canvas itself and its values are the tokens at the top of `viewer/styles.css`.

- The mockup and the canvas are what people look at. Nothing is drawn over the boards except the agent's selection, pointer and the overlay divider: no shadows, tints, blur or tilt.
- Vermilion (`--agent`) means "what the agent is doing right now" and nothing else: pointer, name tag, the outline of the object being drawn, the LIVE dot, the newest tick, the dot on the frame being drawn. Selected items, buttons and the playhead use greys and white.
- No boxes or bars around chrome: the header, the bottom record and the side panels are text on the page colour, separated by space and, where needed, a 1px line.
- Fonts: names (document, board labels, panel titles) in Noto Serif KR 600, controls in Wanted Sans, numbers in JetBrains Mono with tabular figures.
- Motion uses the tokens `--ease-out`, `--ease-in-out`, `--t-fast` (120ms), `--t-base` (200ms), `--t-move` (360ms) and their copies in `viewer/playback-config.js`. Respect `prefers-reduced-motion` and `?motion=0`.
- `test/restyle.e2e.js` checks several of these rules (for example, no vermilion on a finished document).

## Checking your work

```
npm run check       # type check
npm test            # unit tests
npm run test:e2e    # end to end, needs Google Chrome
npm run test:pptx   # PowerPoint round trip, Windows and PowerPoint only
```

- A few timing-sensitive e2e tests can fail once when the whole suite runs under load. If a test fails, run its file alone (`node --test --test-concurrency=1 test/<file>.e2e.js`) before concluding it is broken, and say so in your report.
- Pixel tests compare against PNGs in `test/fixtures/`. They allow for text smoothing only (`smoothingMismatch` in `test/fixtures.js`): Windows stores ClearType contrast and level per monitor, so the same code and the same Chrome draw glyph edges slightly differently depending on which display is primary (for example after a remote-desktop session). Shapes, layout and colours must still match. If these tests fail on code you did not touch after a Chrome update, `node scripts/update-pixel-baselines.mjs` re-captures the PNGs, but only after confirming that the reference commit and the current code render identically in the current browser. Never update a baseline, or raise the tolerance, to hide a real rendering change.
- Before publishing, `node scripts/check-clean-copy.mjs` copies the files Git does not ignore into a temporary folder, installs them and runs every test there.
- For visual changes, look at the result in a real browser (the viewer runs at `http://127.0.0.1:4610/`), including the transitions, not only at tests or still screenshots.
