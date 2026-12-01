// "About this app" sheet: this is an example app, the methods are not verified, how it is built, and where to send
// feedback. Opened from the topbar chip and the start-page notice. Keep in step with README.md and docs/METHODS.md.
import { h, icon } from './util.js';

export const REPO_URL = 'https://github.com/Sonderwoods/RevitSampleApp';
export const ISSUES_URL = `${REPO_URL}/issues`;
export const METHODS_URL = `${REPO_URL}/blob/main/docs/METHODS.md`;

const box = (title, sub, cls = '') => h(`div.arch-box${cls ? `.${cls}` : ''}`, h('b', title), sub ? h('small', sub) : null);
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

function architecture() {
  return h('div.arch', { role: 'img', 'aria-label': 'Architecture: four front ends share one Rust engine; data comes from DHM, OpenStreetMap and terrain files' },
    h('div.arch-row.arch-4',
      box('Web app', 'this page · PWA · GitHub Pages', 'fe'),
      box('Desktop app', 'Tauri 2 · .msi / setup .exe', 'fe'),
      box('Rhino 8 + Grasshopper', '.rhp plug-in · .gha · Yak package', 'fe'),
      box('Revit 2026', 'add-in · dockable pane', 'fe')),
    h('div.arch-row.arch-4',
      box('JS front end', 'ES modules, no build step; engine in a Web Worker'),
      box('Same front end + Rust back end', 'DHM and OSM downloads in Rust (no CORS)'),
      box('Shared .NET 8 layer', 'P/Invoke wrapper · shared WPF panel · ICloudburstHost', 'span2')),
    h('div.arch-row.arch-2',
      box('WebAssembly', 'cloudburst_core.wasm'),
      box('Native DLL', 'cloudburst_core.dll (C ABI)')),
    h('div.arch-row',
      box('cloudburst-core (Rust)', 'grid builder · instant model (bluespots, flow paths) · 2D shallow-water solver · rain · infiltration · retention', 'core')),
    h('div.arch-row.arch-4.arch-data',
      box('DHM/Terræn', 'Datafordeler / Dataforsyningen WCS, API key', 'data'),
      box('OpenStreetMap', 'Overpass API: buildings, land cover, bridges', 'data'),
      box('Global DEMs', 'AWS Terrain Tiles, Copernicus GLO-30', 'data'),
      box('Your files', 'GeoTIFF, ASCII grid, XYZ', 'data')));
}

