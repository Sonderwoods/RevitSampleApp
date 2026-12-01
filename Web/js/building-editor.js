// Building editor for the 2D map: select a footprint, drag its corners, drag the "+" on an edge midpoint to add a
// kink, double-click a corner to remove it, and use the −/+ gizmo on the roof to remove or add floors.
//
// Works on the live list of buildings ({name, xs, ys, height}) that the map draws (scene.buildingsVec). Drags change
// the list in place and only redraw; when a gesture ends, onCommit() lets the app rebuild the grid and re-run the
// quick check. The engine treats a building as a solid block, so floors change the 3D view and the report, not
// the flow; the footprint is what moves the water.

export const FLOOR_M = 3;
const HANDLE = 6;      // corner handle half-size, px
const HIT = 10;        // hit radius, px
const MIN_SEG_PX = 26; // hide the midpoint "+" on edges shorter than this on screen

export const floorsOf = (b) => Math.max(1, Math.round((b.height || FLOOR_M) / FLOOR_M));

export function polygonCentroid(xs, ys) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    const f = xs[j] * ys[i] - xs[i] * ys[j]; a += f; cx += (xs[j] + xs[i]) * f; cy += (ys[j] + ys[i]) * f;
  }
  if (Math.abs(a) < 1e-9) return [xs.reduce((s, v) => s + v, 0) / xs.length, ys.reduce((s, v) => s + v, 0) / ys.length];
  return [cx / (3 * a), cy / (3 * a)];
}

export function pointInPolygon(x, y, xs, ys) {
  let inside = false;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    if ((ys[i] > y) !== (ys[j] > y) && x < ((xs[j] - xs[i]) * (y - ys[i])) / (ys[j] - ys[i]) + xs[i]) inside = !inside;
  }
  return inside;
}

const copyList = (list) => list.map((b) => ({ ...b, xs: [...b.xs], ys: [...b.ys] }));

export class BuildingEditor {
  /**
   * @param map      MapView (toScreen / toWorld / request)
   * @param opts.getBuildings () => live array of buildings, or null
   * @param opts.onCommit     (what: string) => void, after a finished edit
   * @param opts.onSelect     (index|null) => void
   */
  constructor(map, { getBuildings, onCommit, onSelect } = {}) {
    this.map = map; this.getBuildings = getBuildings; this.onCommit = onCommit || (() => {}); this.onSelect = onSelect || (() => {});
    this.sel = -1; this.hover = null; this.drag = null; this.history = [];
  }

  get list() { return (this.getBuildings && this.getBuildings()) || []; }
  get selected() { return this.list[this.sel] || null; }

  select(i) { if (i !== this.sel) { this.sel = i; this.onSelect(i >= 0 ? i : null); } this.map.request(); }
  reset() { this.sel = -1; this.hover = null; this.drag = null; this.history = []; }

  /** Push the current state so the next change can be undone (Ctrl+Z). */
  _remember() { this.history.push({ list: copyList(this.list), sel: this.sel }); if (this.history.length > 50) this.history.shift(); }
  undo() {
    const h = this.history.pop(); if (!h) return false;
    const live = this.list; live.splice(0, live.length, ...h.list);
    this.sel = h.sel < live.length ? h.sel : -1; this.onCommit('undo'); this.map.request(); return true;
  }

  // ---------- geometry in screen space
  _screen(b) { const cam = this.map.cam; return b.xs.map((x, i) => this.map.toScreen(x, b.ys[i], cam)); }
  _gizmo(b) {
    const [cx, cy] = polygonCentroid(b.xs, b.ys); const [sx, sy] = this.map.toScreen(cx, cy);
    const label = `${floorsOf(b)} fl · ${Math.round(b.height)} m`;
    const w = 54 + label.length * 6.1, hgt = 26;
    return { sx, sy, x0: sx - w / 2, y0: sy - hgt / 2, w, h: hgt, label, minus: [sx - w / 2 + 13, sy], plus: [sx + w / 2 - 13, sy], del: [sx + w / 2 + 16, sy] };
  }

