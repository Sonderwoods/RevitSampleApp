# Cloudburst – rainwater screening for Rhino 8, Grasshopper and Revit 2026

Shows designers where rainwater flows and ponds on a site during a cloudburst, and how a design change alters that —
inside the modelling tool, in seconds. Built from [docs/PRD.md](docs/PRD.md).

> [!WARNING]
> **This is an example app, and its methods are not verified.** Cloudburst exists to show what one stack can do:
> Tauri desktop installers, a Rust back end and engine (native DLL and WebAssembly), Rhino 8 / Grasshopper and
> Revit 2026 plug-ins, a web app, and live data from the Danish elevation model (DHM) API and OpenStreetMap.
> The hydrology and hydraulics were implemented from the literature by software developers. **No hydraulic
> engineer has reviewed or validated them.** Do not use the results for design, permits, insurance or compliance.
> Read [Methods and limitations](#methods-and-limitations) and the full write-up in [docs/METHODS.md](docs/METHODS.md).
>
> **We are open to feedback, especially on the hydraulics.** If you work with urban flood modelling,
> [open an issue](https://github.com/Sonderwoods/RevitSampleApp/issues). The questions we would most like answered
> are at the end of [docs/METHODS.md](docs/METHODS.md#10-what-we-would-like-feedback-on).

The deployed web app says the same: a chip in the top bar, a notice on the start page and an *About* sheet with the
architecture, methods, limitations and a feedback link (`Web/js/about.js`).

## What it demonstrates

| Area | What is shown | Where |
| --- | --- | --- |
| Rust engine | One crate with every calculation, behind a C ABI. It is compiled to a Windows DLL for .NET and to WebAssembly for the browser | `Shared/cloudburst-core` |
| Tauri installers | Tauri 2 desktop app: `.msi` and a per-user setup `.exe` that also offers to install the Revit add-in and Rhino plug-in. Its Rust back end downloads DHM terrain and OpenStreetMap data natively (no CORS, no local server) | `Desktop/`, `.github/workflows/release.yml` |
| Rhino / Grasshopper | `.rhp` plug-in with a display conduit, `.gha` components, and a Yak package | `Rhino/` |
| Revit | Revit 2026 add-in with a ribbon, a dockable pane and DirectShape results | `Revit/` |
| Shared .NET UI | One WPF panel and host contract (`ICloudburstHost`) used by both CAD hosts | `Shared/Cloudburst.Net`, `Shared/Cloudburst.UI` |
| DHM API access | DHM/Terræn through the Datafordeler or Dataforsyningen WCS with an API key, via the browser, the `serve.py` relay or the desktop back end | `Web/js/sources/dhm.js`, `Web/serve.py`, `Desktop/src-tauri/src/main.rs` |
| OpenStreetMap | Buildings, land cover and bridge cut-outs from the Overpass API, fetched automatically for imported terrain | `Web/js/sources/osm.js` |
| Design editing | Swap surfaces, edit building footprints (drag corners, add kinks, remove corners, −/+ floors on the roof), save and compare options, PDF report | `Web/app.js`, `Web/js/building-editor.js`, `Web/js/report*.js` |
| CI / delivery | Linux cross-builds and tests, Windows installer job, GitHub Pages deployment of the web app | `.github/workflows/` |

## Full architecture

```mermaid
flowchart TB
  subgraph FE["Front ends"]
    WEB["Web app (PWA, GitHub Pages)<br/>Web/ – JS ES modules, no build step"]
    DESK["Desktop app – Tauri 2<br/>Desktop/ – same Web/ front end<br/>.msi / setup .exe"]
    RH["Rhino 8 plug-in (.rhp)<br/>+ Grasshopper (.gha), Yak package"]
    RV["Revit 2026 add-in<br/>ribbon + dockable pane"]
  end
  subgraph NET[".NET 8 (Windows)"]
    UI["Cloudburst.UI – shared WPF panel"]
    NW["Cloudburst.Net – P/Invoke wrapper,<br/>SiteModel, ICloudburstHost"]
  end
  subgraph RUSTBE["Rust back end (desktop)"]
    TCMD["Tauri commands:<br/>fetch_dhm, fetch_overpass (ureq)"]
  end
  WORKER["Web Worker<br/>engine-worker.js + cloudburst-wasm.js"]
  WASM["cloudburst_core.wasm"]
  DLL["cloudburst_core.dll (C ABI, ffi.rs)"]
  subgraph CORE["cloudburst-core (Rust)"]
    GRID["grid.rs – rasterise terrain, buildings,<br/>kerbs, bridge cut-outs, materials, soils"]
    M1["instant.rs – Priority-Flood bluespots,<br/>fill–spill, MFD flow paths"]
    M2["dynamic.rs – local-inertial 2D shallow water,<br/>rain-on-grid, losses, mass balance"]
    AUX["rain.rs · infiltration.rs · retention.rs · raster.rs"]
  end
  subgraph DATA["Data"]
    DHM["DHM/Terræn WCS<br/>(Datafordeler / Dataforsyningen, API key)"]
    OSM["OpenStreetMap – Overpass API"]
    DEM["AWS Terrain Tiles · Copernicus GLO-30"]
    FILES["Terrain files: GeoTIFF, .asc, .xyz"]
  end
  RELAY["serve.py – local relay<br/>(DHM, Overpass, Copernicus)"]

  WEB --> WORKER --> WASM --> CORE
  DESK --> WORKER
  DESK -. invoke .-> TCMD
  RH --> UI
  RV --> UI
  UI --> NW --> DLL --> CORE
  TCMD --> DHM
  TCMD --> OSM
  WEB --> RELAY --> DHM
  RELAY --> OSM
  WEB --> DEM
  WEB --> FILES
  RH --> FILES
  RV --> FILES
```

## Architecture (folders)

```
Shared/
  cloudburst-core/        Rust engine (all calculations), C ABI → cloudburst_core.dll / .so / (wasm later)
    src/grid.rs             site → raster: terrain, design terrain, buildings (+5 m blocks), kerbs/channels,
                            bridge cut-outs, materials, JB soils, sewer zones          (IN-1…IN-6)
    src/instant.rs          M1: priority-flood bluespots, fill–spill cascade, MFD flow paths   (< 0.4 s / 1 M cells)
    src/dynamic.rs          M2: local-inertial 2D shallow water (Bates 2010 / de Almeida 2012), rayon-parallel,
                            rain-on-grid, initial-loss bucket, modified Horton, sewer loss, mass balance
    src/rain.rs             indicative Danish IDF, CDS (alternating block), box rain
    src/retention.rs        reduced area, rational peak, required storage                       (OUT-8)
    src/ffi.rs              C ABI used by .NET
    tests/, examples/bench  validation + performance (cargo test / cargo run --example bench)
  Cloudburst.Net/         .NET wrapper (P/Invoke), host-neutral SiteModel, palette, rain presets, result visuals,
                          option comparison, demo site, ICloudburstHost (the contract every CAD host implements)
  Cloudburst.Net.Tests/   end-to-end tests C# → Rust (run on Linux CI)
  Cloudburst.UI/          shared WPF panel used by both Rhino and Revit
  Cloudburst.Standalone/  (optional) the UI with a fake host — demo without CAD
Rhino/
  Cloudburst.Rhino/       Rhino 8 plug-in (.rhp): `Cloudburst` command opens the panel; RhinoHost; display conduit
  Cloudburst.Grasshopper/ Grasshopper components (.gha): Grid, Materials, Rain, Solve Instant/Dynamic, Results, Compare
Revit/
  Cloudburst.Revit/       Revit 2026 add-in: ribbon + dockable pane; RevitHost via ExternalEvent; DirectShape results
```

One engine, three front-ends. The Rust core has no CAD dependencies, so the same crate can later be compiled to
WebAssembly or wrapped in a small server for a web viewer.

![Demo site: instant vs dynamic model](docs/demo_results.png)

*Built-in demo site (300 × 200 m, 1 m grid, T = 100 CDS 83 mm). Top: instant model (bluespots and flow paths, 20 ms). Bottom: dynamic model max depth (4.5 h simulated in 42 s on 4 cores, mass error 3e-6). Rendered straight from engine output.*

## Build

Windows (produces `dist/`):

```powershell
./build.ps1
```

Linux / CI (cross-compiles the Windows DLL with mingw and runs all tests):

```bash
./build.sh
```

Tests only:

```bash
cd Shared/cloudburst-core && cargo test --release
```

```bash
dotnet test Shared/Cloudburst.Net.Tests
```

Performance check:

```bash
cd Shared/cloudburst-core && cargo run --release --example bench
```

## Debugging from Visual Studio (F5)

Open `Cloudburst.sln` (VS 2022 17.8+, .NET 8 SDK). Rust is optional, because a prebuilt engine is in
`Shared/cloudburst-core/prebuilt/win-x64/`. If you change the Rust code, run `cargo build --release` in
`Shared/cloudburst-core` and the build picks up `target/release/cloudburst_core.dll` instead.

| Startup project | Launch profile | What happens |
| --- | --- | --- |
| `Cloudburst.Rhino` | **Rhino 8** | Starts Rhino 8 (`/netcore`). `RHINO_PACKAGE_DIRS` points at `Rhino/dist/Debug/`, where every build copies the .rhp, .gha and DLLs. Type `Cloudburst`. |
| `Cloudburst.Rhino` or `Cloudburst.Grasshopper` | **Rhino 8 + Grasshopper** | Same, and opens Grasshopper (components under the *Cloudburst* tab). |
| `Cloudburst.Revit` | **Revit 2026** | A Debug build writes `%AppData%\Autodesk\Revit\Addins\2026\Cloudburst.Debug.addin`, which points at `bin\Debug\…\Cloudburst.Revit.dll`, so nothing is copied and breakpoints just work. |
| `Cloudburst.Standalone` | (default) | The shared panel and a 2D map without any CAD app. This is the fastest UI loop. |

Notes:
* If Rhino doesn't pick the plug-in up from `RHINO_PACKAGE_DIRS`, drag `Rhino/dist/Debug/Cloudburst.Rhino.rhp` into Rhino once.
  Rhino remembers that path, and later builds overwrite the file there.
* Don't install the release Revit add-in (`install.ps1`) while debugging. Both register the same dockable pane.
  Delete `Cloudburst.Debug.addin` to stop loading the debug build.
* Revit and Rhino lock the DLLs while running, so close them before rebuilding.
* The launch profiles assume the default install paths (`C:\Program Files\Rhino 8\…`, `C:\Program Files\Autodesk\Revit 2026\…`).
  Edit `Properties/launchSettings.json` if yours differ.

## Desktop app and web app

* **Desktop app (Windows)**: `Desktop/` is a Tauri 2 app that wraps the web front end and downloads DHM terrain natively.
  CI (`desktop-windows` job) builds the `.msi` and setup `.exe` installers; `./build.sh` also cross-compiles a portable
  `dist/Desktop/Cloudburst.exe`. It needs the WebView2 runtime, which ships with Windows 10/11. See [Desktop/README.md](Desktop/README.md).
* **Web app**: `Web/`. Double-click `Cloudburst Web.bat`, or open the GitHub Pages site (`.github/workflows/pages.yml`).
  It can be installed as an Edge/Chrome app. See [Web/README.md](Web/README.md).
* **Real terrain** for any Danish location needs a free Datafordeler API key from
  **https://portal.datafordeler.dk/hjem** (MitID/NemID or e-mail login). See [docs/DHM_API_KEY.md](docs/DHM_API_KEY.md).

## Install

* **Everything (easiest)**: run `Cloudburst_<version>_x64-setup.exe` from the release page. It needs no administrator
  rights, installs the desktop app, and offers to install the Revit 2026 add-in and the Rhino 8 + Grasshopper plug-in
  when it finds those programs. Uninstalling removes them again. (The `.msi` installs the desktop app only and needs
  administrator rights.)
* **Rhino 8 (Yak package)**: drag `cloudburst-<version>-…-win.yak` from the release page into Rhino 8 and
  restart Rhino. It installs the plug-in and the Grasshopper components together. Build it yourself with
  `./Rhino/pack-yak.ps1` after `./build.ps1`.
* **Rhino 8 (manual)**: drag `dist/Rhino/Cloudburst.Rhino.rhp` into Rhino, run `Cloudburst`. Grasshopper: copy
  `Cloudburst.Grasshopper.gha` *and the DLLs next to it* into the Grasshopper Libraries folder (or add `dist/Rhino` as a
  library folder). See [Rhino/README.md](Rhino/README.md).
* **Revit 2026**: copy `dist/Revit/Cloudburst.addin` and the `dist/Revit/Cloudburst/` folder to
  `%AppData%\Autodesk\Revit\Addins\2026\`. See [Revit/README.md](Revit/README.md).

## Validation status (automated)

| Test (PRD) | Where | Status |
| --- | --- | --- |
| Lake at rest | `dynamic::tests::lake_at_rest_stays_still` | ✅ velocities < 1e-4 m/s |
| Tilted plane vs kinematic wave | `dynamic::tests::tilted_plane_reaches_kinematic_steady_state` | ✅ within 15 % (PRD asks 5 % on outflow) |
| Rain-on-grid mass balance | `dynamic::tests::rain_on_grid_conserves_mass` + site test | ✅ error ~1e-6 (target 0.1 %) |
| Floodplain depression filling (EA Test 2 style) | `tests/benchmarks.rs` | ✅ volume conserved, flat levels |
| M1 fill–spill conservation and cascades | `instant::tests` | ✅ |
| Retention vs hand calculation | `retention::tests` | ✅ |
| Infiltration, sub-base storage, losses (closed forms, mass balance with infiltration) | `infiltration::tests`, `tests/permeability.rs` | ✅ see [docs/physics-permeability.md](docs/physics-permeability.md) |
| EA Test 8A, SCALGO comparison | — | ⏳ needs reference data / test site |

Performance on a 4-core container: M1 1 M cells 0.31 s, 4 M cells 1.6 s. M2 ≈ 55 M cell-steps/s on CPU
(≈ 20 min for 1 M cells × 8 h on 4 cores; scales with cores). A GPU backend (wgpu compute: DX12/Vulkan/Metal and
WebGPU) is the planned next step to reach the 5-minute target.

## Methods and limitations

A short summary. The full write-up, read from the engine source, is [docs/METHODS.md](docs/METHODS.md).
**None of it has been checked by a hydraulic engineer.**

| Part | Method (as implemented) | Main limitations |
| --- | --- | --- |
| Grid | The site becomes a uniform raster (1 m by default). Buildings are solid blocks at least +5 m high, kerbs and walls are raised lines, bridge decks are cut out. Materials and JB soils set roughness, losses and infiltration | Results depend on terrain resolution and quality. Buildings are blocks: **floors do not change the flow, only the footprint does**. No culverts or underpasses |
| Quick check (M1) | Priority-Flood depressions, fill–spill cascade, multiple-flow-direction paths (exponent 1.1). Runoff = `max(0, min(C·P, P − Ia) − sewer)` | No time or velocity. Nested depressions share one level (no full Fill–Spill–Merge hierarchy). Grid edges are always outlets |
| Full simulation (M2) | Local-inertial 2D shallow water (Bates et al. 2010, de Almeida et al. 2012), θ = 0.8, Δt = 0.7·Δx/√(2gh), semi-implicit Manning friction, Froude ≤ 1, 1 mm wet/dry threshold, normal-depth outflow at open edges. Modified Horton infiltration, initial losses. Hazard = h·(v + 0.5) | No pipe network: the sewer is a lumped loss (34/29 mm or a fixed rate), not SWMM. No groundwater. CPU only (single-threaded in the browser) |
| Rain | Chicago design storm (CDS) from an indicative Danish IDF fit (T10 4 h ≈ 35 mm, T100 4 h ≈ 59 mm) × climate factor | Not the official Skrift 30/32 values |
| Validation | Lake at rest, mass balance, closed-form infiltration, tilted plane within 15 % | Environment Agency benchmarks (Test 2/8A) not run. No comparison with SCALGO, MIKE or observed floods |

Feedback on any of this is welcome: [open an issue](https://github.com/Sonderwoods/RevitSampleApp/issues).

## Assumptions taken (to confirm)

* Rhino 8 / Grasshopper and Revit 2026, Windows. The shared UI is WPF, so it runs on Windows only. The engine itself is cross-platform.
* **Engine in Rust** behind a C ABI. Multithreaded CPU solver today; GPU (wgpu) planned. The CPU fallback is therefore the default.
* Danish defaults: palette and JB soil table from the PRD, sewer initial loss 34/29 mm, climate factors 1.2/1.3/1.4.
* Rain: an indicative IDF calibrated to the PRD numbers (T10 4 h ≈ 35 mm, T100 4 h ≈ 59 mm). Replace it with Skrift 32 values for real projects.
* Boundaries: open edges use normal-depth outflow with the local slope (min 0.1 %). M1 always treats edges as outlets.
* The 2D time step uses Δt = α·Δx/√(2gh), the 2D-stable form of the PRD formula (α = 0.7 kept).
* Roofs: a building cell is a +5 m block. "To sewer" roofs lose the sewer initial loss, and the excess runs off the footprint edge.
* Results are written into the CAD model as preview geometry (Rhino display conduit, Revit DirectShapes) and can be baked.
* DHM GeoTIFF import, M3 (SWMM coupling), ensemble mode and building façade flags are not built yet.
