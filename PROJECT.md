# Imp

Isometric hive of 3D beams. Each piece is a small impossible object: a hex frame of square rods whose loops do not close in space. The contradiction only shows up as depth. On screen the joints still meet.

Version 0.4.0. React 19, Three.js r0.187, Vite. One WebGL view. No UI chrome.

## Run

```
npm run dev
```

- Piece: http://localhost:5173/
- Pin a seed: `?s=` (hex). `?s=0` is Round and has both elbows and 3-way joints. `?s=7` is Sharp.
- Contact sheet: http://localhost:5173/sheet.html
- Without `?s=` the bootloader rolls a new seed on each load.

`npm run build` emits `dist/`. Asset URLs are relative (`base: './'`) because the bootloader zips that folder for IPFS.

## What a piece is

A radius-3 flat-top hex board has a center cell and two surrounding rings, for 19 cells total. Each cell is a 6-bit mask, `tile.name`, digits `'0'`/`'1'`. Digit 0 is the upper-left edge, then clockwise: NW, N, NE, SE, S, SW. A shared edge is the opposite digit (0–3, 1–4, 2–5).

Those six sides are three world axes. Sides 0 and 3 step x, 1 and 4 step y, 2 and 5 step z, opposite directions. Walking a loop adds those steps. A loop that does not return to the same point cannot be built. The camera looks along `(1, -1, 1)`, which is the kernel of the projection, so the mismatch is only in depth.

`IMPOSSIBLE` is `1`. Every accepted frame is a paradox. Set it to `0` and every frame is buildable.

Generation uses randomized backtracking in `generateHive` (`src/hive.ts`):

- Footprint, weighted: Hive 35, Ring 30, Twin 20, Triangle 15. Core (inner 7 cells) is commented out. It collapsed to one triangle.
- The search rolls a density bias (Sparse 46, Dense 26, Medium 16, Loop 12). Sparse bias is skipped on a mirror and on a Ring. The published Density trait counts rods against the full board capacity. Radius 3 has 42 connections, with Medium starting at 16 rods and Dense at 28.
- The generator requests Mirror on 12% of footprints, Threefold on 7% of eligible footprints (Hive, Ring, Triangle), and Sixfold on 3% of eligible footprints (Hive, Ring). An unsupported roll uses the ordinary search. Deliberate symmetry is enforced while placing rods. The published trait measures the finished layout.
- One road network. Rods may end freely at a cell with one occupied side. Every token requires at least two bounded loops and 12 joint-to-joint rods. Occupied cells must touch every side of the footprint, so the same loop cannot slide to a second place.
- A 4-, 5-, or 6-crossing cell may be drawn as stacked layers (`stackLayers`). The solid view ignores layers and uses `name`.

`measureHive` names the whole frame, not a part of it: Penrose (one 3-corner loop), Loop, Figure-8, Spectacles, Theta, Chain, Lattice. It also counts cells, loops, paradoxes, and symmetry (None, Mirror, Threefold, Sixfold). Build order is a breadth-first walk from the topmost joint.

Style is rolled after the structure, from the same RNG (`pickStyle`):

- Palette: Midnight 10%, and Peach, Rose, Mist, Citron and Iris 18% each.
- Corners: Sharp 75, Round 25.
- Void: zero patterned rods (74%), one (20%), or two (6%). Each patterned rod alternates seven full-cross-section gaps and six solid sections across the 8.6-unit span between joint faces. Each section is 8.6 / 13 world units wide.

## How it is drawn

Orthographic camera in `src/solidView.ts`. View `(1, -1, 1)`. Screen right `(1, 0, -1)`. Screen down `(1, 2, 1)`. `PX` is about 14.14 art pixels per world unit (`TILE_W = 160`, reach 6).

Artboard is 640 by `800 * sin(60°)`. The hive sits inside the window with 6% padding (`frameScale`). The rest of the view is a ground plane in the scene, not a CSS fill. Ground has no grit.

`top` is less than `bottom` on the camera, so camera-up points down the artboard. That flip reverses winding. The beam material uses `side: BackSide` so a normal outward mesh still shows. Do not "fix" the winding without flipping the camera back.

Each occupied cell is a group at the cell center. The beam cross-section is square (`BEAM`). Each finished rod has a capped angled cut at the midpoint between adjacent cells. The cut plane contains the resting camera direction so opposing edges align on screen. During the reveal, growing straight arms are clipped at their own hex edge.

Joints:

- Sharp, and any joint that is not an elbow: a `BoxGeometry` hub plus a box rod per open side. This includes 3-way, 4-way, crosses, straight bars (opposite arms, same axis), and stubs.
- Round trait, and exactly two arms on different axes: one swept elbow. Square profile, hard edges, no bevel. Outer radius is `BEAM` + 0.22, inner radius 0.22, because inner = outer − beam. The arc center is `BEND * (u + v)`, not the origin, so the tangent at each end matches the arm. 8 steps.
- The corners trait is per hive, not per joint. A Round hive still keeps every 3-or-more joint sharp.

Light and color (beam fragment shader), after the soft isometric reference:

- Tops: one long vertical gradient, `topLow` to `topMid` to `top`.
- Faces toward the right: `blush` to `right`, fading toward the ground along each arm and low on the right side.
- Faces toward the left: `right` to `shade`, into `left` (blue) on the left side and `low` (mint) at the bottom.
- Inner corners: tops take a soft `shade` shadow. No color is painted into corners.
- Anything shaded by distance from a joint must settle by `SEAM` (4.2 along the arm). The hexagon clip crosses faces at a slant from 4.3, and a later fade shows there as a cut.
- Gradients follow the joint, so they stay on the beams in the 3D view.
- Grit is only 0.012, enough to stop banding.
- Midnight beams reflect colored studio panels that move with the cursor. Orbiting changes which panel each face catches. Reflections span the hex seams in the resting view.
- The ground is flat `background`.

The dashed hex grid is off (`GRID = 0`). The live view draws the piece in; stills are whole.

`HiveMark.tsx` is the earlier 2D line drawing. It is not mounted. `App.tsx` leaves it commented out.

## Live view (not in capture or sheet stills)

- The reveal, called One line (`assemble` in `src/solidScene.ts`): the piece is sketched one beam at a time. The walk is depth first from the first joint in build order, and goes back to start each new branch. Every beam is drawn once, at most 0.26 s each, with all strokes inside 3.2 s. A joint pops with a small overshoot when the line first reaches it; rounded corners pop whole. The snap flash fires when it is complete. `R` replays it. A drag completes it at once. Reduced motion skips it. Chosen from nine; the others were removed on purpose.

- Comb: the same hex board continues to every edge, drawn in the ground shader. A slow swell travels outward.
- No walking light on the beams. It was removed on purpose.
- Orbit: drag to leave the `(1, -1, 1)` view. Joints move to their walked 3D positions. The angled faces remain part of the rods as impossible joins open. On release, the camera springs back and plays the reveal's snap flash once it settles.
- Space or double-click plays the reveal. One small turn plays by itself after 7 s, as the only hint.
- `D` or `?dusk=1`: dark ground, same beams. `F`: fullscreen.
- Reduced motion: no swell or unprompted turn. Drag still works.
- With `?c=true` all of this is off. No random numbers were added, so seeds give the same pieces.

## Bootloader and seeds

`public/bootloader.js` is the bootloader.art runtime (`boot:web@1.0.0`). It is a standalone script tag. Do not bundle it. `src/bootloader.ts` only reads `window.$bootloader`.

`src/seed.ts` copies that file's seed parsing and sfc32. The contact sheet needs many generators on one page. The bootloader only makes one. Keep the two in sync. A short `?s=` is stripped to hex, sliced to 64 chars, and padded with `0`.

The bootloader publishes Footprint, Symmetry, Density, Palette, Corners, Void, Character, Weaves, and Rarity. Weaves counts cells rendered as separate rod layers. Each weave adds one point up to five, with one additional point at three or more weaves. One layout roll assigns 8% each to Gazer and Wanderer. Placement requires a suitable seat for the selected character. Either character adds six points, Midnight five, Round and Dense two each, and any Void one. Mirror and Threefold add two points each. Sixfold adds three. Uncommon starts at six points, Rare at ten, and Legendary requires either Midnight with a character or fifteen points with at least two weaves. Both characters are depth-tested 3D figures attached to the supporting beam layer. Midnight uses amber and blue-violet shading, and pastel palettes use dark grayscale. The contact sheet also shows Topology, Cells, Loops, and Paradoxes as filterable diagnostics.

The sheet (`sheet.html`, `src/sheet/Sheet.tsx`) generates a batch, paints thumbnails through one shared `WebGLRenderer` (`paintHiveStill`), and can filter by trait. One context per hive would exhaust the browser.

## Files

| Path | Role |
| --- | --- |
| `src/hive.ts` | Board, search, tiles, measure, topology names |
| `src/style.ts` | Palettes, corners trait, `pickStyle` |
| `src/features.ts` | Trait record for the bootloader and the sheet |
| `src/solidView.ts` | Camera, screen axes, pixels per world unit |
| `src/solidScene.ts` | Beams, elbows, grit shader, ground, grid, stills |
| `src/HiveThree.tsx` | Canvas, build and orbit timing, pointer light |
| `src/App.tsx` | Boot, generate, publish features, mount the view |
| `src/HiveMark.tsx` | Unused 2D mark |
| `src/sheet/Sheet.tsx` | Contact sheet |
| `src/seed.ts` | Seeded RNG, twin of the bootloader |
| `public/bootloader.js` | Do not bundle |

## Decisions already made

- Ground is flat and clean. No visible grain.
- No neon: no point lights, and no glow painted into corners.
- No bevel. Beam edges are a sharp square. An earlier chamfer on 3-way joints was removed on purpose.
- Only a 2-arm elbow rounds, and only when the hive rolled Round. 3 or more arms were better as the old boxes.
- Straight two-arm joints (opposite ends of one axis) are not corners.
- Do not put fillets on T or cross joints. Those left gaps and pinches.
- Camera winding stays flipped. Compensate in the material, not by reversing the geometry.
