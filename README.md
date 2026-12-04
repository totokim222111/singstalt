# Singstalt

**English** | [한국어](README.ko.md)

A live design canvas for AI agents. Your agent draws screens object by object through MCP tools while you watch every step in the browser. The result stays as editable objects and exports to HTML and PowerPoint.

![An agent drawing a six-screen website, live](samples/luma-renewal/preview.gif)

## Start with your AI agent

Singstalt is meant to be installed and used by an AI agent: Claude Code, Codex, Cursor, or any agent that can run commands and use MCP. Paste one of these prompts into your agent and fill in the parts in angle brackets.

**Install and connect**

```text
Install Singstalt (https://github.com/totokim222111/singstalt) on this computer and connect it to yourself as an MCP server.
1. Check that Node.js 24 or later and Google Chrome are installed. Install Node.js if it is missing; ask me before installing Chrome.
2. Clone the repository, run `npm install`, then run `npm run check` and `npm test`.
3. Register `node <absolute path of the clone>/bin/singstalt-mcp.mjs` as a stdio MCP server named `singstalt`, following the "Connect an agent manually" section of the README for your client.
4. If the new tools do not show up in this session, call them through `node bin/singstalt-call.mjs` instead.
5. Call `get_guide`, then tell me in two lines how Singstalt works and give me the address of the document list.
```

**Design a screen**

```text
Design <the screen, and who it is for> with Singstalt.
- Call `get_guide()` first and follow it.
- Make the mockups with <your image tool, for example GPT Image, Ming Image 0.2 Design in a local ComfyUI, or none: build from a design kit only>. Tell me the cost before generating anything and let me choose a mockup.
- Give me the `viewer` and `live` links as soon as you create the document, so I can watch.
- When you are done, export HTML and tell me where it is.
```

**Change or extend Singstalt**

```text
I want to change Singstalt: <what you want>.
Read AGENTS.md first and follow the existing structure and style.
Add or update tests for the change, and run `npm run check`, `npm test` and `npm run test:e2e` before you report back.
Do not stop a Singstalt server that is already running; the tests start their own on a free port.
```

After the first setup, "Design a <screen> with Singstalt" is enough. The agent reads the step-by-step guide from the server.

## How it works

1. The agent decides who the screen is for and what they must see or do first, then writes all the copy.
2. It generates a mockup with an image model. This is where the look comes from.
3. It builds the screen on the canvas with the mockup as reference. Layout, colour and photos come from the mockup; alignment, spacing and type sizes come from the grid and the design kit. It does not trace the mockup pixel by pixel.
4. `check_layout` finds misaligned edges, uneven gaps, low contrast and text that is too small, and fixes what it can. The agent fixes the rest until nothing is left.
5. It gives buttons, inputs and links their roles and links the screens to each other.
6. It exports HTML or PowerPoint and marks the document as done.

Each operation the agent sends is replayed in the browser: the pointer moves, shapes are dragged out, text is typed.

## What you see

The interface is in Korean. English glosses are given in brackets below.

![The workspace: the mockup on the left, the canvas being built on the right](docs/workspace-side.png)

| Address | Screen |
|---|---|
| `/` | Document list. Show it as cards, a grid or rows, search by name and sort. Documents that are being drawn show LIVE. Deleted documents go to the trash (`/trash`), where you can restore them or delete them for good. |
| `/d/<id>` | Workspace. Compare the mockup and the canvas side by side (나란히), overlay them with a draggable divider (겹쳐), or show the canvas alone (캔버스만). For documents with several frames, pick one frame or all of them. Open the structure (구조) and properties (속성) panels, and click the process record at the bottom to go back to any operation. |
| `/d/<id>/live` | Full view (크게 보기). The canvas fills the window, for watching or presenting. It follows the agent live; when the work is done, replay and speed controls appear. |
| `/d/<id>/play` | Prototype (눌러 보기). Use buttons, inputs and links, scroll through tall screens, and see node motion play. |

![Overlay view: drag the divider to compare the mockup (left) with the canvas (right)](docs/workspace-overlay.png)

