/*
 * build-master.js
 *  国・地域 master（日本語表示名 + 難易度プール）を生成し、地図データとの整合を検証する。
 *  日本語名は Intl.DisplayNames('ja') を土台に、ゲームとして自然な表記へ override する。
 */
const fs = require('fs');
const path = require('path');
const POOLS = require('./entities.js');

const map = JSON.parse(fs.readFileSync(path.join(__dirname, 'out/mapdata.json'), 'utf8'));
const dn = new Intl.DisplayNames(['ja'], { type: 'region' });

// ゲーム表示用の日本語名 override（正式名称より、日本人が地図問題として理解しやすい呼称を優先）
const JA_OVERRIDE = {
  USA: 'アメリカ',
  GBR: 'イギリス',
  KOR: '韓国',
  PRK: '北朝鮮',
  CHN: '中国',
  HKG: '香港',
  MAC: 'マカオ',
  TWN: '台湾',
  PSE: 'パレスチナ',
  COD: 'コンゴ民主共和国',
  COG: 'コンゴ共和国',
  CAF: '中央アフリカ',
  MMR: 'ミャンマー',
  KNA: 'セントクリストファー・ネービス',
  VCT: 'セントビンセント・グレナディーン',
  ASM: 'アメリカ領サモア',
  VGB: 'イギリス領ヴァージン諸島',
  VIR: 'アメリカ領ヴァージン諸島',
  VAT: 'バチカン',
  PYF: 'フランス領ポリネシア',
  ATF: 'フランス領南方地域',
  SGS: 'サウスジョージア諸島',
  IOT: 'イギリス領インド洋地域',
  SAH: '西サハラ',
  ATA: '南極',
  FLK: 'フォークランド諸島',
  SXM: 'シント・マールテン',
  MAF: 'サン・マルタン',
  BLM: 'サン・バルテルミー',
  SPM: 'サンピエール島・ミクロン島',
  HMD: 'ハード島・マクドナルド諸島',
  CUW: 'キュラソー',
  ALA: 'オーランド諸島',
};

const entities = {};
const dupCheck = new Map();
for (const id of Object.keys(map.entities)) {
  const e = map.entities[id];
  let ja = JA_OVERRIDE[id];
  if (!ja && e.iso2) {
    try {
      const n = dn.of(e.iso2);
      if (n && n !== e.iso2) ja = n;
    } catch (_) { /* noop */ }
  }
  if (!ja) ja = e.en;
  entities[id] = { id, ja, en: e.en, iso2: e.iso2 || null };
  if (!dupCheck.has(ja)) dupCheck.set(ja, []);
  dupCheck.get(ja).push(id);
}

// ---------- 検証 ----------
const errors = [];
const warns = [];
const pools = {
  easy: POOLS.EASY_POOL,
  medium: POOLS.MEDIUM_POOL,
  hard: POOLS.HARD_POOL,
  special: POOLS.SPECIAL_POOL,
};
const expected = { easy: 19, medium: 46, hard: 206, special: 27 };
for (const k of Object.keys(pools)) {
  if (pools[k].length !== expected[k]) errors.push(`pool ${k}: ${pools[k].length} != ${expected[k]}`);
  if (new Set(pools[k]).size !== pools[k].length) errors.push(`pool ${k}: 重複あり`);
}
if (!pools.easy.every(id => pools.medium.includes(id))) errors.push('初級 ⊄ 中級');
if (!pools.medium.every(id => pools.hard.includes(id))) errors.push('中級 ⊄ 上級');
if (!pools.special.every(id => pools.hard.includes(id))) errors.push('特別問題セット ⊄ 上級');

const markerIds = new Set(map.markers.map(m => m.id));
for (const id of pools.hard) {
  const me = map.entities[id];
  if (!me) { errors.push(`${id}: 地図データなし`); continue; }
  if (!me.d) errors.push(`${id}: ジオメトリなし`);
  if (!entities[id] || !entities[id].ja) errors.push(`${id}: 日本語名なし`);
  // クリック不能判定: 十分な面積があるか、マーカー（最低クリック領域）が用意されているか
  if (me.maxRing < 42 && !markerIds.has(id)) errors.push(`${id}: クリック領域が不足`);
}
for (const [ja, ids] of dupCheck) {
  if (ids.length > 1) {
    const quiz = ids.filter(i => pools.hard.includes(i));
    if (quiz.length > 1) errors.push(`日本語名重複(出題対象): ${ja} -> ${ids.join(',')}`);
    else warns.push(`日本語名重複: ${ja} -> ${ids.join(',')}`);
  }
}

const master = {
  entities,
  pools,
  meta: {
    source: 'Natural Earth 50m Admin 0 Map Units + Tiny Countries',
    generatedAt: new Date().toISOString().slice(0, 10),
    note: '中級 = G20の19か国 ∪ OECD加盟38か国 = 46。上級 = IOC NOC 206（国連加盟193 + 非国連13）。特別問題セット = 指定された27か国・地域。',
  },
};
fs.writeFileSync(path.join(__dirname, 'out/master.json'), JSON.stringify(master));
console.log('entities', Object.keys(entities).length, '| easy', pools.easy.length, 'medium', pools.medium.length, 'hard', pools.hard.length, 'special', pools.special.length);
warns.forEach(w => console.log('WARN', w));
if (errors.length) { errors.forEach(e => console.error('ERROR', e)); process.exit(1); }
console.log('validation OK');