  /** What is under the pointer: a handle of the selected building, or a building body. */
  hit(sx, sy) {
    const b = this.selected;
    if (b) {
      const g = this._gizmo(b); const near = (p, r = 11) => Math.hypot(sx - p[0], sy - p[1]) <= r;
      if (near(g.minus)) return { type: 'floorDown' };
      if (near(g.plus)) return { type: 'floorUp' };
      if (near(g.del, 10)) return { type: 'delete' };
      const pts = this._screen(b);
      for (let i = 0; i < pts.length; i++) if (Math.hypot(sx - pts[i][0], sy - pts[i][1]) <= HIT) return { type: 'vertex', i };
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        if (Math.hypot(c[0] - a[0], c[1] - a[1]) < MIN_SEG_PX) continue;
        if (Math.hypot(sx - (a[0] + c[0]) / 2, sy - (a[1] + c[1]) / 2) <= HIT) return { type: 'mid', i };
      }
      if (sx >= g.x0 && sx <= g.x0 + g.w && sy >= g.y0 && sy <= g.y0 + g.h) return { type: 'gizmo' };
    }
    const [wx, wy] = this.map.toWorld(sx, sy); const list = this.list;
    for (let i = list.length - 1; i >= 0; i--) if (pointInPolygon(wx, wy, list[i].xs, list[i].ys)) return { type: 'body', b: i };
    return null;
  }

  cursor(sx, sy) {
    const t = this.hit(sx, sy); this.hover = t; this.map.request();
    if (!t) return null;
    return { vertex: 'move', mid: 'copy', floorDown: 'pointer', floorUp: 'pointer', delete: 'pointer', gizmo: 'default', body: 'pointer' }[t.type];
  }

  /** Pointer down: returns true when the editor takes the gesture (the map does not pan). */
  down(sx, sy) {
    const t = this.hit(sx, sy); if (!t) return false;
    const b = this.selected;
    if (t.type === 'body') { if (t.b !== this.sel) this.select(t.b); this.drag = { type: 'select' }; return true; }
    if (t.type === 'gizmo') { this.drag = { type: 'none' }; return true; }
    if (t.type === 'floorUp' || t.type === 'floorDown') {
      const f = floorsOf(b) + (t.type === 'floorUp' ? 1 : -1);
      if (f < 1) return true;
      this._remember(); b.height = f * FLOOR_M; this.drag = { type: 'none' };
      this.onCommit(t.type); this.map.request(); return true;
    }
    if (t.type === 'delete') {
      this._remember(); this.list.splice(this.sel, 1); this.select(-1); this.drag = { type: 'none' };
      this.onCommit('delete'); return true;
    }
    this._remember();
    let i = t.i;
    if (t.type === 'mid') { // insert a kink at the edge midpoint, then drag it
      const j = (i + 1) % b.xs.length;
      b.xs.splice(i + 1, 0, (b.xs[i] + b.xs[j]) / 2); b.ys.splice(i + 1, 0, (b.ys[i] + b.ys[j]) / 2); i += 1;
    }
    this.drag = { type: 'vertex', i, moved: t.type === 'mid' };
    this.map.request(); return true;
  }

  move(sx, sy) {
    const d = this.drag; if (!d || d.type !== 'vertex') return;
    const b = this.selected; if (!b) return;
    const [wx, wy] = this.map.toWorld(sx, sy);
    b.xs[d.i] = Math.round(wx * 10) / 10; b.ys[d.i] = Math.round(wy * 10) / 10; d.moved = true;
    this.map.request();
  }

  up() {
    const d = this.drag; this.drag = null;
    if (d && d.type === 'vertex') { if (d.moved) this.onCommit('vertex'); else this.history.pop(); }
    this.map.request();
  }

  /** Double-click on a corner removes it (a footprint keeps at least 3 corners). Returns true when handled. */
  dblclick(sx, sy) {
    const t = this.hit(sx, sy); if (!t) return false;
    if (t.type !== 'vertex') return t.type !== 'body' || t.b === this.sel;
    const b = this.selected; if (b.xs.length <= 3) return true;
    this._remember(); b.xs.splice(t.i, 1); b.ys.splice(t.i, 1); this.onCommit('removeVertex'); this.map.request(); return true;
  }

  /** A click on empty map deselects. */
  clickEmpty() { if (this.sel >= 0) this.select(-1); }

  // ---------- drawing (screen space, after the scene)
  draw(ctx) {
    const list = this.list; if (!list.length) return;
    ctx.save();
    const hv = this.hover && this.hover.type === 'body' && this.hover.b !== this.sel ? list[this.hover.b] : null;
    if (hv) { this._outline(ctx, this._screen(hv)); ctx.strokeStyle = 'rgba(120,190,255,0.85)'; ctx.lineWidth = 1.5; ctx.stroke(); }
    const b = this.selected;
    if (b) {
      const pts = this._screen(b);
      this._outline(ctx, pts); ctx.fillStyle = 'rgba(10,111,209,0.18)'; ctx.fill();
      ctx.strokeStyle = '#4fb0ff'; ctx.lineWidth = 2; ctx.setLineDash([]); ctx.stroke();
      // edge midpoints: "+" to add a kink
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], c = pts[(i + 1) % pts.length];
        if (Math.hypot(c[0] - a[0], c[1] - a[1]) < MIN_SEG_PX) continue;
        const mx = (a[0] + c[0]) / 2, my = (a[1] + c[1]) / 2; const on = this.hover && this.hover.type === 'mid' && this.hover.i === i;
        ctx.beginPath(); ctx.arc(mx, my, on ? 7 : 5.5, 0, Math.PI * 2); ctx.fillStyle = on ? '#4fb0ff' : 'rgba(11,19,32,0.85)'; ctx.fill();
        ctx.strokeStyle = '#cfe6ff'; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(mx - 3, my); ctx.lineTo(mx + 3, my); ctx.moveTo(mx, my - 3); ctx.lineTo(mx, my + 3); ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      // corners
      for (let i = 0; i < pts.length; i++) {
        const on = (this.hover && this.hover.type === 'vertex' && this.hover.i === i) || (this.drag && this.drag.i === i);
        const s = on ? HANDLE + 1.5 : HANDLE;
        ctx.fillStyle = on ? '#4fb0ff' : '#fff'; ctx.strokeStyle = '#0b1320'; ctx.lineWidth = 1.5;
        ctx.fillRect(pts[i][0] - s, pts[i][1] - s, 2 * s, 2 * s); ctx.strokeRect(pts[i][0] - s, pts[i][1] - s, 2 * s, 2 * s);
      }
      this._drawGizmo(ctx, this._gizmo(b));
    }
    ctx.restore();
  }

  _outline(ctx, pts) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); }

  _drawGizmo(ctx, g) {
    const hv = this.hover && this.hover.type;
    ctx.shadowColor = 'rgba(0,0,0,0.4)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
    ctx.fillStyle = 'rgba(11,19,32,0.92)'; rr(ctx, g.x0, g.y0, g.w, g.h, 13); ctx.fill();
    ctx.beginPath(); ctx.arc(g.del[0], g.del[1], 10, 0, Math.PI * 2); ctx.fill();
    ctx.shadowColor = 'transparent';
    for (const [p, up] of [[g.minus, false], [g.plus, true]]) {
      const on = hv === (up ? 'floorUp' : 'floorDown');
      ctx.beginPath(); ctx.arc(p[0], p[1], 9, 0, Math.PI * 2); ctx.fillStyle = on ? '#4fb0ff' : 'rgba(255,255,255,0.14)'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(p[0] - 4, p[1]); ctx.lineTo(p[0] + 4, p[1]); if (up) { ctx.moveTo(p[0], p[1] - 4); ctx.lineTo(p[0], p[1] + 4); } ctx.stroke();
    }
    ctx.font = '600 11px Inter, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#eef5ff';
    ctx.fillText(g.label, g.sx, g.sy + 0.5);
    // delete (×)
    const d = g.del; ctx.strokeStyle = hv === 'delete' ? '#ff8a80' : 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(d[0] - 3.5, d[1] - 3.5); ctx.lineTo(d[0] + 3.5, d[1] + 3.5); ctx.moveTo(d[0] + 3.5, d[1] - 3.5); ctx.lineTo(d[0] - 3.5, d[1] + 3.5); ctx.stroke();
  }
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