The view follows the frame the agent is drawing, both live and in replay. If you pick a frame or move the view yourself, following pauses; the follow button (따라가기) resumes it.

| Key | In the workspace |
|---|---|
| `1` `2` `3` | Side by side, overlay, canvas only |
| `[` `]` | Show or hide the structure and properties panels |
| `,` `.` | Previous or next frame |
| `0` | Fit to the screen and follow the agent again |

The agent reports that it has finished with `set_status({ state: "done" })`. If it stops without saying so, the server marks the document as done after 10 minutes without calls.

Only people delete documents. Agents have no delete tool, and a document that is being drawn cannot be moved to the trash.

## Samples

Each sample is a document made on this canvas, together with a recording of it being drawn. LUMA and 온기 베이커리 (Ongi Bakery) are invented names, and the photos were made with an image model.

| Sample | Video | Document | Export |
|---|---|---|---|
| Brand website renewal, 6 screens (1440×900) | [live.mp4](samples/luma-renewal/live.mp4) | [doc](samples/luma-renewal/doc) | [HTML, PowerPoint](samples/luma-renewal/export) |
| Headphone product brochure, 5 slides (1280×720) | [live.mp4](samples/luma-headphones/live.mp4) | [doc](samples/luma-headphones/doc) | [HTML, PowerPoint](samples/luma-headphones/export) |
| Bakery pre-order app, 2 screens (390×844), built from mockups made with the open model Ming | [live.mp4](samples/ongi-bakery/live.mp4) | [doc](samples/ongi-bakery/doc) | [HTML, PowerPoint](samples/ongi-bakery/export) |

![An agent drawing a five-slide product brochure, live](samples/luma-headphones/preview.gif)

To replay them yourself, copy the samples into your own server:

```
npm run samples
npm start
```

Open a sample from the document list, go to the full view (크게 보기) and press replay (다시 보기).

## Requirements

- Node.js 24 or later
- Google Chrome, used to measure text, take screenshots and export
- An agent that supports MCP: Claude Code, Codex or any other MCP client
- An image model for the mockups. Singstalt does not generate images: the agent makes them with its own image tool and registers them with `set_sample`. A hosted model such as GPT Image works, and so does Ming Image 0.2 Design, an open model that runs locally (see "Two ways to make a mockup"). Without an image model, you can register a reference image of your own, or build from a design kit alone.
- Optional: ffmpeg (recording the live view), Microsoft PowerPoint (`npm run test:pptx`)

Developed and tested on Windows 11.

## Manual setup

```
npm install
npm start
```

The document list opens at `http://127.0.0.1:4610/`. The server listens only on this computer (127.0.0.1) and has no authentication, so do not expose it to a network as it is.

| Environment variable | Default | Meaning |
|---|---|---|
| `SINGSTALT_PORT` | `4610` | Port |
| `SINGSTALT_DATA` | `data/` | Folder where documents are stored |
| `SINGSTALT_LIVE_TIMEOUT` | `600000` | Milliseconds without calls before a live document is marked as done |

### Connect an agent manually

The launcher `bin/singstalt-mcp.mjs` starts the server if it is not running and connects the tools, so you do not need to start the server first.

Claude Code:

```
claude mcp add --transport stdio --scope user singstalt -- node <path of this folder>/bin/singstalt-mcp.mjs
```

Codex (`config.toml`):

```toml
[mcp_servers.singstalt]
command = "node"
args = ["<path of this folder>/bin/singstalt-mcp.mjs"]
startup_timeout_sec = 25
```

Other clients can register the same command as a stdio server, or connect to a running server at `http://127.0.0.1:4610/mcp` (Streamable HTTP).

If an agent cannot load MCP tools, it can call them from the command line:

```
node bin/singstalt-call.mjs                          # list the tools
node bin/singstalt-call.mjs --schema apply_ops       # show a tool's input
node bin/singstalt-call.mjs screenshot "@args.json" --out shot.png
```

Arguments are passed as a UTF-8 JSON file.