export function openAbout() {
  if (document.querySelector('.about-overlay')) return;
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const overlay = h('div.dhm-overlay.about-overlay', { onclick: (e) => { if (e.target === overlay) close(); } },
    h('div.dhm-dialog.about-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'aboutTitle' },
      h('div.dhm-head',
        h('div', h('div.eyebrow', 'About this app'), h('h2#aboutTitle', 'An example app. The methods are not verified.')),
        h('button.btn.ghost', { onclick: close, html: icon('x', 16), title: 'Close', 'aria-label': 'Close' })),
      h('div.about-body',
        h('div.about-warn', { html: `${icon('alert', 16)}<span><b>Do not use the results for design, permits, insurance or compliance.</b> Cloudburst is an example app that shows what a stack like this can do. The hydraulic methods were implemented from the literature by software developers and <b>have not been reviewed or validated by a hydraulic engineer</b>. Read the results as indicative screening, at best.</span>` }),
        h('h3', 'What it demonstrates'),
        h('ul.about-list',
          h('li', h('b', 'One Rust engine, four front ends: '), 'the same calculation code runs as WebAssembly in this page, in the desktop app, and as a native DLL inside Rhino 8 / Grasshopper and Revit 2026.'),
          h('li', h('b', 'Tauri desktop app with installers: '), 'one setup .exe installs the app and, when it finds them, the Revit add-in and the Rhino plug-in. A Rust back end downloads terrain and OpenStreetMap data natively.'),
          h('li', h('b', 'Rhino and Revit plug-ins: '), 'a shared WPF panel, geometry read from the model, and results written back as preview geometry.'),
          h('li', h('b', 'Live map data: '), 'Danish elevation model (DHM/Terræn) through the Datafordeler / Dataforsyningen API, OpenStreetMap buildings and land cover through Overpass, global DEMs and terrain files.'),
          h('li', h('b', 'Design editing in the browser: '), 'swap surfaces, edit building footprints and floors, compare options, and export a PDF report.')),
        h('h3', 'Architecture'),
        architecture(),
        h('h3', 'Methods, in one paragraph each'),
        h('ul.about-list',
          h('li', h('b', 'Grid: '), 'the site becomes a uniform raster (1 m cells by default). Buildings are solid blocks at least 5 m high, kerbs and walls are raised lines, bridge decks are cut out. Surface materials and Danish JB soil classes set roughness, losses and infiltration.'),
          h('li', h('b', 'Quick check (instant model): '), 'Priority-Flood finds the depressions where water ponds. Runoff is routed with multiple flow directions and fills and spills from one depression to the next. There is no time in it: ponds fill with the volume that reaches them.'),
          h('li', h('b', 'Full simulation (dynamic model): '), 'a 2D local-inertial shallow-water solver (Bates et al. 2010, de Almeida et al. 2012). It runs rain on the grid with Manning friction, modified Horton infiltration, initial losses and a lumped sewer loss, and checks the mass balance.'),
          h('li', h('b', 'Rain: '), 'Chicago design storms (CDS) from an indicative Danish IDF fit, times a climate factor. These are not the official Skrift 30/32 values.')),
        h('h3', 'Known limitations'),
        h('ul.about-list.compact',
          h('li', 'No pipe network: the sewer is a lumped loss (the first 34/29 mm, or a fixed rate), not a hydraulic model.'),
          h('li', 'Buildings are solid blocks. Floors and height do not change the flow; the footprint does. There are no culverts or underpasses.'),
          h('li', 'The instant model has no time or velocity and shares one water level across nested depressions.'),
          h('li', 'Results depend strongly on terrain resolution and quality, cell size and how complete the OpenStreetMap data is.'),
          h('li', 'No groundwater, and infiltration does not recover between events. The solver is CPU-only (single-threaded in the browser).'),
          h('li', 'Validation covers analytic and simple benchmark cases only: lake at rest, mass balance, closed-form infiltration, and a tilted plane within 15 %. There are no UK Environment Agency benchmark runs and no comparison with commercial tools or observed floods.')),
        h('div.about-feedback',
          h('div', { html: `${icon('info', 16)}` }),
          h('div',
            h('b', 'We are open to feedback, especially on the hydraulics.'),
            h('p', 'If you work with urban flood modelling and see something wrong or naive (time step, boundaries, losses, roughness, hazard, design rain), please tell us. The full write-up lists the questions we would most like answered.'),
            h('div.row-btns',
              h('a.btn.primary.small', { href: ISSUES_URL, target: '_blank', rel: 'noopener' }, 'Give feedback (GitHub issue)'),
              h('a.btn.ghost.small', { href: METHODS_URL, target: '_blank', rel: 'noopener' }, 'Read the methods and limitations')))),
        h('p.muted.small', 'Source code and documentation: ', link(REPO_URL, 'github.com/Sonderwoods/RevitSampleApp'), '. Map data © OpenStreetMap contributors; terrain © Klimadatastyrelsen and other providers as credited in the app.'))));
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  overlay.querySelector('.dhm-head .btn').focus();
}

/** Short notice for the start page. */
export function aboutNotice(onOpen) {
  return h('div.about-notice', { role: 'note' },
    h('span.about-notice-ic', { html: icon('alert', 16) }),
    h('div',
      h('b', 'Example app. The methods are not verified. '),
      h('span', 'It shows a Rust engine running in the browser, in a Tauri desktop app and in Rhino/Revit plug-ins, with live Danish elevation (DHM) and OpenStreetMap data. No hydraulic engineer has reviewed the hydraulics, so do not use the results for design or permits. Feedback on the hydraulics is very welcome. '),
      h('button.linklike', { onclick: onOpen }, 'Architecture, methods and limitations →')));
}
