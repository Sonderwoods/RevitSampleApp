# Cloudburst – hydrological and hydraulic methods

> [!WARNING]
> **Not verified.** Cloudburst is an **example app**. It exists to demonstrate a software stack: a Rust engine
> compiled to a Windows DLL and to WebAssembly, Rhino and Revit plug-ins, a web app, Tauri desktop installers and
> access to the Danish elevation model (DHM) API. The methods below were implemented from the literature by
> software developers. **No hydraulic engineer has reviewed or validated them.** Do not use the results for design,
> permits, insurance or compliance. Results are indicative screening output at best.
>
> Feedback is very welcome, especially on the hydraulics: please
> [open an issue](https://github.com/Sonderwoods/RevitSampleApp/issues).

This document describes what the engine in `Shared/cloudburst-core` actually does, as read from the source. File
paths below are relative to that folder unless they start with `docs/`. Infiltration and losses are covered in more
depth in [physics-permeability.md](physics-permeability.md); terrain sources in [map-sources.md](map-sources.md);
the original requirements in [PRD.md](PRD.md). Where the PRD and the code differ, this document follows the code.

## 1. Pipeline overview

```
site description (terrain meshes, buildings, regions, walls/kerbs, bridge cut-outs, boundary)
  └─ grid builder (src/grid.rs) ─► uniform square raster: z, material, soil, compaction, sewer mode, building id, active
       └─ per-cell parameters (src/hydro.rs): Manning n, Horton fc/f0, initial loss, sub-base, sewer loss, C
            ├─ rain (src/rain.rs): depth in mm (M1) or a hyetograph (M2), × climate factor
            ├─ M1 instant model (src/instant.rs): depressions ("bluespots"), fill–spill, flow accumulation, flow paths
            ├─ M2 dynamic model (src/dynamic.rs + src/infiltration.rs): 2D local-inertial shallow water over time
            └─ retention panel (src/retention.rs): reduced area, rational-method peak, storage for a discharge limit
```

Units inside the engine are SI (m, m/s, m³). Per-cell state is `f32`; mass totals are `f64`.

## 2. Grid rasterisation (`src/grid.rs`, `src/raster.rs`)

| Step | What the code does |
| --- | --- |
| Cell size | Default 1.0 m. Raised automatically (with a warning) to keep the grid under `max_cells` (default 2 M). |
| Terrain | Triangle meshes are scan-converted at **cell centres** (barycentric interpolation; highest surface wins; a "design terrain" replaces the existing one where present). No averaging inside a cell. |
| Holes | Cells not covered by terrain take the height of the nearest covered cell (4-neighbour flood) and are marked **inactive**. Cells outside the boundary polygon are also inactive. Inactive cells get no rain but remain part of the flow domain. |
| Raster files | GeoTIFF / Esri ASCII import (`src/raster.rs`). The Rhino/Revit hosts point-sample every n-th pixel; the web app aggregates DHM to the cell size with mean/min/max first (`docs/map-sources.md`). |
| Bridge cut-outs | Cells inside a cut-out polygon are lowered to the lowest terrain cell in the ring just outside it. A warning is raised when no cut-outs are set, because DHM/Terræn keeps bridge decks. |
| Materials, soils, sewer | Region polygons/meshes set material, JB soil class (default JB 6), compaction and sewer mode. Default material is compacted lawn. |
| Buildings | Footprint cells are raised to `terrain + 5 m` (`building_min_height`). Roof-mesh heights are only used if `use_roof_height` is on (off by default). The building is a **solid block**: no floors, openings, basements or façades. |
| Walls / kerbs | Polylines are rasterised 4-connected (so water cannot leak diagonally) and raised to `terrain + height`. A negative height cuts an open channel (`terrain + height`). |

## 3. Per-cell parameters (`src/hydro.rs`, `src/palette.rs`, `data/palette.json`)

* **Manning n** from the material palette (e.g. asphalt 0.016, lawn 0.035, forest 0.15); building cells use the roof
  material. Face roughness in M2 is the mean of the two cells.
* **Initial loss Ia** (interception + depression storage) from the palette, e.g. asphalt 1.5 mm, lawn 4 mm,
  extensive green roof 15 mm, blue-green roof 60 mm.
* **Horton fc/f0**: soil-table materials (lawns, planting, forest, …) take fc/f0 from the JB table
  (Gade and Lerer 2022 via the PRD; compacted or loose row); other materials blend the palette's sand/clay rate by
  the soil's clay weight and set f0 = 3.5 fc. Building cells: 0. Decay **k = 5 h⁻¹** everywhere.
* **Moisture**: dry keeps f0; **moist (default)** uses max(f0/3, fc); wet uses fc.
* **Sub-base** (permeable pavers, porous asphalt, rain garden): finite storage (`storageMm`) draining to the subsoil
  at the JB fc. **Infiltration cap** per cell (intended for high groundwater): engine support only, no default.
* **Sewer** (sewer-connected cells = sealed materials except open water, plus roofs draining to the sewer):
  - mode 1 (**default**, combined): first **34 mm** of rain on the cell is removed (SCALGO Live convention per the PRD);
  - mode 2 (separate): 29 mm; mode 3: a constant sink in mm/h (default 10 mm/h); mode 0: none — but roofs that drain
    to the sewer still lose 34 mm.
* **Runoff coefficients**: `C_cloudburst` (event coefficient used by M1, blended sand → clay) and `C_normal`
  (Danish administrative coefficient, used only by the retention panel).
* **Climate factor** multiplies rain (default 1.4; presets use 1.3 for T = 10 and 1.4 for T = 100).

## 4. Rain (`src/rain.rs`)

* **IDF (indicative)**: `i(d, T) = 240 · (T/10)^0.227 / (d + 5)^0.835` µm/s, d in minutes. Calibrated only so the
  4-hour depths are ≈ 35 mm (T = 10) and ≈ 59 mm (T = 100) for Odense (Skrift 30 values quoted in the PRD). It is
  **not** the Spildevandskomiteen Skrift 30/32 regional model.
* **Chicago Design Storm (CDS)** by alternating blocks: block increments of the IDF depth curve, largest block at the
  peak position (default 0.5, centred), alternating right/left; the series is then scaled to the target depth.
  Presets use **1-minute blocks over 4 hours**: T = 100 peaks at ≈ 327 mm/h (≈ 457 mm/h with factor 1.4).
* **Box rain**: constant intensity (presets: 120 mm / 2 h "2011 test", 83 mm / 4 h).
* M2 reads the hyetograph as a step function (left-point value) × climate factor.

## 5. M1 – instant model (`src/instant.rs`)

A static, volume-only model: where does water collect, how full do depressions get, where does it flow?

1. **Effective rain** per cell: `R = max(0, min(C·P, P − Ia) − sewer)`, with P = rain depth × climate factor and
   `sewer` = sewer initial loss + sewer capacity × **4 h (fixed)**. Inactive cells produce no runoff. M1 does not
   use the Horton table; infiltration is folded into C.
2. **Priority-flood** (Barnes et al. 2014, with a FIFO "pit" queue), 8-connected, seeded from **all grid edges**
   (edges are always outlets in M1). Produces the filled surface `w`, the parent cell each cell was reached from,
   and the pop order.
3. **Bluespots**: 4-connected components of cells with `w − z > 0.1 mm` and equal fill level. Capacity = Σ(w − z)·A.
4. **Routing** in reverse pop order. Outside bluespots, runoff is split over downslope neighbours on the filled
   surface by **multiple-flow-direction** weights `(drop/distance)^1.1`, × 0.7071 for diagonals (the exponent 1.1
   matches Freeman 1991; that attribution is ours, the code cites no source). Flat cells pass flow to their
   priority-flood parent. Inside a bluespot all incoming flow is pooled; at the bluespot's entry (spill) cell the
   excess over capacity spills to the parent cell, i.e. downstream; cascades follow naturally. Flow reaching an edge
   leaves the domain.
5. **Water level** of a partly full bluespot: the level L with Σ max(0, L − zᵢ)·A = stored volume, over all cells of
   the bluespot (a single level, as if all cells were connected at every level).
6. **Indicative "spill rain"** per bluespot: capacity / contributing area + a fixed 5 mm loss.
7. **Flow paths** (display only): steepest-receiver lines from cells in the top ~2.5 % of accumulated volume
   (≥ 2 m³), smoothed with Chaikin corner cutting.

Conservation is exact by construction: effective rain = stored + outflow.

## 6. M2 – dynamic model (`src/dynamic.rs`, `src/infiltration.rs`)

Rain-on-grid 2D **local-inertial** shallow-water model (Bates, Horritt and Fewtrell 2010) with the
**de Almeida et al. (2012)** flux weighting, on a staggered grid (depth at cell centres, unit discharge q on faces).

**Face flux** (each x and y face, η = z + h):

```
h_f = max(η_a, η_b) − max(z_a, z_b)                    (flux = 0 if h_f ≤ h_dry = 1 mm)
q_w = θ·q_i + (1 − θ)/2·(q_{i−1} + q_{i+1})            θ = 0.8
q   = (q_w − g·h_f·Δt·(η_b − η_a)/Δx) / (1 + g·Δt·n²·|q_w| / h_f^(7/3))
|q| ≤ h_f·√(g·h_f)                                     (Froude ≤ 1 limiter)
```

* Optional depth-dependent roughness (off by default): `n(h_f) = n + (2n − n)·exp(−h_f / 0.025 m)`, i.e. twice the
  palette n for very thin films.
* **Positivity limiter**: a cell's outflows are scaled down if they would remove more water than it holds; depths are
  then clamped at 0.
* **Time step**: `Δt = α·Δx / √(2·g·h_max)` with α = 0.7 (clamped 0.05–0.9), h_max floored at 0.01 m,
  Δt ≤ 10 s, and Δt ≤ 5 s while it rains. This is the PRD's `α·Δx/√(g·h)` with an extra factor 2 for 2D stability.
* **Boundaries**: closed edges have zero flux. Open edges (default) drain by **normal-depth Manning**,
  `q = h^(5/3)·√S / n` with S = local bed slope towards the edge, **minimum 0.001**, capped at critical flux. Open
  edges therefore always drain outwards (no backwater, tide or river level, no inflow hydrograph).
* **Per-cell sources, in order** (`docs/physics-permeability.md` §1.3): flux divergence → rain on active cells →
  initial-loss bucket (direct rain only) → sewer initial-loss bucket → add net rain → sewer capacity sink →
  infiltration → running maxima.
* **Infiltration**: *modified Horton* driven by cumulative infiltration F (capacity decays only while water
  infiltrates, not while dry). Per step the capacity is the exact integral of the Horton curve from the current
  state; actual infiltration = min(capacity, sub-base room + drainage, cap − F, available water). Available water
  includes ponded water and run-on. No recovery of capacity after rain.
* **Run length**: rain duration + 120 min (default) so ponds settle.
* **Outputs**: max depth, max velocity, time of max depth, final depth, depth frames (default every 300 s,
  ≤ 120 frames), probe series (every 60 s), cumulative infiltration, peak sub-base fill, and a **mass balance**
  (rain, initial loss, infiltrated, sewer, boundary out, stored, relative error).
* **Velocity** is a cell-centre estimate: the mean of the two opposite face discharges in x and in y, magnitude
  divided by h; recorded only where h > 5 mm and capped at 10 m/s.
* **Hazard** = `h·(v + 0.5)`; `h·v > 0.5 m²/s` is flagged (PRD OUT-3). The form resembles the UK flood hazard rating
  without a debris factor; that is our reading, the PRD cites no source and no hazard classes are applied.
* **Compute**: multithreaded CPU (rayon) in the native DLL/desktop builds; the WebAssembly build appears to be compiled
  without the `parallel` feature (single-threaded). The PRD's GPU solver is **not implemented**.

## 7. Retention panel (`src/retention.rs`)

Reduced area = Σ C_normal·A over active cells. Peak flow by the **rational method** with i(10 min, T) × climate
factor. Required storage = max over durations d (5 min to 72 h) of `(i(d,T)·A_red − Q_out)·d`, × safety factor 1.2.
Uses the indicative IDF above; infiltration, soils and terrain play no part.

## 8. Limitations

### Overall

* **Not reviewed by a hydraulic engineer**; parameters and methods are taken from the PRD and literature as
  understood by developers.
* **No pipe network.** The sewer is a lumped loss (a 34/29 mm bucket or a constant mm/h sink) on sewer-connected
  cells. No inlet capacity, surcharge, manhole outflow or SWMM coupling (PRD milestone M3 is not built).
* **Buildings are solid 5 m blocks.** Building height, floors, entrances, basements and light wells do not change the
  flow. Roof water either goes to the sewer (after the 34 mm loss the excess runs off the block edge) or falls
  straight off the block; there are no gutters or downpipes.
* **No culverts, underpasses or pipes under roads.** Walls can only raise or open-cut the terrain. Missing culverts
  give false ponding upstream; bridges not cut out act as dams.
* **Terrain quality governs everything.** Results depend on the DTM (DHM/Terræn 0.4 m is good; 25–30 m global DEMs
  are not suitable), on bridge cut-outs and on resampling. Kerbs and gutters narrower than a cell are lost unless
  drawn as walls; point sampling in the Rhino/Revit hosts can hit or miss them.
* **Grid resolution**: default 1 m, coarsened automatically for large sites. Results (flow paths, depression extents,
  velocities) change with cell size and grid alignment; no grid-convergence study has been done.
* **OSM data** (web app) for buildings, land cover and bridges is incomplete: unmapped yards keep the default
  material (lawn), road widths are typical values, and building heights are irrelevant (see above).
* **Rain is indicative**: the IDF is a two-parameter fit to two numbers, not an official curve. Use Skrift 32 values
  for real projects. The 1-minute CDS gives very high peaks; always also run a box rain.
* **No groundwater, saturation-excess runoff or rising water table**; only an optional, caller-supplied cap on F.
* **Single event**: no recovery of infiltration capacity, green/blue-green roofs never drain, sub-bases start empty.
* **Material parameters** (C_cloudburst, Manning n, Ia, palette rates, CIRIA-derived values) are engineering
  estimates, not checked against primary sources.
* **CPU only**; a large site at 1 m can take tens of minutes in M2.

### M1 (instant)

* No time, velocity or hazard; a pure volume balance on the final state.
* Losses use event coefficients C rather than the soil table, so M1 and M2 disagree on soil surfaces
  (finding F10 in `docs/physics-permeability.md`); run-on never infiltrates in M1.
* Nested depressions are not resolved: a bluespot is the maximal filled region with **one** water level, so
  sub-basins inside a large bluespot fill simultaneously rather than in order. The PRD's depression hierarchy and
  fill–spill–merge (Barnes, Callaghan and Wickert 2021) is not implemented as such.
* Edges are always outlets, whatever the M2 boundary setting.
* The sewer capacity sink is counted over a fixed 4 h, whatever the rain duration; the "spill rain" figure uses a
  fixed 5 mm loss.

### M2 (dynamic)

* Local-inertial equations neglect convective acceleration; they are known to be unreliable for supercritical flow
  and steep slopes. The Froude ≤ 1 cap keeps the scheme stable but is not physics (e.g. water falling off building
  blocks or down steep streets).
* Open boundaries are a normal-depth approximation with a minimum slope of 0.1 %; no fixed-level, tide or inflow
  boundaries; no point inflows.
* Velocity and hazard are coarse cell-centre estimates; hazard has no debris factor and no classification.
* The initial-loss bucket only takes rain on the cell, and rain only starts to infiltrate once it is full.
* Horton k is the same for all soils; f0 = 3.5 fc for non-soil-table materials; moisture is a single global switch.
* Sub-bases have no underdrain, outlet or lateral flow; rain gardens and swales only store water if their depression is
  modelled in the terrain (`pondingMm` is not applied).
* `f32` state: small round-off over long runs (mass error is reported for every run).

## 9. Validation

### Done (automated tests, `cargo test --release`)

| Test | Where | What it shows |
| --- | --- | --- |
| Lake at rest | `src/dynamic.rs` `lake_at_rest_stays_still` | Still water over uneven bed: velocities < 1e-4 m/s |
| Tilted plane vs kinematic wave | `src/dynamic.rs` `tilted_plane_reaches_kinematic_steady_state` | Outlet **depth** within **15 %** of the kinematic-wave depth (the PRD asks 5 % on outflow) |
| Rain-on-grid mass balance | `src/dynamic.rs`, `tests/benchmarks.rs`, `tests/permeability.rs` | Error < 0.1 % (≈ 1e-6 typical; 3e-7 with infiltration on) |
| Closed bowl | `src/dynamic.rs` `bowl_ponding_matches_rain_volume_when_closed` | Stored = rain volume within 0.1 % |
| "EA Test 2 style" depression filling | `tests/benchmarks.rs` | A **synthetic** case in the spirit of EA Test 2: volume conserved, levels flat within 10 cm. Not the official geometry; not compared with published packages |
| Urban site end to end | `tests/benchmarks.rs` | Runs; roofs hold no water; mass error < 0.1 % |
| M1 priority-flood, fill–spill, cascades | `src/instant.rs` tests | Bowl capacity ≈ cone volume; partial fill within 15 %; exact conservation |
| Horton, sub-base, cap, losses | `src/infiltration.rs`, `tests/permeability.rs` | Match closed-form answers (within 0.05–0.1 mm); converge with Δt |
| Time-step sensitivity | `tests/permeability.rs` | Halving Δt (α 0.6 → 0.3) changes infiltrated volume by 0.2 % |
| M1 vs M2 | `tests/permeability.rs` | Agree within 3 % of P on **non-infiltrating** surfaces only |
| Rain presets, retention | `src/rain.rs`, `src/retention.rs` | Depths/peaks pinned; retention equals a hand calculation |

These tests show that the equations are **solved as intended** on simple cases. They do not show that the methods or
parameters represent real cloudbursts.

### Not done

* UK Environment Agency benchmark tests (Néelz and Pender 2013, SC120002), including **Test 8A** (urban, rain plus
  point inflow) and the real **Test 2**: not run.
* Comparison with SCALGO Live bluespots or a MIKE / other calibrated model for a real site.
* Comparison with any observed flood (photos, insurance claims, gauges).
* M1 vs M2 bluespot volumes (PRD: within 15 %) on infiltrating surfaces.
* Grid-convergence and boundary-placement studies.
* Checking palette, Manning and soil values against primary sources.

## 10. What we would like feedback on

1. **Local-inertial scheme**: are θ = 0.8, α = 0.7 with `Δt = α·Δx/√(2gh_max)`, h_dry = 1 mm and the Froude ≤ 1 cap
   reasonable for 0.5–2 m urban grids? Is the √2 factor in the time step right or needlessly conservative?
2. **Steep features**: how should water leaving 5 m building blocks or flowing down steep streets be handled? Is it
   acceptable to model buildings as raised blocks at all, versus holes/reflective boundaries?
3. **Open boundaries**: is normal-depth outflow with a 0.1 % minimum slope sensible, or should edges use a
   critical-depth or fixed-level condition?
4. **Sewer**: is a 34 mm (combined) / 29 mm (separate) initial loss a defensible screening assumption for Danish
   cloudbursts? Would a capacity sink (mm/h) or an inlet-limited sink be better without a pipe model?
5. **Roughness**: are the palette Manning values appropriate for 1–10 cm sheet flow? Is the optional
   `n·(1 + e^(−h/0.025))` thin-film rule meaningful, and what would you use instead?
6. **Infiltration**: are Horton k = 5 h⁻¹, the JB fc/f0 table, f0 = 3.5 fc and the moisture rule (moist = f0/3)
   reasonable? Should the initial loss also take run-on?
7. **M1**: are the cloudburst coefficients C sensible? How much does single-level filling of compound depressions
   matter compared with a full fill–spill–merge hierarchy?
8. **Hazard**: what velocity estimate and hazard formula/classes are appropriate for urban screening?
9. **Design rain**: 1-minute CDS blocks, peak at the centre, the indicative IDF fit — acceptable for screening, or
   should the default be a box rain or official Skrift 32 series?
10. **Benchmarks**: which benchmark set and tolerances would convince you (EA SC120002 tests, a SCALGO or MIKE
    comparison, a documented observed event)?

## References

* Bates, P.D., Horritt, M.S. and Fewtrell, T.J. (2010). A simple inertial formulation of the shallow water equations
  for efficient two-dimensional flood inundation modelling. *Journal of Hydrology* 387.
* de Almeida, G.A.M., Bates, P., Freer, J.E. and Souvignet, M. (2012). Improving the stability of a simple
  formulation of the shallow water equations for 2-D flood modeling. *Water Resources Research* 48.
* Barnes, R., Lehman, C. and Mulla, D. (2014). Priority-flood: An optimal depression-filling and watershed-labeling
  algorithm for digital elevation models. *Computers & Geosciences* 62.
* Barnes, R., Callaghan, K.L. and Wickert, A.D. (2021). Computing water flow through complex landscapes, part 3:
  Fill–Spill–Merge (cited in the PRD; only partly reflected in the code, see §8).
* Freeman, T.G. (1991). Calculating catchment area with divergent flow based on a regular grid. *Computers &
  Geosciences* 17 (our attribution for the MFD exponent 1.1).
* Gade, A. and Lerer, S. (2022). SCALGO Live Denmark model report (JB soil Horton parameters, via the PRD).
* Néelz, S. and Pender, G. (2013). Benchmarking the latest generation of 2D hydraulic modelling packages.
  Environment Agency report SC120002.
* Spildevandskomiteen Skrift 27, 30 and 32 (Danish design rain and service levels; values quoted in the PRD).