## Two ways to make a mockup

| | Sentence prompt | Layer prompt (Ming) |
|---|---|---|
| Suits | GPT Image and similar models | Ming Image 0.2 Design (open weights, local ComfyUI) |
| Layout | Give the content only and let the image model lay it out | The agent divides the screen into regions and gives each layer a position |
| Korean text | Mostly accurate | Misspelled. Take the positions and typesetting only; the agent types the text itself |
| On the canvas | Lay out the regions again by looking at the mockup | Reuse the region boxes that were sent with the prompt |
| Tool | `compose_sample_prompt` | `compose_sample_prompt({ template: "ming", layers })` |

With Ming, the agent sends a box and a description for each region of each frame, and the tool converts the coordinates and checks the format. These screens were made that way; in each pair, the left is the Ming mockup and the right is the result on the canvas.

![Ming mockups and the screens built from them](docs/ming-sample-to-canvas.png)

If your ComfyUI has the Ming weights, the runner makes one image at a time. It submits once to the end of the queue, and if the connection drops, the same command resumes waiting.

```
npm run ming -- --prompt prompt.json --out sample.png --width 880 --height 1904
```

The agent's instructions for Ming are in `get_guide({ topic: "ming" })`.

## Effects: layering and motion

A mockup is one flat picture. A record that spins, an image that reacts to scrolling, or a subject that breaks out of its photo only works if the picture can be taken apart, so the agent has to plan for it before the mockup is made.

![A record spinning in the prototype: three moments 0.7 seconds apart](docs/effect-spin.png)

1. The agent picks an effect from the catalogue (`list_effects`, `get_effect`). Each entry says what it suits and when to avoid it.
2. `compose_sample_prompt({ effects: [{ id, target, note }] })` adds the conditions to the mockup prompt (a spinning object is drawn exactly from above as a complete circle with nothing overlapping it) and returns the list of parts to make, with a prompt for each.
3. Parts are cropped from the mockup or generated separately with a transparent background, then cleaned and checked with `prepare_part`: it removes a flat background, trims and centres the part, and checks that a circle is complete, that no shadow is baked in, that no halo is left on the edge, and that a spinning part has a mark that makes the rotation visible.
4. On the canvas the parts are stacked as image nodes, and a node gets a `motion` value. Motion plays in the prototype (`/d/<id>/play`) and in the exported HTML. The workspace, screenshots and PowerPoint show the still state, which must be a finished design on its own.

| Effect | Reacts to | What it is |
|---|---|---|
| `breakout` | nothing (layering) | A subject that crosses the edge of its photo or band |
| `text-behind` | nothing (layering) | A headline between the background and the subject |
| `spin` | time, faster while scrolling | A record, wheel or dial turning in place |
| `pump` | time, faster while scrolling | A piston or press moving back and forth |
| `marquee` | time, scroll speed and direction | A band of words flowing across the page |
| `parallax` | scroll position | Depth planes moving at different speeds |
| `scrub` | scroll position | An object that turns, moves or grows as you scroll |
| `reveal` | entering the screen | A photo that opens once |
| `pointer` | pointer position | Planes that shift slightly with the mouse |
| `swap` | hover or focus | A photo that changes to a second one |
| `compare` | dragging | A divider between a before and an after photo |

Motion respects `prefers-reduced-motion`, and `?motion=0` turns it off. Left out on purpose: multi-angle scroll sequences, 3D and WebGL, pinned and horizontal scroll sections, cursor decorations. The agent's instructions are in `get_guide({ topic: "effects" })`.

## Tools

There are 38 MCP tools.

