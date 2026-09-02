/*
 * raster.js — 投影済みパスを 1px グリッドへ焼き、クリック解決を机上で再現するための道具。
 * build-map.js（マーカー配置の最適化）と build-hittest.js（検証）で共有する。
 */

/** d3.geoPath の出力（M x,y L x,y … Z）をリング配列へ */
function parsePath(d) {
  const rings = [];
  if (!d) return rings;
  for (const part of d.split('M')) {
    if (!part) continue;
    const pts = part.replace(/Z\s*$/, '').split('L').map(s => {
      const c = s.split(',');
      return [parseFloat(c[0]), parseFloat(c[1])];
    }).filter(p => isFinite(p[0]) && isFinite(p[1]));
    if (pts.length >= 3) rings.push(pts);
  }
  return rings;
}

/** 描画順（配列順）でラスタライズ。後のものが上に乗る。値はインデックス、空きは -1。 */
function rasterize(order, pathOf, W, H) {
  const grid = new Int16Array(W * H).fill(-1);
  const xs = [];
  order.forEach((id, value) => {
    const rings = parsePath(pathOf(id));
    if (!rings.length) return;
    let minY = Infinity, maxY = -Infinity;
    for (const r of rings) for (const p of r) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
    const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) {
      const sy = y + 0.5;
      xs.length = 0;
      for (const r of rings) {
        for (let i = 0, n = r.length, j = n - 1; i < n; j = i++) {
          const a = r[j], b = r[i];
          if ((a[1] > sy) === (b[1] > sy)) continue;
          xs.push(a[0] + (sy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
      }
      if (xs.length < 2) continue;
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xs[k] - 0.5)), xb = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = xa; x <= xb; x++) grid[y * W + x] = value;
      }
    }
  });
  return grid;
}

/** 半径 r 以内で最も近いマーカーのインデックスを引く地図 */
function markerMap(markers, valueOf, radius, W, H) {
  const m = new Int16Array(W * H).fill(-1);
  const best = new Float32Array(W * H).fill(Infinity);
  for (const mk of markers) {
    const v = valueOf(mk);
    if (v == null || v < 0) continue;
    const cx = mk.m[0], cy = mk.m[1];
    for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(H - 1, Math.ceil(cy + radius)); y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(W - 1, Math.ceil(cx + radius)); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d >= radius) continue;
        const i = y * W + x;
        if (d < best[i]) { best[i] = d; m[i] = v; }
      }
    }
  }
  return m;
}

module.exports = { parsePath, rasterize, markerMap };
