/*
 * bundle.js — 地図データ・マスタ・CSS・JS を 1 枚の HTML へ埋め込む。
 * Artifact は publish 時に <!doctype>/<head>/<body> を付けるため、
 * 出力にはそれらのタグを含めない（ローカルのブラウザでもそのまま開ける）。
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const mapdata = fs.readFileSync(path.join(__dirname, 'out/mapdata.json'), 'utf8');
const master = fs.readFileSync(path.join(__dirname, 'out/master.json'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');

const safeJson = s => s.replace(/</g, '\\u003c');

const html = `<meta charset="utf-8">
<title>World Tap</title>
<meta name="description" content="世界地図をクリックして国・地域の場所を当てる、最大20人の対戦クイズ。">
<meta property="og:title" content="World Tap — 世界地図クリック対戦クイズ">
<meta property="og:description" content="世界地図をクリックして国・地域の場所を当てる、最大20人の対戦クイズ。URLを開くだけで参加できます。">
<meta property="og:type" content="website">
<meta property="og:image" content="/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;600;700&family=Noto+Sans+JP:wght@400;700;900&display=swap">
<style>
${css}
</style>
<script id="mapdata" type="application/json">${safeJson(mapdata)}</script>
<script id="master" type="application/json">${safeJson(master)}</script>
<script>
${js}
</script>
`;

// GitHub Pages などの静的ホスティング向け: 単体で成立する完全な HTML を出す
const standalone = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>World Tap — 世界地図クリック対戦クイズ</title>
<meta name="description" content="世界地図をクリックして国・地域の場所を当てる、最大20人の対戦クイズ。">
<meta property="og:title" content="World Tap — 世界地図クリック対戦クイズ">
<meta property="og:description" content="世界地図をクリックして国・地域の場所を当てる、最大20人の対戦クイズ。URLを開くだけで参加できます。">
<meta property="og:type" content="website">
<meta property="og:image" content="/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🌏</text></svg>">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Chakra+Petch:wght@500;600;700&family=Noto+Sans+JP:wght@400;700;900&display=swap">
<style>
${css}
</style>
</head>
<body>
<script id="mapdata" type="application/json">${safeJson(mapdata)}</script>
<script id="master" type="application/json">${safeJson(master)}</script>
<script>
${js}
</script>
</body>
</html>
`;

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist/server'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist/client'), { recursive: true });
const out = path.join(root, 'dist/world-tap.html');
fs.writeFileSync(out, html);
console.log('wrote', out, (fs.statSync(out).size / 1024).toFixed(0) + ' KB');

const site = path.join(root, 'index.html');
fs.writeFileSync(site, standalone);
const workerSite = path.join(root, 'dist/index.html');
fs.writeFileSync(workerSite, standalone);
const workerClientSite = path.join(root, 'dist/client/index.html');
fs.writeFileSync(workerClientSite, standalone);
if (fs.existsSync(path.join(root, 'og.png'))) {
  fs.copyFileSync(path.join(root, 'og.png'), path.join(root, 'dist/og.png'));
  fs.copyFileSync(path.join(root, 'og.png'), path.join(root, 'dist/client/og.png'));
}
if (fs.existsSync(path.join(root, 'server/wrangler.json'))) {
  fs.copyFileSync(path.join(root, 'server/wrangler.json'), path.join(root, 'dist/server/wrangler.json'));
}
if (fs.existsSync(path.join(root, 'server/worker.js'))) {
  fs.copyFileSync(path.join(root, 'server/worker.js'), path.join(root, 'dist/server/index.js'));
}
console.log('wrote', site, (fs.statSync(site).size / 1024).toFixed(0) + ' KB');
console.log('wrote', workerSite, (fs.statSync(workerSite).size / 1024).toFixed(0) + ' KB');
console.log('wrote', workerClientSite, (fs.statSync(workerClientSite).size / 1024).toFixed(0) + ' KB');
