# World Tap — 世界地図クリック対戦クイズ

日本中心の世界地図をクリックして、国・地域の場所を当てる最大20人の対戦クイズ。
全10問・各問10秒。各問の結果で「誰がどこを押したか」が全員に共有されます。

- 遊ぶ: https://satofu.github.io/world-tap/
- 対象: PCブラウザ（マウス操作）。1366×768 以上を想定。

## 特徴

- 中央経線 東経150度の正距円筒図法。左=欧州/アフリカ、中央=日本/太平洋、右=南北アメリカ。
- 出題対象は **IOC の206の国・地域**（初級=G20の19、中級=G20∪OECD の46、上級=206）。
- 正誤判定は国名文字列ではなく安定IDの比較。日本語名は表示専用。
- 世界全景で数ピクセルになる小国には最低クリック領域（マーカー）を自動生成。
  ビルド時に1pxグリッドで当たり判定を再現し、**206すべてがクリック可能**であることを検証する。
- 10秒は厳守（全員が答えても短縮しない）。10秒以内なら何度でも押し直せ、最後のクリックが回答。
- 反応時間は `performance.now()` によるミリ秒精度。

## ビルド

```bash
cd build
npm install                     # d3-geo
mkdir -p data && cd data        # Natural Earth のデータを取得
curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_map_units.geojson
curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_tiny_countries.geojson
cd ..
node build-map.js               # 投影・簡略化・マーカー配置  -> out/mapdata.json
node build-master.js            # 日本語名と難易度プール      -> out/master.json
node build-hittest.js           # 206すべてのクリック可能性を検証
node bundle.js                  # -> ../index.html（静的サイト）と ../dist/world-tap.html（Artifact用）
```

## データ出典

- 国境: [Natural Earth](https://www.naturalearthdata.com/) 50m Admin 0 Map Units / Tiny Countries（パブリックドメイン）
- 日本語名: `Intl.DisplayNames('ja')` を土台に、ゲーム向けの表記を上書き

## ライセンス

MIT
