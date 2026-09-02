/*
 * build-map.js
 *  Natural Earth 50m Admin-0 Map Units → 日本中心 Equal Earth 投影の SVG パス集合へ変換し、
 *  ゲームが読み込む mapdata.json を生成する。
 *  - 中央経線 東経150度（日本・太平洋が中央、左=欧州/アフリカ、右=南北アメリカ）
 *  - 出題対象（IOC 206）を含む全エンティティに一意 ID を付与
 *  - 画面上で数ピクセル以下になる極小エンティティには、最低クリック領域（マーカー）を生成
 */
const fs = require('fs');
const path = require('path');
const d3 = require('d3-geo');
const POOLS = require('./entities.js');
const { rasterize } = require('./raster.js');

const W = 2000;                   // 基準ビューボックス幅
const CENTRAL_MERIDIAN = 150;     // 東経150度
const SIMPLIFY_TOL = 0.055;       // 度単位の Douglas-Peucker 許容誤差
const MIN_RING_AREA_DEG = 0.0006; // これ未満の島は（唯一のリングでない限り）除去
const MARKER_RING_PX = 170;        // 最大単一ポリゴンがこれ未満のエンティティにはマーカーを付与
const MARKER_MIN_DIST = 15;       // マーカー同士の最小間隔(px)

// NE の ADM0_A3 → ゲーム内エンティティID の統合マップ
const MERGE = {
  PSX: 'PSE',   // ガザ + ヨルダン川西岸 → パレスチナ
  ALD: 'FIN',   // オーランド諸島 → フィンランド
  IOA: 'AUS',   // クリスマス島/ココス諸島 → オーストラリア
  ATC: 'AUS',   // アシュモア・カルティエ諸島 → オーストラリア
  SOL: 'SOM',   // ソマリランド → ソマリア（地図クイズ上は一体として扱う）
  CYN: 'CYP',   // 北キプロス → キプロス（島全体をキプロスとして判定）
  KAS: 'IND',   // シアチェン氷河 → インド
  SDS: 'SSD',   // NE の ADM0_A3(SDS) → ISO3 の SSD（南スーダン）
};

function readJson(p) { return JSON.parse(fs.readFileSync(path.join(__dirname, p), 'utf8')); }

// ---------- 1. 読み込みとエンティティ単位のグルーピング ----------
const units = readJson('data/ne_50m_admin_0_map_units.geojson');
const tiny = readJson('data/ne_50m_admin_0_tiny_countries.geojson');

const entities = new Map();
function entityIdOf(props) {
  const a3 = props.ADM0_A3;
  return MERGE[a3] || a3;
}
for (const f of units.features) {
  const id = entityIdOf(f.properties);
  if (!entities.has(id)) entities.set(id, { id, iso2: null, en: null, rings: [], label: null, pop: -1 });
  const e = entities.get(id);
  const p = f.properties;
  const isPrimary = p.SU_A3 === id || p.ADM0_A3 === id || MERGE[p.ADM0_A3] === id;
  if (isPrimary && (p.POP_EST || 0) >= e.pop) {
    e.en = p.NAME_LONG || p.NAME;
    e.pop = p.POP_EST || 0;
    if (p.ISO_A2_EH && p.ISO_A2_EH !== '-99') e.iso2 = p.ISO_A2_EH;
    if (p.LABEL_X != null && p.LABEL_Y != null) e.label = [p.LABEL_X, p.LABEL_Y];
  }
  const g = f.geometry;
  if (!g) continue;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  for (const poly of polys) e.rings.push(poly);
}
for (const e of entities.values()) {
  if (!e.en) e.en = e.id;
  if (!e.iso2) {
    const f = units.features.find(x => entityIdOf(x.properties) === e.id && x.properties.ISO_A2_EH !== '-99');
    if (f) e.iso2 = f.properties.ISO_A2_EH;
  }
}

// tiny countries のポイント（極小国の位置基準）
const tinyPoint = new Map();
for (const f of tiny.features) {
  const id = MERGE[f.properties.ADM0_A3] || f.properties.ADM0_A3;
  if (f.geometry && f.geometry.type === 'Point' && !tinyPoint.has(id)) tinyPoint.set(id, f.geometry.coordinates);
}