| Group | Tools |
|---|---|
| Start and status | `get_guide`, `create_document`, `create_frame`, `list_documents`, `set_request`, `set_status` |
| Mockups | `compose_sample_prompt`, `list_prompt_templates`, `detect_sample_frames`, `set_sample` |
| Effects | `list_effects`, `get_effect`, `prepare_part` |
| Drawing | `apply_ops`, `wrap_in_stack`, `define_component`, `detach_instance`, `undo` |
| Alignment and checks | `align`, `distribute`, `match_size`, `check_layout` |
| Viewing | `get_tree`, `screenshot` |
| Fonts, icons and kits | `list_kits`, `get_kit`, `search_fonts`, `preview_fonts`, `search_icons`, `preview_icons` |
| Measuring a mockup | `sample_colors`, `sample_bounds`, `sample_shapes`, `sample_table`, `fit_text`, `compare` |
| Export | `export_html`, `export_pptx` |

The canvas holds frames (free layout and auto layout), text, rectangles, ellipses, lines, images, icons, SVG, parts (buttons, inputs, tables, lists, tabs and more) and components. `get_guide({ topic: "nodes" })` describes the operation format and every property.

Included:

- 68 fonts (22 Korean, 46 Latin)
- 7 icon sets with 28,165 icons
- 5 design kits: `neutral`, `editorial`, `bold`, `soft`, `technical`
- 4 mockup prompt templates
- 11 effects: layering and motion that mockups can be designed for

## Export

- **HTML** (`export_html`): one file per frame. Elements with roles become real buttons, inputs and links. The fonts and images used, and a list of their licences, are included.
- **PowerPoint** (`export_pptx`): one slide per frame, with text in editable text boxes. Any HTML file can also be converted with `export_pptx({ html, width, height })`, without the canvas.

## Recording the live view

```
npm run record -- --source data/<document id> --out samples/<name>
```

This redraws the document from the first operation into a new document while recording the full view. `live.mp4`, `preview.gif`, the redrawn document and its exports are written to the `--out` folder. ffmpeg is required. With `--map`, text and images are replaced while drawing; the format is described at the top of `scripts/record-live.mjs`.

## Things to know

What the experiments showed, and the current limits:

- **To copy a mockup exactly, writing HTML by hand was faster and more accurate than building on the canvas.** This held for each of three models on three mockups. Singstalt therefore builds from the mockup as a reference and guarantees alignment through checks. If an exact copy is the goal, write HTML directly.
- Building on the canvas takes 3 to 5 times as many tool calls as writing HTML. In return, the process is visible, the result stays as objects, and it exports to PowerPoint.
- PowerPoint uses only the fonts installed on that computer, and exports only two weights: regular and bold (600 and above).
- Exported HTML is fixed to the frame size. Responsive layout and real behaviour such as saving or calculation are left to the project that receives it.
- A document is stored as a log of operations (`ops.jsonl`). The scene is the result of replaying that log from the start.

## Project layout

| Folder | Contents |
|---|---|
| `server/` | HTTP, WebSocket and MCP server. Agent guides in `server/guide/`, mockup prompt templates in `server/prompt-templates/` |
| `core/` | Scene model and operations, shared by the server and the browser |
| `viewer/` | Document list, workspace, full view and prototype |
| `kits/`, `library/` | Design kits, font and icon catalogues |
| `bin/` | MCP launcher and command-line helper (`singstalt-call.mjs`) |
| `scripts/` | Live recording, sample install, Ming runner, checks |
| `docs/` | Images used in this README |
| `samples/` | Sample documents and recordings |
| `test/` | Tests and test fixtures |

Notes for agents working on the code itself are in [AGENTS.md](AGENTS.md).

## Tests

```
npm test            # unit tests
npm run check       # type check
npm run test:e2e    # server and viewer end to end (needs Chrome)
npm run test:pptx   # opens the exports in PowerPoint (needs Windows and PowerPoint)
```

`node scripts/check-clean-copy.mjs` copies only the files Git does not ignore into a temporary folder, installs them and runs every test there.

## Licence

[The Unlicense](LICENSE). Use, change, redistribute and sell it freely, without conditions and without attribution. The sample documents, photos and videos are covered too.

The fonts and icons installed as dependencies are not part of this repository. Fonts come from the Fontsource, Pretendard and Wanted Sans packages and icons from the Iconify packages, each under its own licence. Every export includes a list of the licences of the fonts it uses (`LICENSES.txt`).
