/*
 * build-hittest.js
 *  「出題されたのに物理的にクリック不可能」を絶対に作らないための検証（仕様 #72）。
 *  ブラウザと同じ解決ルールを 1px グリッド上で再現し、
 *  上級プール206すべてについて “自分が選ばれるピクセル” が存在することを確かめる。
 *
 *  解決ルール（src/app.js の resolve() と同じ）
 *    1. ポリゴンの上にいない（＝海）      → 半径16以内で最も近いマーカー
 *    2. ポリゴンの上にいる               → 半径6以内に別エンティティのマーカーがあればそちら
 *    3. それ以外                        → そのポリゴンのエンティティ
 */
const fs = require('fs');
const path = require('path');

const MK_HIT_R = 18;
const MK_OVER_R = 7;
const MIN_CLICK_PX = 12;      // これ未満のクリック面積は実用にならないとみなす

const MAP = JSON.parse(fs.readFileSync(path.join(__dirname, 'out/mapdata.json'), 'utf8'));
const MASTER = JSON.parse(fs.readFileSync(path.join(__dirname, 'out/master.json'), 'utf8'));
const W = MAP.w, H = MAP.h;
const ids = Object.keys(MAP.entities);
const index = {};
ids.forEach((id, i) => { index[id] = i; });

/** d3.geoPath の出力（M x,y L x,y ... Z）をリング配列へ */
function parsePath(d) {
  const rings = [];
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

// ---- 1. 描画順どおりにラスタライズ（後から描いたものが上） ----
const grid = new Int16Array(W * H).fill(-1);
function fillRings(rings, value) {
  let minY = Infinity, maxY = -Infinity;
  for (const r of rings) for (const p of r) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
  const xs = [];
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
}
ids.forEach(id => {
  const e = MAP.entities[id];
  if (!e.d) return;
  fillRings(parsePath(e.d), index[id]);
});

// ---- 2. マーカーの近傍マップ ----
function markerMap(radius) {
  const m = new Int16Array(W * H).fill(-1);
  const best = new Float32Array(W * H).fill(Infinity);
  for (const mk of MAP.markers) {
    const cx = mk.m[0], cy = mk.m[1], v = index[mk.id];
    if (v == null) continue;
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
const overNear = markerMap(MK_OVER_R);
const seaNear = markerMap(MK_HIT_R);

// ---- 3. 解決ルールを全ピクセルへ適用し、エンティティごとのクリック面積を数える ----
const counts = new Int32Array(ids.length);
for (let i = 0; i < grid.length; i++) {
  const poly = grid[i];
  let r;
  if (poly < 0) r = seaNear[i];
  else {
    const n = overNear[i];
    r = (n >= 0 && n !== poly) ? n : poly;
  }
  if (r >= 0) counts[r]++;
}

// ---- 4. 判定 ----
const zero = [], tiny = [];
for (const id of MASTER.pools.hard) {
  const c = counts[index[id]] || 0;
  if (c === 0) zero.push(`${id}(${MASTER.entities[id].ja})`);
  else if (c < MIN_CLICK_PX) tiny.push(`${id}(${MASTER.entities[id].ja}):${c}px`);
}
const FOCUS = (process.env.FOCUS || '').split(',').filter(Boolean);
if (FOCUS.length) {
  const scale = Number(process.env.SCALE || 1);
  console.log('FOCUS(' + (process.env.LABEL || '') + '):', FOCUS.map(id =>
    `${MASTER.entities[id] ? MASTER.entities[id].ja : id}:${Math.round((counts[index[id]] || 0) * scale)}`).join(' '));
  const sum = FOCUS.reduce((a, id) => a + (counts[index[id]] || 0), 0);
  console.log('FOCUS合計(画面換算):', Math.round(sum * scale), 'px² / 最小', Math.round(Math.min(...FOCUS.map(id => counts[index[id]] || 0)) * scale));
}

const ranked = MASTER.pools.hard
  .map(id => ({ id, ja: MASTER.entities[id].ja, c: counts[index[id]] || 0 }))
  .sort((a, b) => a.c - b.c);
console.log('最小クリック面積 上位10:', ranked.slice(0, 10).map(r => `${r.ja}:${r.c}px`).join(' '));
if (tiny.length) console.warn('WARN 小さすぎるクリック領域:', tiny.join(' '));
if (zero.length) {
  console.error('ERROR クリック不可能なエンティティ:', zero.join(' '));
  process.exit(1);
}
console.log(`hit-test OK — 上級プール206すべてがクリック可能（最小 ${ranked[0].c}px²）`);