// ---------- 2. 簡略化 ----------
function ringAreaDeg(ring) {
  let a = 0;
  for (let i = 0, n = ring.length, j = n - 1; i < n; j = i++) {
    a += (ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]);
  }
  return Math.abs(a / 2);
}
function dp(points, tol) {
  if (points.length < 5) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const seg = stack.pop();
    const s = seg[0], e = seg[1];
    let maxD = -1, idx = -1;
    const x1 = points[s][0], y1 = points[s][1], x2 = points[e][0], y2 = points[e][1];
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    for (let i = s + 1; i < e; i++) {
      const px = points[i][0], py = points[i][1];
      let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x1 + t * dx - px, ey = y1 + t * dy - py;
      const d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol2 && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out.length >= 4 ? out : points;
}
// 連続する重複点を除き、閉じたリングとして整える（退化リングは球面クリップを壊す）
function cleanRing(ring) {
  const out = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > 1e-9 || Math.abs(q[1] - p[1]) > 1e-9) out.push(p);
  }
  if (out.length > 1) {
    const a = out[0], b = out[out.length - 1];
    if (Math.abs(a[0] - b[0]) > 1e-9 || Math.abs(a[1] - b[1]) > 1e-9) out.push([a[0], a[1]]);
  }
  return out;
}
function simplifyEntity(e) {
  e.rings = e.rings
    .map(poly => poly.map(cleanRing).filter(r => r.length >= 4))
    .filter(poly => poly.length && ringAreaDeg(poly[0]) > 0);
  const kept = [];
  const areas = e.rings.map(poly => ringAreaDeg(poly[0]));
  const maxArea = areas.length ? Math.max.apply(null, areas) : 0;
  e.rings.forEach((poly, i) => {
    if (areas[i] < MIN_RING_AREA_DEG && areas[i] < maxArea) return;
    const outer = dp(poly[0], SIMPLIFY_TOL);
    if (outer.length < 4) return;
    const rings = [outer];
    for (let k = 1; k < poly.length; k++) {
      if (ringAreaDeg(poly[k]) < MIN_RING_AREA_DEG * 8) continue;
      const h = dp(poly[k], SIMPLIFY_TOL);
      if (h.length >= 4) rings.push(h);
    }
    kept.push(rings);
  });
  if (!kept.length && e.rings.length) {
    const i = areas.indexOf(maxArea);
    kept.push([dp(e.rings[i][0], SIMPLIFY_TOL / 4)]);
  }
  e.geo = { type: 'MultiPolygon', coordinates: kept };
}
for (const e of entities.values()) simplifyEntity(e);

// ---------- 3. 投影 ----------
// 図法の選択。
//  equirect  : 正距円筒（長方形）。端でも潰れず、経度方向の縮尺が全緯度で一定。
//              高緯度の小国（ヨーロッパ）が横に潰れないので、クリック目標として最も素直。
//  equalEarth: 正積。面積は正しいが高緯度ほど横に潰れる。
const PROJ = process.env.PROJ || 'equirect';
const LAT_LIMIT = 85;   // 極付近は陸地が無いので切り落とし、横幅いっぱいに使う
let projection = (PROJ === 'equalEarth')
  ? d3.geoEqualEarth().rotate([-CENTRAL_MERIDIAN, 0])
  : d3.geoEquirectangular().rotate([-CENTRAL_MERIDIAN, 0]);
projection.fitWidth(W, { type: 'Sphere' });
let pg = d3.geoPath(projection);
let sphereB = pg.bounds({ type: 'Sphere' });
let H;
if (PROJ === 'equalEarth') {
  H = Math.ceil(sphereB[1][1] - sphereB[0][1]);
  const tr = projection.translate();
  projection.translate([tr[0] - sphereB[0][0], tr[1] - sphereB[0][1]]);
} else {
  const yTop = projection([0, LAT_LIMIT])[1];
  const yBot = projection([0, -LAT_LIMIT])[1];
  H = Math.ceil(yBot - yTop);
  const tr = projection.translate();
  projection.translate([tr[0] - sphereB[0][0], tr[1] - yTop]);
  projection.clipExtent([[0, 0], [W, H]]);
}
pg = d3.geoPath(projection);
const hasDigits = typeof pg.digits === 'function';
if (hasDigits) pg.digits(1);
const round1 = s => hasDigits ? s : String(s).replace(/-?\d+\.\d+/g, m => String(Math.round(m * 10) / 10));

// 簡略化でリングが退化すると d3 の球面クリップが「球全体」と解釈して地図を覆ってしまう。
// ポリゴン単位で投影面積を測り、あり得ない巨大ポリゴンを取り除く（最大の実エンティティでも約 6万px²）。
const MAX_SANE_POLY_PX = 150000;
let droppedPolys = 0;
for (const e of entities.values()) {
  const kept = e.geo.coordinates.filter(poly => {
    const a = pg.area({ type: 'Feature', geometry: { type: 'Polygon', coordinates: poly }, properties: {} });
    if (a > MAX_SANE_POLY_PX) { droppedPolys++; return false; }
    return true;
  });
  if (kept.length !== e.geo.coordinates.length) {
    console.warn('dropped degenerate polygon(s) from', e.id);
    e.geo = { type: 'MultiPolygon', coordinates: kept };
  }
}

const out = { w: W, h: H, meridian: CENTRAL_MERIDIAN, entities: {} };
for (const e of entities.values()) {
  const feature = { type: 'Feature', geometry: e.geo, properties: {} };
  const d = round1(pg(feature) || '');
  if (!d) console.warn('WARN no path for', e.id);
  const area = pg.area(feature);
  const c = pg.centroid(feature);
  const b = pg.bounds(feature);
  const r1 = v => Math.round(v * 10) / 10;
  // 最大の単一ポリゴン面積（島嶼国は総面積が大きくても個々の島が極小になるため）
  let maxRing = 0;
  for (const poly of e.geo.coordinates) {
    const a = pg.area({ type: 'Feature', geometry: { type: 'Polygon', coordinates: poly }, properties: {} });
    if (a > maxRing) maxRing = a;
  }
  out.entities[e.id] = {
    id: e.id, iso2: e.iso2 || null, en: e.en, d,
    maxRing: Math.round(maxRing * 100) / 100,
    area: Math.round(area * 100) / 100,
    c: [r1(c[0]), r1(c[1])],
    bb: [r1(b[0][0]), r1(b[0][1]), r1(b[1][0]), r1(b[1][1])],
  };
}

// ---------- 4. 極小エンティティ向け最低クリック領域 ----------
// 世界全景ではドット未満になるエンティティに、最低限のクリック領域（マーカー）を用意する。
// 配置は「他の（特に小さい）エンティティのクリック領域を奪わない」ことを最優先に探索する。
const MK_OVER_R = 7;          // 他エンティティのポリゴン上でマーカーが勝つ半径（src/app.js と一致させる）
const drawOrder = Object.keys(out.entities);
const idxOf = {};
drawOrder.forEach((id, i) => { idxOf[id] = i; });
const grid = rasterize(drawOrder, id => out.entities[id].d, W, H);
const pxArea = new Int32Array(drawOrder.length);
for (let i = 0; i < grid.length; i++) if (grid[i] >= 0) pxArea[grid[i]]++;

const needMarker = [];
for (const id of Object.keys(out.entities)) {
  const e = out.entities[id];
  if (POOLS.HARD_POOL.indexOf(id) < 0) continue;   // 出題対象のみクリック領域を保証
  const bw = e.bb[2] - e.bb[0], bh = e.bb[3] - e.bb[1];
  if (e.maxRing >= MARKER_RING_PX && Math.min(bw, bh) >= 6) continue;
  const src = tinyPoint.get(id) || entities.get(id).label;
  let p = src ? projection(src) : e.c;
  if (!p || !isFinite(p[0]) || !isFinite(p[1])) p = e.c;
  needMarker.push({ id, a: [p[0], p[1]], m: null, own: pxArea[idxOf[id]] || 0 });
}

// 半径 MK_OVER_R の円内で、どのエンティティから何ピクセル奪うかを見積もる
function stealCost(cx, cy, selfIdx) {
  const steal = new Map();
  const r = MK_OVER_R;
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) >= r) continue;
      const v = grid[y * W + x];
      if (v < 0 || v === selfIdx) continue;
      steal.set(v, (steal.get(v) || 0) + 1);
    }
  }
  let cost = 0;
  for (const [v, n] of steal) {
    const total = pxArea[v] || 1;
    // 小さいエンティティから奪うほど致命的。割合で重み付けする。
    cost += (n / total) * 1600 + n * 0.15;
  }
  return cost;
}

// 自分のポリゴンが小さい順（＝逃げ場のない順）に確定させていく
needMarker.sort((x, y) => x.own - y.own);
const MK_MIN_DIST = 15, MK_MAX_MOVE = 46;
const placed = [];
for (const mk of needMarker) {
  const selfIdx = idxOf[mk.id];
  let best = null, bestScore = Infinity;
  for (let rad = 0; rad <= MK_MAX_MOVE; rad += 2) {
    const steps = rad === 0 ? 1 : Math.max(12, Math.round(rad * 2.2));
    for (let k = 0; k < steps; k++) {
      const th = (k / steps) * Math.PI * 2;
      const cx = mk.a[0] + Math.cos(th) * rad, cy = mk.a[1] + Math.sin(th) * rad;
      if (cx < 6 || cy < 6 || cx > W - 6 || cy > H - 6) continue;
      let tooClose = false;
      for (const q of placed) {
        if (Math.hypot(q.m[0] - cx, q.m[1] - cy) < MK_MIN_DIST) { tooClose = true; break; }
      }
      if (tooClose) continue;
      const score = stealCost(cx, cy, selfIdx) + rad * 2.2;
      if (score < bestScore) { bestScore = score; best = [cx, cy]; }
    }
    if (best && bestScore < 1) break;   // 誰も傷つけない位置が見つかったら即採用
  }
  mk.m = best || [mk.a[0], mk.a[1]];
  placed.push(mk);
}

const r1 = v => Math.round(v * 10) / 10;
out.markers = needMarker.map(m => ({ id: m.id, a: [r1(m.a[0]), r1(m.a[1])], m: [r1(m.m[0]), r1(m.m[1])] }));

out.sphere = round1(pg({ type: 'Sphere' }));
out.graticule = round1(pg(d3.geoGraticule().step([30, 30])()));

fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'out/mapdata.json'), JSON.stringify(out));
console.log('viewBox', W, H, '| entities', Object.keys(out.entities).length, '| markers', out.markers.length);
console.log('bytes', fs.statSync(path.join(__dirname, 'out/mapdata.json')).size);
const missing = POOLS.HARD_POOL.filter(id => !out.entities[id] || !out.entities[id].d);
console.log('missing quiz entities:', missing.length ? missing.join(',') : 'none');
console.log('markers:', out.markers.map(m => m.id).join(' '));
