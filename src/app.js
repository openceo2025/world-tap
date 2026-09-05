/* =====================================================================
 * WORLD TAP — 世界地図クリック対戦クイズ
 * =====================================================================
 * 構成
 *   0. util          … 小道具
 *   1. master        … 国・地域マスタ / 難易度プール
 *   2. worldMap      … 世界地図コンポーネント（SVGを1回だけ構築して再利用）
 *   3. store         … StorageAdapter（Artifact Shared Storage / ローカル疑似）
 *   4. gameStore     … ドメインAPI（room / game / answer / leaderboard）
 *   5. scoring       … 採点・順位
 *   6. screens       … 画面描画
 *   7. app           … フェーズ状態機械と同期
 *   8. selftest      … データ・ルール検証
 * ===================================================================== */
(function () {
  'use strict';

  var MAP = JSON.parse(document.getElementById('mapdata').textContent);
  var MASTER = JSON.parse(document.getElementById('master').textContent);

  /* ===================================================================
     0. util
     =================================================================== */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svgEl(tag, attrs) {
    var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function fmtSec(ms) { return (ms / 1000).toFixed(3); }
  function fmtSigned(n) { return (n > 0 ? '+' : '') + n; }
  var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function randCode(n) {
    var s = '', a = new Uint32Array(n);
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < n; i++) s += CODE_ALPHABET[a[i] % CODE_ALPHABET.length];
    return s;
  }
  function randId(n) {
    var s = '', a = new Uint32Array(n || 12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    for (var i = 0; i < a.length; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[a[i] % 36];
    return s;
  }
  // ホストトークンの照合用ハッシュ（暗号強度は不要。URLを開いただけでホストにならないための仕切り）
  function hashToken(t) {
    var h1 = 0x811c9dc5, h2 = 0xc2b2ae35;
    for (var i = 0; i < t.length; i++) {
      var c = t.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = Math.imul(h2 ^ (c + i), 2654435761);
    }
    return (h1 >>> 0).toString(36) + '-' + (h2 >>> 0).toString(36);
  }
  // ニックネームは書記素に近い単位で数える（絵文字・結合文字で 20 文字制限が破綻しないように）
  function nickLength(s) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      try {
        var seg = new Intl.Segmenter('ja', { granularity: 'grapheme' });
        var n = 0;
        var it = seg.segment(s)[Symbol.iterator]();
        for (var r = it.next(); !r.done; r = it.next()) n++;
        return n;
      } catch (e) { /* fallback */ }
    }
    return Array.from(s).length;
  }
  function shuffled(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var v = new Uint32Array(1);
      (window.crypto || window.msCrypto).getRandomValues(v);
      var j = v[0] % (i + 1);
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function avatarColor(seed) {
    var h = 0;
    for (var i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
    return 'hsl(' + h + ' 70% 66%)';
  }
  function nowMs() { return Date.now(); }
  function isCompactViewport() {
    var coarse = false;
    try {
      coarse = window.matchMedia ? window.matchMedia('(pointer: coarse)').matches : ('ontouchstart' in window);
    } catch (e) {}
    return coarse && (window.innerWidth <= 1100 || window.innerHeight <= 800);
  }

  /* ===================================================================
     1. master（国・地域マスタ）
     =================================================================== */
  var Master = {
    name: function (id) {
      var e = MASTER.entities[id];
      return e ? e.ja : id;
    },
    pool: function (difficulty) { return MASTER.pools[difficulty] || []; },
    has: function (id) { return !!MASTER.entities[id]; },
    DIFFS: [
      { key: 'easy', label: '初級', desc: 'G20の19か国', count: MASTER.pools.easy.length },
      { key: 'medium', label: '中級', desc: 'G20 + OECD加盟国', count: MASTER.pools.medium.length },
      { key: 'hard', label: '上級', desc: 'オリンピック参加206の国・地域', count: MASTER.pools.hard.length },
      { key: 'special', label: '特別問題セット', desc: '指定された27か国・地域', count: MASTER.pools.special.length }
    ],
    diffLabel: function (k) {
      for (var i = 0; i < this.DIFFS.length; i++) if (this.DIFFS[i].key === k) return this.DIFFS[i].label;
      return k;
    }
  };
  // Artifact は iframe 内で表示されるため、共有できる URL を自前で作れない場合がある。
  // その場合はルームコードの共有に一本化する。
  var FRAMED = (function () { try { return window.top !== window.self; } catch (e) { return true; } })();
  // 検証用フラグ。付けるとタブ単位で別プレイヤーとして参加できる。
  var DEV_SEAT = window.location.search.indexOf('dev=1') >= 0;

  var QUESTIONS_PER_GAME = 10;
  var QUESTION_MS = 10000;      // 1問=厳密に10秒
  var START_LEAD_MS = 1400;     // 全クライアントが同時に開始できるよう、少し先の開始時刻を共有する
  var RESULT_GRACE_MS = 600;    // 締切後、回答の反映を待つ内部猶予（この間も回答は受け付けない）
  var MAX_PLAYERS = 20;
  var HEARTBEAT_MS = 25000;      // 参加者が「まだ居る」ことを知らせる間隔
  var PRESENCE_TTL_MS = 75000;   // これを過ぎたら離席とみなす
  var GHOST_TTL_MS = 180000;     // これを過ぎた参加者は名簿から消す

  function isActive(p) { return (nowMs() - (p.lastSeen || p.joinedAt || 0)) < PRESENCE_TTL_MS; }
  function isGhost(p) { return (nowMs() - (p.lastSeen || p.joinedAt || 0)) > GHOST_TTL_MS; }
  var LEADERBOARD_KEEP = 400;   // 難易度ごとの保持件数（1ドキュメント 256KiB 制限に対し十分小さい）

  /* ===================================================================
     2. worldMap
     =================================================================== */
  function createWorldMap() {
    var ids = Object.keys(MAP.entities);
    var svg = svgEl('svg', {
      'class': 'map-svg',
      viewBox: '0 0 ' + MAP.w + ' ' + MAP.h,
      preserveAspectRatio: 'xMidYMid meet'
    });
    var defs = svgEl('defs', {});
    svg.appendChild(defs);
    svg.appendChild(svgEl('path', { 'class': 'sea', d: MAP.sphere }));
    svg.appendChild(svgEl('path', { 'class': 'grat', d: MAP.graticule }));

    var gLand = svgEl('g', { 'class': 'lands' });
    var nodes = {};       // eid -> { path, mk }
    ids.forEach(function (id) {
      var e = MAP.entities[id];
      if (!e.d) return;
      var p = svgEl('path', { 'class': 'land', d: e.d, 'data-eid': id });
      gLand.appendChild(p);
      nodes[id] = { path: p, mk: null };
    });
    svg.appendChild(gLand);
    svg.appendChild(svgEl('path', { 'class': 'frame', d: MAP.sphere }));

    // 極小の国・地域の最低クリック領域（引き出し線 + 見えるドット + 透明ヒット円）
    var MK_HIT_R = 18;   // 海上での引き寄せ半径（等倍時）
    var MK_OVER_R = 7;   // 他エンティティのポリゴン上では狭くする（隣国のクリックを奪わないため）
    var MK_HIT_BASE = 11;
    var markerNodes = [];
    var gMk = svgEl('g', { 'class': 'markers' });
    MAP.markers.forEach(function (m) {
      var g = svgEl('g', { 'class': 'mk', 'data-eid': m.id });
      var dx = m.m[0] - m.a[0], dy = m.m[1] - m.a[1];
      if (Math.sqrt(dx * dx + dy * dy) > 3) {
        g.appendChild(svgEl('line', { 'class': 'mk-line', x1: m.a[0], y1: m.a[1], x2: m.m[0], y2: m.m[1] }));
      }
      var halo = svgEl('circle', { 'class': 'mk-halo', cx: m.m[0], cy: m.m[1], r: 8 });
      var dot = svgEl('circle', { 'class': 'mk-dot', cx: m.m[0], cy: m.m[1], r: 5 });
      var hit = svgEl('circle', { 'class': 'mk-hit', cx: m.m[0], cy: m.m[1], r: MK_HIT_BASE, 'data-eid': m.id });
      g.appendChild(halo); g.appendChild(dot); g.appendChild(hit);
      markerNodes.push({ halo: halo, dot: dot, hit: hit });
      gMk.appendChild(g);
      if (nodes[m.id]) nodes[m.id].mk = g;
      else nodes[m.id] = { path: null, mk: g };
    });
    svg.appendChild(gMk);
    var gBadge = svgEl('g', { 'class': 'badges' });
    svg.appendChild(gBadge);

    var styled = {};   // eid -> class（結果表示中に付けたもの）
    var hoverId = null, selId = null;
    var mode = 'idle';   // idle | pick | view
    var onPick = null, onInspect = null;

    /* --- 表示範囲（地図アプリ風のズーム/パン）---
       viewBox を動かすだけなので、当たり判定は getScreenCTM 経由で自動的に追随する。
       マーカーや枠線は画面上の大きさを保ちたいので、ズーム倍率で割って描き直す。 */
    var view = { z: 1, x: 0, y: 0 };
    // 全体表示では上下に少し余白を作る。低い横画面では南極を初期表示から外し、
    // 北側の国が上部HUDに隠れにくいように地図全体を少し下へ送る。
    var BASE_ZOOM = .92, BASE_Y_BIAS = 18;
    var MOBILE_BASE_ZOOM = 1.12, MOBILE_BASE_Y_BIAS = 90;
    var Z_MIN = .92, Z_MAX = 14;
    var focusOverscroll = false;
    var badgeNodes = [];
    function clampView() {
      var w = MAP.w / view.z, h = MAP.h / view.z;
      var extra = focusOverscroll ? .45 : 0;
      var minX = Math.min(0, MAP.w - w) - w * extra;
      var maxX = Math.max(0, MAP.w - w) + w * extra;
      var minY = Math.min(0, MAP.h - h) - h * extra;
      var maxY = Math.max(0, MAP.h - h) + h * extra;
      view.x = Math.min(Math.max(view.x, minX), maxX);
      view.y = Math.min(Math.max(view.y, minY), maxY);
      return [w, h];
    }
    function scaleDecor() {
      var z = view.z;
      for (var i = 0; i < markerNodes.length; i++) {
        var m = markerNodes[i];
        m.halo.setAttribute('r', (8 / z).toFixed(2));
        m.dot.setAttribute('r', (5 / z).toFixed(2));
        m.hit.setAttribute('r', (MK_HIT_BASE / z).toFixed(2));
      }
      for (var k = 0; k < badgeNodes.length; k++) {
        badgeNodes[k].circle.setAttribute('r', (8 / z).toFixed(2));
        badgeNodes[k].circle.setAttribute('cy', (badgeNodes[k].y - 13 / z).toFixed(1));
        badgeNodes[k].text.setAttribute('y', (badgeNodes[k].y - 9.5 / z).toFixed(1));
        badgeNodes[k].text.setAttribute('font-size', (11 / z).toFixed(2));
      }
    }
    var decorZ = 0;
    function applyView(skipDecor) {
      var wh = clampView();
      svg.setAttribute('viewBox', view.x.toFixed(2) + ' ' + view.y.toFixed(2) + ' ' + wh[0].toFixed(2) + ' ' + wh[1].toFixed(2));
      svg.classList.toggle('zoomed', view.z > 1.001);
      // マーカーの再描画は倍率が変わったときだけ（パンやピンチ途中の負荷を抑える）
      if (!skipDecor && Math.abs(view.z - decorZ) > 1e-4) { decorZ = view.z; scaleDecor(); }
      if (api.onZoom) api.onZoom(view.z);
    }
    function viewPoint(clientX, clientY) {
      var ctm = svg.getScreenCTM();
      if (!ctm) return null;
      var p = svg.createSVGPoint();
      p.x = clientX; p.y = clientY;
      return p.matrixTransform(ctm.inverse());
    }
    function zoomAt(clientX, clientY, factor) {
      var p = viewPoint(clientX, clientY);
      if (!p) return;
      var nz = Math.min(Math.max(view.z * factor, Z_MIN), Z_MAX);
      if (Math.abs(nz - view.z) < 1e-6) return;
      view.x = p.x - (p.x - view.x) * (view.z / nz);
      view.y = p.y - (p.y - view.y) * (view.z / nz);
      view.z = nz;
      applyView();
    }
    /** view 座標 a が client 座標 (mx,my) の下に来るように位置を合わせる */
    function anchorViewPoint(a, mx, my) {
      applyView(true);
      var p = viewPoint(mx, my);
      if (!p) return;
      view.x += a.x - p.x;
      view.y += a.y - p.y;
      applyView();
    }
    svg.addEventListener('wheel', function (evt) {
      if (mode === 'idle') return;
      evt.preventDefault();
      zoomAt(evt.clientX, evt.clientY, evt.deltaY < 0 ? 1.25 : 1 / 1.25);
    }, { passive: false });

    // 左ドラッグでパン。4px 未満の動きは通常のクリックとして扱う。
    var drag = null, suppressClickUntil = 0;
    // ドラッグやピンチの直後は回答クリックを無効にする。
    // タッチではブラウザが click を合成しないことがあるため、時間で自動解除する。
    function blockClick() { suppressClickUntil = Date.now() + 400; }
    svg.addEventListener('mousedown', function (evt) {
      if (evt.button !== 0 || mode === 'idle') return;
      drag = { x: evt.clientX, y: evt.clientY, vx: view.x, vy: view.y, moved: 0 };
    });
    window.addEventListener('mousemove', function (evt) {
      if (!drag) return;
      var dx = evt.clientX - drag.x, dy = evt.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
      if (drag.moved < 4) return;
      var r = svg.getBoundingClientRect();
      if (!r.width) return;
      var per = (MAP.w / view.z) / r.width;
      view.x = drag.vx - dx * per;
      view.y = drag.vy - dy * per;
      svg.classList.add('panning');
      applyView();
    });
    window.addEventListener('mouseup', function () {
      if (!drag) return;
      if (drag.moved >= 4) blockClick();
      drag = null;
      svg.classList.remove('panning');
    });

    /* --- タッチ操作 ---
       1本指: 短く触れれば回答（合成 click に任せる）、動かせばパン
       2本指: 2点の中間を固定してピンチズーム
       いずれもブラウザ側のスクロール/ズームは touch-action:none で止める。 */
    var touch = null, pendingTap = null;
    function commitTouchTap(gesture, clientX, clientY) {
      var hit = document.elementFromPoint(clientX, clientY);
      var tapEvt = { clientX: clientX, clientY: clientY, target: hit || svg };
      var id = resolve(tapEvt);
      if (!id) return;
      suppressClickUntil = Date.now() + 600;
      if (mode === 'pick' && onPick) onPick(id, gesture.startedAt);
      else if (mode === 'view' && onInspect) onInspect(id, tapEvt);
    }
    function touchDist(t) {
      return Math.hypot(t[1].clientX - t[0].clientX, t[1].clientY - t[0].clientY);
    }
    function touchMid(t) {
      return [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
    }
    svg.addEventListener('touchstart', function (evt) {
      if (mode === 'idle') return;
      var ts = evt.touches;
      suppressClickUntil = 0;
      if (ts.length === 1) {
        touch = {
          kind: 'pan', x: ts[0].clientX, y: ts[0].clientY,
          vx: view.x, vy: view.y, moved: 0, startedAt: performance.now()
        };
        pendingTap = touch;
      } else if (ts.length === 2) {
        pendingTap = null;
        var mid = touchMid(ts);
        touch = {
          kind: 'pinch', d0: touchDist(ts), z0: view.z,
          anchor: viewPoint(mid[0], mid[1]), moved: 999
        };
      }
    }, { passive: true });
    svg.addEventListener('touchmove', function (evt) {
      if (!touch || mode === 'idle') return;
      var ts = evt.touches;
      if (touch.kind === 'pinch' && ts.length >= 2) {
        evt.preventDefault();
        var d = touchDist(ts);
        if (!touch.d0 || !touch.anchor) return;
        view.z = Math.min(Math.max(touch.z0 * (d / touch.d0), Z_MIN), Z_MAX);
        var mid = touchMid(ts);
        anchorViewPoint(touch.anchor, mid[0], mid[1]);
        return;
      }
      if (touch.kind === 'pan' && ts.length === 1) {
        var dx = ts[0].clientX - touch.x, dy = ts[0].clientY - touch.y;
        touch.moved = Math.max(touch.moved, Math.abs(dx) + Math.abs(dy));
        if (touch.moved < 10) return;       // 指はぶれるのでしきい値はマウスより大きく
        pendingTap = null;
        evt.preventDefault();
        var r = svg.getBoundingClientRect();
        if (!r.width) return;
        var per = (MAP.w / view.z) / r.width;
        view.x = touch.vx - dx * per;
        view.y = touch.vy - dy * per;
        applyView(true);
      }
    }, { passive: false });
    function endTouch(evt, cancelled) {
      if (!touch) return;
      var gesture = touch;
      touch = null;
      if (!cancelled && gesture.kind === 'pan' && gesture.moved < 10 && evt.changedTouches.length) {
        // iOS/Safariの合成 click を待たず、touchend時点で回答を確定する。
        // タップ開始時刻を採用するので、低速端末の描画遅延で締切を跨いでも
        // 締切前に触れていれば回答として残る。
        var t = evt.changedTouches[0];
        commitTouchTap(gesture, t.clientX, t.clientY);
      } else if (gesture.moved >= 10) {
        blockClick();                                      // 動かしたぶんは回答にしない
      }
      pendingTap = null;
      if (hoverId) { var prev = hoverId; hoverId = null; paint(prev); }
      applyView();
    }
    svg.addEventListener('touchend', function (evt) { endTouch(evt, false); }, { passive: true });
    svg.addEventListener('touchcancel', function (evt) { endTouch(evt, true); }, { passive: true });

    function classOf(id) {
      var c = styled[id] || '';
      if (id === selId && mode === 'pick') c = 'sel';
      if (id === hoverId) c += ' hover';
      return c;
    }
    function paint(id) {
      var n = nodes[id];
      if (!n) return;
      var c = classOf(id);
      if (n.path) n.path.setAttribute('class', 'land ' + c + (mode === 'view' && styled[id] ? ' open' : ''));
      if (n.mk) n.mk.setAttribute('class', 'mk ' + c);
    }

    function svgPoint(evt) {
      var ctm = svg.getScreenCTM();
      if (!ctm) return null;
      var inv = ctm.inverse();
      var pt = svg.createSVGPoint ? svg.createSVGPoint() : new DOMPoint();
      pt.x = evt.clientX; pt.y = evt.clientY;
      var r = pt.matrixTransform ? pt.matrixTransform(inv) : null;
      return r ? { x: r.x, y: r.y } : null;
    }
    /* クリック位置の解決
       1) マーカーのすぐ上（近接）なら、その極小エンティティ
          — 重なり合う小国は「最も近いもの」を選ぶ
       2) 通常の国ポリゴンの上ならその国
       3) 海の上でも、少し離れたマーカーが近ければその極小エンティティ
       これにより、小国マーカーが隣の普通サイズの国のクリックを奪わない。 */
    function nearestMarker(p, radius) {
      if (!p) return null;
      var best = null, bd = radius;
      for (var i = 0; i < MAP.markers.length; i++) {
        var m = MAP.markers[i];
        var d = Math.hypot(m.m[0] - p.x, m.m[1] - p.y);
        if (d < bd) { bd = d; best = m.id; }
      }
      return best;
    }
    function targetEid(evt) {
      var t = evt.target;
      while (t && t !== svg) {
        if (t.getAttribute && t.getAttribute('data-eid')) return t.getAttribute('data-eid');
        t = t.parentNode;
      }
      return null;
    }
    function resolve(evt) {
      var p = svgPoint(evt);
      var poly = targetEid(evt);
      // 半径はズームで割る＝画面上の当たり範囲は一定。拡大するほどポリゴン本体が有利になる。
      if (!poly) return nearestMarker(p, MK_HIT_R / view.z);   // 海の上 → 近いマーカーへ吸着
      var near = nearestMarker(p, MK_OVER_R / view.z);
      if (near && near !== poly) return near;                  // 他国の上のマーカーは半径を絞る
      return poly;
    }

    var lastHoverAt = 0;
    svg.addEventListener('mousemove', function (evt) {
      if (mode === 'idle' || drag) return;
      var t = Date.now();
      if (t - lastHoverAt < 16) return;   // 20人×236ポリゴンでも重くならないよう間引く
      lastHoverAt = t;
      var id = resolve(evt);
      if (id !== hoverId) {
        var prev = hoverId;
        hoverId = id;
        if (prev) paint(prev);
        if (hoverId) paint(hoverId);
      }
      if (api.onHover) api.onHover(hoverId, evt);
    });
    svg.addEventListener('mouseleave', function () {
      if (hoverId) { var p = hoverId; hoverId = null; paint(p); }
      if (api.onHover) api.onHover(null, null);
    });
    svg.addEventListener('click', function (evt) {
      if (Date.now() < suppressClickUntil) { suppressClickUntil = 0; return; }   // パン/ピンチ直後は回答にしない
      var id = resolve(evt);
      if (!id) return;
      if (mode === 'pick' && onPick) onPick(id);
      else if (mode === 'view' && onInspect) onInspect(id, evt);
    });

    var api = {
      el: svg,
      onHover: null,
      setMode: function (m) {
        mode = m;
        svg.classList.toggle('pickable', m === 'pick');
        Object.keys(nodes).forEach(paint);
      },
      setSelection: function (id) {
        var prev = selId;
        selId = id;
        if (prev) paint(prev);
        if (selId) paint(selId);
      },
      getSelection: function () { return selId; },
      /** 結果配色を適用。styles = { eid: 'correct'|'selfcorrect'|'selfwrong'|'otherswrong' } */
      applyResult: function (styles, counts) {
        var prev = styled;
        styled = styles || {};
        var touch = {};
        Object.keys(prev).forEach(function (k) { touch[k] = 1; });
        Object.keys(styled).forEach(function (k) { touch[k] = 1; });
        Object.keys(touch).forEach(paint);
        while (gBadge.firstChild) gBadge.removeChild(gBadge.firstChild);
        badgeNodes = [];
        if (counts) {
          Object.keys(counts).forEach(function (id) {
            if (counts[id] < 2) return;
            var e = MAP.entities[id];
            var mk = null;
            for (var i = 0; i < MAP.markers.length; i++) if (MAP.markers[i].id === id) { mk = MAP.markers[i]; break; }
            var x = mk ? mk.m[0] : (e ? e.c[0] : null), y = mk ? mk.m[1] : (e ? e.c[1] : null);
            if (x == null || !isFinite(x)) return;
            var g = svgEl('g', {});
            var circle = svgEl('circle', { 'class': 'map-badge-bg', cx: x, cy: y - 13, r: 8 });
            var t = svgEl('text', { 'class': 'map-badge', x: x, y: y - 9.5, 'text-anchor': 'middle' });
            t.textContent = counts[id];
            g.appendChild(circle); g.appendChild(t);
            gBadge.appendChild(g);
            badgeNodes.push({ circle: circle, text: t, y: y });
          });
        }
        scaleDecor();
      },
      clearResult: function () { api.applyResult({}, null); },
      zoomBy: function (f) {
        var r = svg.getBoundingClientRect();
        zoomAt(r.left + r.width / 2, r.top + r.height / 2, f);
      },
      resetView: function () {
        focusOverscroll = false;
        var z = isCompactViewport() ? MOBILE_BASE_ZOOM : BASE_ZOOM;
        var bias = isCompactViewport() ? MOBILE_BASE_Y_BIAS : BASE_Y_BIAS;
        view.z = z;
        view.x = (MAP.w - MAP.w / z) / 2;
        view.y = (MAP.h - MAP.h / z) / 2 - bias;
        applyView();
      },
      /** 対象国を、結果一覧を避けたマップ領域の中央へ寄せて少し拡大する。 */
      focusPoint: function (pt, zoom, clientX, clientY) {
        if (!pt) return;
        var r = svg.getBoundingClientRect();
        if (!r.width || !r.height) return;
        focusOverscroll = true;
        view.z = Math.min(Math.max(zoom || 1.18, Z_MIN), Z_MAX);
        var localX = (clientX == null ? r.left + r.width / 2 : clientX) - r.left;
        var localY = (clientY == null ? r.top + r.height / 2 : clientY) - r.top;
        view.x = pt[0] - (localX / r.width) * (MAP.w / view.z);
        view.y = pt[1] - (localY / r.height) * (MAP.h / view.z);
        applyView();
      },
      flushPendingTap: function () {
        if (!pendingTap || pendingTap.kind !== 'pan' || pendingTap.moved >= 10) return;
        var p = pendingTap;
        pendingTap = null;
        commitTouchTap(p, p.x, p.y);
      },
      getZoom: function () { return view.z; },
      onZoom: null,
      setPickHandler: function (fn) { onPick = fn; },
      setInspectHandler: function (fn) { onInspect = fn; },
      pointOf: function (id) {
        for (var i = 0; i < MAP.markers.length; i++) if (MAP.markers[i].id === id) return MAP.markers[i].m;
        var e = MAP.entities[id];
        return e ? e.c : null;
      },
      /** viewBox 座標 → コンテナ内 px */
      toClient: function (pt) {
        var ctm = svg.getScreenCTM();
        if (!ctm) return null;
        var p = svg.createSVGPoint();
        p.x = pt[0]; p.y = pt[1];
        var r = p.matrixTransform(ctm);
        return { x: r.x, y: r.y };
      }
    };
    return api;
  }

  /* ===================================================================
     3. store（StorageAdapter）
     ------------------------------------------------------------------
     本番: Artifact Shared Persistent Storage（db capability, realtime）
     開発: localStorage + BroadcastChannel による疑似実装（同一ブラウザ内のみ）
     ※ localStorage を本番の共有DBとして使うことはない。
     =================================================================== */
  function ArtifactAdapter(db) {
    function wrapDoc(ref) {
      return {
        get: function () { return ref.get().then(function (s) { return s.exists ? s.data() : null; }); },
        set: function (d) { return ref.set(d); },
        update: function (d) { return ref.update(d); },
        del: function () { return ref['delete'](); },
        acquire: function (o) { return ref.acquire(o); },
        onSnapshot: function (cb, err) {
          return ref.onSnapshot(function (s) { cb(s.exists ? s.data() : null); }, err);
        }
      };
    }
    function wrapCol(ref) {
      var q = ref;
      var o = {
        where: function (f, op, v) { q = q.where(f, op, v); return o; },
        limit: function (n) { q = q.limit(n); return o; },
        get: function () {
          return q.get().then(function (s) {
            // スナップショットの data() は凍結されているため、必ず複製してから id を足す
            return s.docs.map(function (d) { var x = Object.assign({}, d.data() || {}); x.__id = d.id; return x; });
          });
        },
        onSnapshot: function (cb, err) {
          return q.onSnapshot(function (s) {
            cb(s.docs.map(function (d) { var x = Object.assign({}, d.data() || {}); x.__id = d.id; return x; }));
          }, err);
        }
      };
      return o;
    }
    return {
      mode: 'shared',
      doc: function (p) { return wrapDoc(db.doc(p)); },
      col: function (p) { return wrapCol(db.collection(p)); }
    };
  }

  function LocalAdapter() {
    var PREFIX = 'wq.db.';
    var listeners = [];
    var bc = null;
    try { bc = new BroadcastChannel('worldtap-dev'); } catch (e) { bc = null; }
    function readRaw(p) {
      try { var s = localStorage.getItem(PREFIX + p); return s ? JSON.parse(s) : null; } catch (e) { return null; }
    }
    function writeRaw(p, v) {
      try {
        if (v === null) localStorage.removeItem(PREFIX + p);
        else localStorage.setItem(PREFIX + p, JSON.stringify(v));
      } catch (e) { /* quota等は無視 */ }
      notify(p);
      if (bc) bc.postMessage({ p: p });
    }
    function notify(p) {
      listeners.forEach(function (L) { if (L.match(p)) L.fire(); });
    }
    if (bc) bc.onmessage = function (ev) { if (ev.data && ev.data.p) notify(ev.data.p); };
    window.addEventListener('storage', function (ev) {
      if (ev.key && ev.key.indexOf(PREFIX) === 0) notify(ev.key.slice(PREFIX.length));
    });
    function listDocs(colPath) {
      var out = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(PREFIX + colPath + '/') !== 0) continue;
        var rest = k.slice((PREFIX + colPath + '/').length);
        if (rest.indexOf('/') >= 0) continue;
        var v = readRaw(colPath + '/' + rest);
        if (v) { v.__id = rest; out.push(v); }
      }
      return out;
    }
    function deepMerge(a, b) {
      var out = {};
      Object.keys(a || {}).forEach(function (k) { out[k] = a[k]; });
      Object.keys(b || {}).forEach(function (k) {
        if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) {
          out[k] = deepMerge(a[k], b[k]);
        } else out[k] = b[k];
      });
      return out;
    }
    return {
      mode: 'local',
      doc: function (p) {
        return {
          get: function () { return Promise.resolve(readRaw(p)); },
          set: function (d) { writeRaw(p, d); return Promise.resolve(); },
          update: function (d) {
            var cur = readRaw(p);
            if (!cur) return Promise.reject({ code: 'invalid_argument', message: 'no doc' });
            writeRaw(p, deepMerge(cur, d));
            return Promise.resolve();
          },
          del: function () { writeRaw(p, null); return Promise.resolve(); },
          acquire: function (o) {
            var lk = '__lease.' + p;
            var cur = readRaw(lk);
            var t = nowMs();
            if (cur && cur.until > t && cur.holder !== o.holder) return Promise.resolve({ acquired: false, expiresAt: new Date(cur.until).toISOString() });
            writeRaw(lk, { holder: o.holder, until: t + (o.ttlMs || 30000) });
            return Promise.resolve({ acquired: true });
          },
          onSnapshot: function (cb) {
            var L = { match: function (x) { return x === p; }, fire: function () { cb(readRaw(p)); } };
            listeners.push(L);
            setTimeout(function () { cb(readRaw(p)); }, 0);
            return function () { listeners = listeners.filter(function (x) { return x !== L; }); };
          }
        };
      },
      col: function (p) {
        var filters = [], lim = 0;
        var o = {
          where: function (f, op, v) { filters.push([f, op, v]); return o; },
          limit: function (n) { lim = n; return o; },
          _run: function () {
            var rows = listDocs(p);
            filters.forEach(function (f) {
              rows = rows.filter(function (r) {
                var v = r[f[0]];
                switch (f[1]) {
                  case '==': return v === f[2];
                  case '!=': return v !== f[2];
                  case '<': return v < f[2];
                  case '<=': return v <= f[2];
                  case '>': return v > f[2];
                  case '>=': return v >= f[2];
                  default: return true;
                }
              });
            });
            return lim ? rows.slice(0, lim) : rows;
          },
          get: function () { return Promise.resolve(o._run()); },
          onSnapshot: function (cb) {
            var L = { match: function (x) { return x.indexOf(p + '/') === 0; }, fire: function () { cb(o._run()); } };
            listeners.push(L);
            setTimeout(function () { cb(o._run()); }, 0);
            return function () { listeners = listeners.filter(function (x) { return x !== L; }); };
          }
        };
        return o;
      }
    };
  }

  /* ---- HTTP バックエンド（Python LAN / Sites Worker）用アダプタ ----
     REST で読み書きし、変更は Server-Sent Events で受け取る。
     どちらも同じ共有ドキュメントストア契約なので、ゲームコードは共通。 */
  function HttpAdapter(base, mode, replayFrom) {
    var docListeners = [];
    var colListeners = [];
    var connected = false;
    // Sites の Worker はイベントIDを再送できる。初回だけ現在位置から始め、
    // 25秒ごとのSSE再接続で全ドキュメントを読み直す負荷を避ける。
    var replayEnabled = typeof replayFrom === 'number' && isFinite(replayFrom) && replayFrom >= 0;
    var SNAPSHOT_POLL_DELAY_MS = 100;
    var snapshotTimer = null;
    var snapshotBusy = false;

    function post(url, body) {
      return fetch(base + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (r) {
        if (r.ok) return r.json();
        return r.json()['catch'](function () { return {}; }).then(function (j) {
          throw { code: j.error || 'unavailable', message: j.message || ('HTTP ' + r.status) };
        });
      }, function () {
        throw { code: 'unavailable', message: 'サーバーに接続できません' };
      });
    }
    function colOf(p) { return p.slice(0, p.lastIndexOf('/')); }
    function idOf(p) { return p.slice(p.lastIndexOf('/') + 1); }

    function emitCol(l) {
      var keys = Object.keys(l.docs).sort();
      l.cb(keys.map(function (k) { return l.docs[k]; }));
    }
    function sameValue(a, b) {
      return JSON.stringify(a) === JSON.stringify(b);
    }
    function replaceCol(l, rows) {
      var next = {};
      (rows || []).forEach(function (d) { next[d.__id] = d; });
      var oldKeys = Object.keys(l.docs).sort(), newKeys = Object.keys(next).sort();
      if (oldKeys.length === newKeys.length && oldKeys.every(function (k, i) {
        return k === newKeys[i] && sameValue(l.docs[k], next[k]);
      })) return;
      l.docs = next;
      emitCol(l);
    }
    function refreshCol(l) {
      return post('/api/list', { path: l.path, where: l.where, limit: l.limit }).then(function (r) {
        replaceCol(l, r.docs || []);
      })['catch'](function (e) { if (l.err) l.err(e); });
    }
    function refreshDoc(l) {
      return post('/api/get', { path: l.path }).then(function (r) {
        if (sameValue(l.data, r.data) && l.hasData) return;
        l.data = r.data;
        l.hasData = true;
        l.cb(r.data);
      })['catch'](function (e) { if (l.err) l.err(e); });
    }
    function snapshotSubscriptions() {
      var docs = docListeners.map(function (l) { return l.path; });
      var collections = colListeners.map(function (l) {
        return { path: l.path, where: l.where, limit: l.limit };
      });
      if (!docs.length && !collections.length) return Promise.resolve();
      return post('/api/snapshot', { docs: docs, collections: collections }).then(function (r) {
        (r.docs || []).forEach(function (item) {
          docListeners.forEach(function (l) {
            if (l.path !== item.path) return;
            if (sameValue(l.data, item.data) && l.hasData) return;
            l.data = item.data;
            l.hasData = true;
            l.cb(item.data);
          });
        });
        (r.collections || []).forEach(function (item) {
          colListeners.forEach(function (l) {
            if (l.path === item.path) replaceCol(l, item.docs || []);
          });
        });
      });
    }
    function stopSnapshotPolling() {
      if (snapshotTimer) { clearTimeout(snapshotTimer); snapshotTimer = null; }
    }
    function startSnapshotPolling() {
      if (!replayEnabled || snapshotTimer) return;
      var tick = function () {
        snapshotTimer = null;
        if (!replayEnabled || snapshotBusy) return;
        snapshotBusy = true;
        snapshotSubscriptions().then(function () {
          if (api.onStatus) api.onStatus(true);
        }, function (e) {
          if (api.onStatus) api.onStatus(false);
          console.warn('[snapshot sync]', e);
        }).then(function () {
          snapshotBusy = false;
          if (replayEnabled) snapshotTimer = setTimeout(tick, SNAPSHOT_POLL_DELAY_MS);
        });
      };
      snapshotTimer = setTimeout(tick, 350);
    }
    function dispatch(ev) {
      if (!ev || !ev.path) return;
      if (ev.path === '__sweep__') {
        colListeners.forEach(refreshCol);
        docListeners.forEach(refreshDoc);
        return;
      }
      docListeners.forEach(function (l) {
        if (l.path !== ev.path) return;
        l.data = ev.data;
        l.hasData = true;
        l.cb(ev.data);
      });
      var c = colOf(ev.path), id = idOf(ev.path);
      colListeners.forEach(function (l) {
        if (l.path !== c) return;
        if (ev.data === null) delete l.docs[id];
        else { var x = Object.assign({}, ev.data); x.__id = id; l.docs[id] = x; }
        emitCol(l);
      });
    }

    function connect() {
      var es;
      var eventUrl = base + '/api/events';
      if (replayFrom !== null && typeof replayFrom === 'number' && isFinite(replayFrom)) {
        eventUrl += '?since=' + encodeURIComponent(Math.floor(replayFrom));
        replayFrom = null;
      }
      try { es = new EventSource(eventUrl); } catch (e) { startSnapshotPolling(); return; }
      es.addEventListener('hello', function () {
        var was = connected;
        connected = true;
        if (api.onStatus) api.onStatus(true);
        if (replayEnabled) stopSnapshotPolling();
        if (!was) return;                     // 初回は各購読が自分で読み込む
        if (replayEnabled) return;            // WorkerはLast-Event-IDから欠落分を再送する
        colListeners.forEach(refreshCol);     // 再接続時は取り直して欠落を埋める
        docListeners.forEach(refreshDoc);
      });
      es.onmessage = function (e) {
        try { dispatch(JSON.parse(e.data)); } catch (x) { /* 壊れた行は捨てる */ }
      };
      es.onerror = function () {
        if (connected) { connected = false; if (api.onStatus) api.onStatus(false); }
        // EventSource が自動的に再接続する
      };
      // 初回接続のURLにだけ since を付ける。EventSource の再接続では
      // 同じURLが使われるが、Worker側が Last-Event-ID を優先する。
    }
    // Sitesの公開エッジではSSEがバッファされる環境があるため、
    // hosted時はSSEを開かず、一括snapshot同期を正規経路にする。
    if (replayEnabled) startSnapshotPolling();
    else connect();

    var api = {
      mode: mode || 'lan',
      onStatus: null,
      leaveRoom: function (roomId, pid, hostHash) {
        return post('/api/leave', { roomId: roomId, pid: pid, hostHash: hostHash || null });
      },
      doc: function (path) {
        return {
          get: function () { return post('/api/get', { path: path }).then(function (r) { return r.data; }); },
          set: function (d) { return post('/api/set', { path: path, data: d }).then(function () {}); },
          update: function (d) { return post('/api/update', { path: path, data: d }).then(function () {}); },
          del: function () { return post('/api/delete', { path: path }).then(function () {}); },
          acquire: function (o) { return post('/api/acquire', { path: path, holder: o.holder, ttlMs: o.ttlMs }); },
          onSnapshot: function (cb, err) {
            var l = { path: path, cb: cb, err: err, hasData: false };
            docListeners.push(l);
            refreshDoc(l);
            return function () { docListeners = docListeners.filter(function (x) { return x !== l; }); };
          }
        };
      },
      col: function (path) {
        var where = [], lim = 0;
        var o = {
          where: function (f, op, v) { where.push([f, op, v]); return o; },
          limit: function (n) { lim = n; return o; },
          get: function () {
            return post('/api/list', { path: path, where: where, limit: lim })
              .then(function (r) { return r.docs || []; });
          },
          onSnapshot: function (cb, err) {
            var l = { path: path, cb: cb, err: err, docs: {}, where: where, limit: lim };
            colListeners.push(l);
            refreshCol(l);
            return function () { colListeners = colListeners.filter(function (x) { return x !== l; }); };
          }
        };
        return o;
      }
    };
    return api;
  }

  /** HTTP バックエンド上で配信されているかを調べる */
  function probeHttp() {
    if (typeof fetch !== 'function' || typeof EventSource !== 'function') return Promise.resolve(null);
    if (window.location.protocol === 'file:') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) { if (!done) { done = true; resolve(v); } };
      var to = setTimeout(function () { finish(null); }, 2500);
      fetch('/api/ping', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          clearTimeout(to);
          // Python LAN と Sites Worker は同じ共有ドキュメントストア契約で動く。
          finish(j && j.ok ? HttpAdapter('', (j.mode === 'shared' || j.mode === 'hosted') ? 'shared' : 'lan',
            j.mode === 'hosted' && typeof j.rev === 'number' ? j.rev : null) : null);
        })
        ['catch'](function () { clearTimeout(to); finish(null); });
    });
  }

  /* 接続先の判定
       1. Artifact の db capability（claude.ai 上で公開したとき）
       2. HTTP バックエンド（Python LAN または Sites Worker）
       3. どちらも無ければローカル疑似ストア（開発用・同一ブラウザ内のみ） */
  function connectStore() {
    var viaClaude = function () {
      try {
        if (typeof window.claude === 'undefined' || !window.claude || typeof window.claude.use !== 'function') {
          return Promise.resolve(null);
        }
        return window.claude.use('db')
          .then(function (db) { return db ? ArtifactAdapter(db) : null; })['catch'](function () { return null; });
      } catch (e) { return Promise.resolve(null); }
    };
    return viaClaude().then(function (ad) {
      if (ad) return ad;
      return probeHttp().then(function (h) { return h || LocalAdapter(); });
    });
  }

  /* ===================================================================
     4. gameStore（ドメインAPI）
     =================================================================== */
  function GameStore(ad) {
    var roomPath = function (id) { return 'rooms/' + id; };
    var partPath = function (id) { return 'rooms/' + id + '/participants'; };
    var gamePath = function (gid) { return 'games/' + gid; };
    var ansPath = function (gid) { return 'games/' + gid + '/answers'; };

    return {
      mode: ad.mode,
      raw: ad,

      createRoom: function (room) { return ad.doc(roomPath(room.roomId)).set(room); },
      getRoom: function (id) { return ad.doc(roomPath(id)).get(); },
      updateRoom: function (id, patch) { return ad.doc(roomPath(id)).update(patch); },
      watchRoom: function (id, cb, err) { return ad.doc(roomPath(id)).onSnapshot(cb, err); },
      lockRoom: function (id, holder, ttl) { return ad.doc(roomPath(id)).acquire({ holder: holder, ttlMs: ttl || 8000 }); },
      deleteRoom: function (id) { return ad.doc(roomPath(id)).del(); },
      leaveRoom: function (id, pid, hostHash) {
        return typeof ad.leaveRoom === 'function' ? ad.leaveRoom(id, pid, hostHash) : Promise.resolve(null);
      },

      getParticipants: function (id) { return ad.col(partPath(id)).get(); },
      watchParticipants: function (id, cb, err) { return ad.col(partPath(id)).onSnapshot(cb, err); },
      putParticipant: function (id, p) { return ad.doc(partPath(id) + '/' + p.pid).set(p); },
      touchParticipant: function (id, pid) {
        return ad.doc(partPath(id) + '/' + pid).update({ lastSeen: nowMs() });
      },
      removeParticipant: function (id, pid) { return ad.doc(partPath(id) + '/' + pid).del(); },

      createGame: function (g) { return ad.doc(gamePath(g.gameId)).set(g); },
      updateGame: function (gid, patch) { return ad.doc(gamePath(gid)).update(patch); },
      watchGame: function (gid, cb, err) { return ad.doc(gamePath(gid)).onSnapshot(cb, err); },
      deleteGame: function (gid) { return ad.doc(gamePath(gid)).del(); },

      saveAnswer: function (gid, pid, doc) { return ad.doc(ansPath(gid) + '/' + pid).set(doc); },
      watchAnswers: function (gid, cb, err) { return ad.col(ansPath(gid)).onSnapshot(cb, err); },
      listAnswers: function (gid) { return ad.col(ansPath(gid)).get(); },
      deleteAnswers: function (gid) {
        return ad.col(ansPath(gid)).get().then(function (rows) {
          return rows.reduce(function (chain, r) {
            return chain.then(function () { return ad.doc(ansPath(gid) + '/' + r.__id).del()['catch'](function () {}); });
          }, Promise.resolve());
        })['catch'](function () {});
      },

      watchLeaderboard: function (diff, cb, err) { return ad.doc('leaderboard/' + diff).onSnapshot(cb, err); },
      appendLeaderboard: function (diff, entries, holder) {
        var ref = ad.doc('leaderboard/' + diff);
        return ref.acquire({ holder: holder, ttlMs: 8000 })['catch'](function () { return { acquired: true }; })
          .then(function () { return ref.get(); })
          .then(function (cur) {
            var list = (cur && cur.entries) || [];
            var seen = {};
            entries.forEach(function (e) { seen[e.i] = 1; });
            list = list.filter(function (e) { return !seen[e.i]; }).concat(entries);
            list.sort(function (a, b) { return (b.c - a.c) || (a.t - b.t) || (a.at - b.at); });
            if (list.length > LEADERBOARD_KEEP) list = list.slice(0, LEADERBOARD_KEEP);
            return ref.set({ entries: list, updatedAt: nowMs() });
          });
      },

      /** 24時間以上動きのない room を掃除する（Leaderboard は残す） */
      cleanupStaleRooms: function () {
        var cutoff = nowMs() - 24 * 3600 * 1000;
        var self = this;
        return ad.col('rooms').where('lastActiveAt', '<', cutoff).limit(3).get().then(function (rows) {
          return rows.reduce(function (chain, r) {
            return chain.then(function () {
              var rid = r.__id || r.roomId;
              return self.getParticipants(rid).then(function (ps) {
                return ps.reduce(function (c2, p) {
                  return c2.then(function () { return self.removeParticipant(rid, p.__id || p.pid)['catch'](function () {}); });
                }, Promise.resolve());
              }).then(function () { return r.gameId ? self.deleteAnswers(r.gameId).then(function () { return self.deleteGame(r.gameId)['catch'](function () {}); }) : null; })
                .then(function () { return self.deleteRoom(rid)['catch'](function () {}); });
            });
          }, Promise.resolve());
        })['catch'](function () {});
      }
    };
  }

  /* ===================================================================
     5. scoring / ranking
     =================================================================== */
  function pickQuestions(difficulty) {
    var pool = Master.pool(difficulty);
    return shuffled(pool).slice(0, QUESTIONS_PER_GAME);
  }

  /** 1問分の回答行（結果画面用） */
  function questionRows(qIndex, targetId, participants, answers) {
    var rows = participants.map(function (p) {
      var doc = answers[p.pid];
      var a = doc && doc.a ? doc.a[String(qIndex)] : null;
      var sel = a && a.s ? a.s : null;
      var ms = a && typeof a.ms === 'number' ? a.ms : null;
      var state = sel == null ? 'unans' : (sel === targetId ? 'correct' : 'wrong');
      return {
        pid: p.pid, nickname: p.nickname, joinIndex: p.joinIndex || 0,
        sel: sel, ms: ms, state: state, score: state === 'correct' ? 1 : -1
      };
    });
    var order = { correct: 0, wrong: 1, unans: 2 };
    rows.sort(function (a, b) {
      if (order[a.state] !== order[b.state]) return order[a.state] - order[b.state];
      if (a.ms == null && b.ms == null) return a.joinIndex - b.joinIndex;
      if (a.ms == null) return 1;
      if (b.ms == null) return -1;
      return a.ms - b.ms;
    });
    return rows;
  }

  /** ゲーム全体の成績（10問固定・正解+1 / 誤答・無回答 -1） */
  function computeResults(participants, answers, qids) {
    var res = participants.map(function (p) {
      var doc = answers[p.pid];
      var correct = 0, wrong = 0, unans = 0, tsum = 0;
      for (var q = 0; q < qids.length; q++) {
        var a = doc && doc.a ? doc.a[String(q)] : null;
        var sel = a && a.s ? a.s : null;
        if (sel == null) { unans++; continue; }
        if (sel === qids[q]) { correct++; tsum += (typeof a.ms === 'number' ? a.ms : QUESTION_MS); }
        else wrong++;
      }
      return {
        pid: p.pid, nickname: p.nickname, joinIndex: p.joinIndex || 0,
        correctCount: correct, wrongCount: wrong, unansweredCount: unans,
        netScore: correct - (wrong + unans),
        correctTimeSumMs: tsum
      };
    });
    return rankResults(res);
  }

  /** 第1キー: 正解数 DESC / 第2キー: 正解時間合計 ASC / 最後に参加順で安定化 */
  function rankResults(list) {
    // 共有ストア由来のオブジェクトは凍結されているので複製してから順位を書き込む
    var res = list.map(function (r) { return Object.assign({}, r); }).sort(function (a, b) {
      if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
      if (a.correctTimeSumMs !== b.correctTimeSumMs) return a.correctTimeSumMs - b.correctTimeSumMs;
      return a.joinIndex - b.joinIndex;
    });
    res.forEach(function (r, i) { r.rank = i + 1; });
    return res;
  }

  /* ===================================================================
     6. screens
     =================================================================== */
  var UI = {};   // 各画面のDOM参照

  function buildShell() {
    var app = el('div'); app.id = 'app';

    var top = el('div'); top.id = 'topbar';
    var brand = el('div', 'brand');
    brand.appendChild(el('i'));
    brand.appendChild(document.createTextNode('WORLD TAP'));
    var bs = el('small', null, '世界地図クリック対戦');
    brand.appendChild(bs);
    top.appendChild(brand);
    top.appendChild(el('div', 'spacer'));
    UI.topRoom = el('div', 'chip'); UI.topRoom.style.display = 'none';
    UI.topMe = el('div', 'chip'); UI.topMe.style.display = 'none';
    UI.topMode = el('div', 'chip warn'); UI.topMode.style.display = 'none';
    top.appendChild(UI.topRoom); top.appendChild(UI.topMe); top.appendChild(UI.topMode);
    app.appendChild(top);

    UI.rotate = el('div'); UI.rotate.id = 'rotate';
    var rot = el('div', 'rotate-inner');
    rot.appendChild(el('div', 'rotate-icon', '⟲'));
    rot.appendChild(el('div', 'rotate-msg', '横向きにしてください'));
    rot.appendChild(el('div', 'rotate-sub', '世界地図を大きく表示するために、端末を横に回してください'));
    UI.rotate.appendChild(rot);
    app.appendChild(UI.rotate);

    var stage = el('div'); stage.id = 'stage';
    stage.appendChild(buildBoot());
    stage.appendChild(buildLobby());
    stage.appendChild(buildPlay());
    stage.appendChild(buildRank());
    stage.appendChild(buildBoard());
    stage.appendChild(buildMessageScreen());
    app.appendChild(stage);
    document.body.appendChild(app);
  }

  // ---------- BOOT ----------
  function buildBoot() {
    var s = el('section', 'screen'); s.dataset.screen = 'boot';
    var box = el('div', 'boot');
    var inner = el('div', 'boot-inner');

    var hero = el('div', 'boot-hero');
    var h1 = el('h1', null, 'WORLD TAP');
    hero.appendChild(h1);
    hero.appendChild(el('p', 'jp', '世界地図クリック対戦クイズ'));
    hero.appendChild(el('p', 'sub', '10秒で世界地図をクリック。全10問。最大20人。'));
    inner.appendChild(hero);

    var cols = el('div', 'boot-cols');

    // 作る
    var c1 = el('div', 'boot-col card');
    c1.appendChild(el('h2', null, 'ルームを作る'));
    c1.appendChild(el('p', 'hint', 'あなたがホストになります。作成後の参加URLを仲間に共有できます。ホストも一緒にプレイできます。'));
    c1.appendChild(el('div', 'label', 'ニックネーム'));
    UI.bootHostNick = el('input', 'field');
    UI.bootHostNick.type = 'text'; UI.bootHostNick.maxLength = 40; UI.bootHostNick.placeholder = '例：地理王';
    UI.bootHostNick.autocomplete = 'nickname';
    UI.bootHostNick.autocorrect = 'off'; UI.bootHostNick.spellcheck = false;
    c1.appendChild(UI.bootHostNick);
    UI.bootCreateErr = el('div', 'err');
    c1.appendChild(UI.bootCreateErr);
    UI.bootCreate = el('button', 'btn primary big', 'ルームを作る');
    c1.appendChild(UI.bootCreate);
    cols.appendChild(c1);

    // 参加
    var c2 = el('div', 'boot-col card');
    c2.appendChild(el('h2', null, 'ルームに参加'));
    c2.appendChild(el('p', 'hint', '共有URLを開くか、共有されたルームコード（4文字）を入力してください。'));
    c2.appendChild(el('div', 'label', 'ルームコード'));
    UI.bootCode = el('input', 'field code');
    UI.bootCode.type = 'text'; UI.bootCode.maxLength = 4; UI.bootCode.placeholder = 'ABCD';
    UI.bootCode.setAttribute('inputmode', 'latin');
    UI.bootCode.setAttribute('autocapitalize', 'characters');
    UI.bootCode.setAttribute('autocomplete', 'off');
    UI.bootCode.setAttribute('autocorrect', 'off');
    UI.bootCode.spellcheck = false;
    c2.appendChild(UI.bootCode);
    c2.appendChild(el('div', 'label', 'ニックネーム'));
    UI.bootNick = el('input', 'field');
    UI.bootNick.type = 'text'; UI.bootNick.maxLength = 40; UI.bootNick.placeholder = '例：ねこ123';
    UI.bootNick.autocomplete = 'nickname';
    UI.bootNick.autocorrect = 'off'; UI.bootNick.spellcheck = false;
    c2.appendChild(UI.bootNick);
    UI.bootJoinErr = el('div', 'err');
    c2.appendChild(UI.bootJoinErr);
    UI.bootJoin = el('button', 'btn big', '参加する');
    c2.appendChild(UI.bootJoin);
    cols.appendChild(c2);

    UI.bootCols = cols;
    inner.appendChild(cols);

    var foot = el('div', 'hint');
    foot.style.textAlign = 'center';
    UI.bootBoard = el('button', 'btn ghost', '通算ランキングを見る');
    foot.appendChild(UI.bootBoard);
    inner.appendChild(foot);

    box.appendChild(inner);
    s.appendChild(box);
    return s;
  }

  // ---------- LOBBY ----------
  function buildLobby() {
    var s = el('section', 'screen'); s.dataset.screen = 'lobby';
    var wrap = el('div', 'lobby');

    var left = el('div', 'lobby-left');
    var rc = el('div', 'card roomcode');
    rc.appendChild(el('div', 'label', 'ルームコード'));
    UI.lbCode = el('div', 'code', '----');
    rc.appendChild(UI.lbCode);
    UI.lbShareHint = el('div', 'hint', 'このコードを仲間に伝えてください');
    rc.appendChild(UI.lbShareHint);
    var sr = el('div', 'share-row');
    UI.lbUrl = el('input', 'field');
    UI.lbUrl.readOnly = true;
    sr.appendChild(UI.lbUrl);
    UI.lbCopy = el('button', 'btn', 'コピー');
    sr.appendChild(UI.lbCopy);
    rc.appendChild(sr);
    UI.lbRoomCard = rc;
    left.appendChild(rc);

    var dc = el('div', 'card');
    dc.style.padding = '18px';
    var dh = el('div', 'label', '難易度');
    dc.appendChild(dh);
    UI.lbDiffNote = el('div', 'hint');
    UI.lbDiffNote.style.margin = '6px 0 10px';
    dc.appendChild(UI.lbDiffNote);
    UI.lbDiffs = el('div', 'difficulty');
    Master.DIFFS.forEach(function (d) {
      var b = el('button', 'diff-opt');
      b.setAttribute('role', 'radio');
      b.dataset.diff = d.key;
      b.appendChild(el('span', 'dot'));
      var mid = el('span');
      mid.appendChild(el('span', 'nm', d.label));
      mid.appendChild(el('span', 'ds', d.desc));
      b.appendChild(mid);
      b.appendChild(el('span', 'ct', d.count + '対象'));
      UI.lbDiffs.appendChild(b);
    });
    dc.appendChild(UI.lbDiffs);
    left.appendChild(dc);

    UI.lbAction = el('div');
    UI.lbAction.style.display = 'grid';
    UI.lbAction.style.gap = '10px';
    UI.lbStart = el('button', 'btn host big', 'ゲーム開始（全10問）');
    UI.lbWait = el('div', 'wait-note', 'ホストがゲームを開始するのを待っています…');
    UI.lbLeave = el('button', 'btn ghost', 'ルームを抜ける');
    UI.lbAction.appendChild(UI.lbStart);
    UI.lbAction.appendChild(UI.lbWait);
    UI.lbAction.appendChild(UI.lbLeave);
    left.appendChild(UI.lbAction);
    wrap.appendChild(left);

    var right = el('div', 'lobby-right');
    var ros = el('div', 'card roster');
    var rh = el('div', 'roster-head');
    rh.appendChild(el('h2', null, '参加者'));
    UI.lbCount = el('div', 'cnt');
    rh.appendChild(UI.lbCount);
    ros.appendChild(rh);
    UI.lbRoster = el('div', 'roster-grid');
    ros.appendChild(UI.lbRoster);
    right.appendChild(ros);

    var tips = el('div', 'card');
    tips.style.padding = '14px 18px';
    tips.appendChild(el('div', 'label', '遊びかた'));
    var ul = el('div', 'hint');
    ul.innerHTML = '';
    [
      '出題された国・地域を、10秒以内に世界地図でクリック。',
      '10秒のあいだは何度でも押し直せます。最後に押した場所が回答。',
      '全員が答えても10秒は必ず続きます。',
      '各問の結果画面で「誰がどこを押したか」を全員で確認。ホストが次へ進めます。'
    ].forEach(function (t) {
      var row = el('div', null, '・' + t);
      row.style.margin = '4px 0';
      ul.appendChild(row);
    });
    tips.appendChild(ul);
    right.appendChild(tips);

    wrap.appendChild(right);
    s.appendChild(wrap);
    return s;
  }

  // ---------- PLAY ----------
  function buildPlay() {
    var s = el('section', 'screen'); s.dataset.screen = 'play';
    var play = el('div', 'play');

    var bar = el('div', 'qbar');
    var l = el('div', 'qbar-l');
    var qc = el('div');
    UI.abortBtn = el('button', 'abort', 'ゲームを中断');
    UI.abortBtn.style.display = 'none';
    UI.qCount = el('div', 'qcount');
    qc.appendChild(UI.qCount);
    UI.qDots = el('div', 'qdots');
    for (var i = 0; i < QUESTIONS_PER_GAME; i++) UI.qDots.appendChild(el('i'));
    qc.appendChild(UI.qDots);
    qc.appendChild(UI.abortBtn);
    l.appendChild(qc);
    bar.appendChild(l);

    UI.qName = el('div', 'qname');
    bar.appendChild(UI.qName);

    var r = el('div', 'qbar-r');
    UI.mystat = el('div', 'mystat');
    r.appendChild(UI.mystat);
    UI.timer = el('div', 'timer');
    var tsvg = svgEl('svg', { viewBox: '0 0 74 74' });
    tsvg.appendChild(svgEl('circle', { 'class': 'ring-bg', cx: 37, cy: 37, r: 32, fill: 'none', 'stroke-width': 6 }));
    UI.timerRing = svgEl('circle', { 'class': 'ring-fg', cx: 37, cy: 37, r: 32, fill: 'none', 'stroke-width': 6 });
    tsvg.appendChild(UI.timerRing);
    UI.timer.appendChild(tsvg);
    UI.timerVal = el('div', 'val', '10');
    UI.timer.appendChild(UI.timerVal);
    UI.timer.appendChild(el('div', 'cap', 'SECONDS'));
    r.appendChild(UI.timer);
    bar.appendChild(r);
    play.appendChild(bar);

    UI.arena = el('div', 'arena');
    UI.mapWrap = el('div', 'map-wrap');
    UI.legend = el('div', 'legend');
    [
      ['correct', '正解の国・地域'],
      ['selfcorrect', 'あなたが正解'],
      ['selfwrong', 'あなたの誤答'],
      ['otherswrong', 'みんなの誤答']
    ].forEach(function (p) {
      var lg = el('div', 'lg');
      lg.appendChild(el('span', 'sw ' + p[0]));
      lg.appendChild(document.createTextNode(p[1]));
      UI.legend.appendChild(lg);
    });
    UI.legend.style.display = 'none';
    UI.mapTip = el('div', 'map-tip');
    UI.detail = el('div', 'detail card');
    var dh2 = el('div', 'detail-head');
    UI.detailName = el('div', 'nm');
    dh2.appendChild(UI.detailName);
    UI.detailCount = el('div', 'label');
    dh2.appendChild(UI.detailCount);
    var dx = el('button', 'x', '×');
    dx.setAttribute('aria-label', '閉じる');
    dx.addEventListener('click', function () { UI.detail.classList.remove('on'); });
    dh2.appendChild(dx);
    UI.detail.appendChild(dh2);
    UI.detailBody = el('div', 'detail-body');
    UI.detail.appendChild(UI.detailBody);

    UI.overlay = el('div', 'overlay');
    UI.overlayBig = el('div', 'big');
    UI.overlayMsg = el('div', 'msg');
    var ob = el('div');
    ob.appendChild(UI.overlayBig);
    ob.appendChild(UI.overlayMsg);
    UI.overlay.appendChild(ob);

    UI.zoomBox = el('div', 'zoomctl');
    UI.zoomIn = el('button', 'zbtn', '＋');
    UI.zoomIn.title = '拡大';
    UI.zoomOut = el('button', 'zbtn', '−');
    UI.zoomOut.title = '縮小';
    UI.zoomReset = el('button', 'zbtn wide', '全体');
    UI.zoomReset.title = '世界全体に戻す';
    UI.sideToggle = el('button', 'zbtn wide sidetoggle', '一覧');
    UI.sideToggle.title = '結果一覧の表示を切り替える';
    UI.zoomBox.appendChild(UI.zoomIn);
    UI.zoomBox.appendChild(UI.zoomOut);
    UI.zoomBox.appendChild(UI.zoomReset);
    UI.zoomBox.appendChild(UI.sideToggle);
    UI.fullscreenBtn = el('button', 'fullscreen-toggle');
    UI.fullscreenBtn.type = 'button';
    UI.fullscreenBtn.setAttribute('aria-label', '全画面表示');
    UI.fullscreenBtn.title = '全画面表示';
    UI.fullscreenBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"></path></svg>';
    UI.zoomHint = el('div', 'zoomhint', 'ホイールで拡大・ドラッグで移動');

    UI.drain = el('div', 'drain');
    UI.drainFill = el('i');
    UI.drain.appendChild(UI.drainFill);
    UI.ghost = el('div', 'tickghost');
    UI.mapWrap.appendChild(UI.zoomBox);
    UI.mapWrap.appendChild(UI.fullscreenBtn);
    UI.mapWrap.appendChild(UI.zoomHint);
    UI.mapWrap.appendChild(UI.drain);
    UI.mapWrap.appendChild(UI.ghost);
    UI.mapWrap.appendChild(UI.legend);
    UI.mapWrap.appendChild(UI.mapTip);
    UI.mapWrap.appendChild(UI.detail);
    UI.mapWrap.appendChild(UI.overlay);
    UI.arena.appendChild(UI.mapWrap);

    UI.sideWrap = el('div', 'side-wrap');
    var side = el('div', 'side');
    UI.sideTitle = el('h3');
    side.appendChild(UI.sideTitle);
    UI.sideSummary = el('div', 'hint');
    side.appendChild(UI.sideSummary);
    UI.sideList = el('div', 'res-list');
    side.appendChild(UI.sideList);
    UI.sideFoot = el('div', 'side-foot');
    UI.nextBtn = el('button', 'btn host big', '次の問題へ');
    UI.sideWait = el('div', 'wait-note', 'ホストが次に進むのを待っています…');
    UI.sideFoot.appendChild(UI.nextBtn);
    UI.sideFoot.appendChild(UI.sideWait);
    side.appendChild(UI.sideFoot);
    UI.sideWrap.appendChild(side);
    UI.arena.appendChild(UI.sideWrap);

    play.appendChild(UI.arena);
    s.appendChild(play);
    return s;
  }

  // ---------- GAME RANKING ----------
  function buildRank() {
    var s = el('section', 'screen'); s.dataset.screen = 'rank';
    var wrap = el('div', 'rank');
    UI.fx = el('canvas'); UI.fx.id = 'fx';
    wrap.appendChild(UI.fx);

    var head = el('div', 'rank-head');
    head.appendChild(el('h2', null, 'GAME RESULT'));
    UI.rankSub = el('div', 'sub');
    head.appendChild(UI.rankSub);
    wrap.appendChild(head);

    var area = el('div', 'stack-area');
    UI.stack = el('div', 'stack');
    area.appendChild(UI.stack);
    wrap.appendChild(area);

    var foot = el('div', 'rank-foot');
    UI.rankHint = el('div', 'tap-hint');
    UI.rankHint.appendChild(document.createTextNode('クリックして次の順位を発表'));
    var kbd = el('kbd', null, 'SPACE');
    UI.rankHint.appendChild(kbd);
    foot.appendChild(UI.rankHint);
    UI.rankNext = el('button', 'btn host big', '通算ランキングへ');
    UI.rankNext.style.display = 'none';
    foot.appendChild(UI.rankNext);
    UI.rankWait = el('div', 'wait-note', 'ホストが進めるのを待っています…');
    UI.rankWait.style.display = 'none';
    foot.appendChild(UI.rankWait);
    wrap.appendChild(foot);

    s.appendChild(wrap);
    return s;
  }

  // ---------- ALL-TIME BOARD ----------
  function buildBoard() {
    var s = el('section', 'screen'); s.dataset.screen = 'board';
    var wrap = el('div', 'board');

    var head = el('div', 'board-head');
    var t = el('div', 'board-title');
    t.appendChild(el('h2', null, '通算ランキング'));
    t.appendChild(el('div', 'note', 'このアプリで行われた全ルーム・全ゲームの記録。1ゲーム＝1記録。正解数が多い順、同数ならTIMEが短い順。'));
    head.appendChild(t);
    UI.boardTabs = el('div', 'tabs');
    [['all', 'ALL'], ['easy', '初級'], ['medium', '中級'], ['hard', '上級'], ['special', '特別問題セット']].forEach(function (x) {
      var b = el('button', 'tab', x[1]);
      b.dataset.filter = x[0];
      b.setAttribute('aria-selected', x[0] === 'all' ? 'true' : 'false');
      UI.boardTabs.appendChild(b);
    });
    head.appendChild(UI.boardTabs);
    wrap.appendChild(head);

    var sc = el('div', 'board-scroll');
    UI.boardList = el('div', 'board-list');
    sc.appendChild(UI.boardList);
    wrap.appendChild(sc);

    UI.boardFoot = el('div', 'board-foot');
    UI.boardAgain = el('button', 'btn host big', 'もう一度遊ぶ');
    UI.boardWait = el('div', 'wait-note', 'ホストが次のゲームを開始するのを待っています…');
    UI.boardBack = el('button', 'btn ghost', 'タイトルへ戻る');
    UI.boardFoot.appendChild(UI.boardAgain);
    UI.boardFoot.appendChild(UI.boardWait);
    UI.boardFoot.appendChild(UI.boardBack);
    wrap.appendChild(UI.boardFoot);

    s.appendChild(wrap);
    return s;
  }

  // ---------- メッセージ画面 ----------
  function buildMessageScreen() {
    var s = el('section', 'screen'); s.dataset.screen = 'message';
    var box = el('div', 'center-box');
    var card = el('div', 'card msg-card');
    UI.msgTitle = el('h2');
    UI.msgBody = el('div', 'hint');
    UI.msgBtn = el('button', 'btn primary', 'タイトルへ');
    card.appendChild(UI.msgTitle);
    card.appendChild(UI.msgBody);
    card.appendChild(UI.msgBtn);
    box.appendChild(card);
    s.appendChild(box);
    return s;
  }

  /* ===================================================================
     7. app（フェーズ状態機械）
     =================================================================== */
  var S = {
    store: null,
    ready: false,
    roomId: null,
    room: null,
    participants: [],
    game: null,
    answers: {},           // pid -> {pid, nickname, a:{q:{s,ms}}}
    leaderboard: { easy: [], medium: [], hard: [], special: [] },
    me: null,              // {pid, nickname}
    hostToken: null,
    isHost: false,
    hostRecoveryBusy: false,
    leaving: false,
    unloadSent: false,
    lastGhostSweep: 0,
    knownRev: -1,
    clockOffset: 0,        // ホスト時計 - 自分の時計（ms）
    offsetSamples: [],
    q: null,               // {index, targetId, t0, tEnd, sel, ms, finalized}
    myAnswers: {},         // {q: {s, ms}}
    resultViewIndex: -1,
    screen: 'boot',
    reveal: 0,
    revealDone: false,
    lastRevealAt: 0,
    boardFilter: 'all',
    freshEntryIds: {},
    unsub: { room: null, parts: null, game: null, answers: null, lb: [] },
    localPhase: null,      // 'BLOCKED' 等の端末固有状態
    writeChain: Promise.resolve(),
    answerWrites: { busy: false, pending: {} },
    detailEid: null
  };

  var worldMap = null;

  /* ---- 時刻同期 ---- */
  function hostNow() { return nowMs() + S.clockOffset; }
  function sampleOffset(hostStamp) {
    if (typeof hostStamp !== 'number') return;
    var cand = hostStamp - nowMs();      // 伝送遅延ぶんホスト時計を過小評価する（＝回答時間が短くならない安全側）
    S.offsetSamples.push(cand);
    if (S.offsetSamples.length > 12) S.offsetSamples.shift();
    S.clockOffset = Math.max.apply(null, S.offsetSamples);
  }

  /* ---- フェーズ ---- */
  function effectivePhase() {
    if (!S.room) return null;
    var p = S.room.phase;
    // 締切を過ぎたら、ホストの書き込みを待たずに各クライアントで結果表示へ移る
    // （締切時刻は共有済みなので全員同じ瞬間に切り替わる）
    if (p === 'QUESTION' && S.room.deadlineAt && hostNow() >= S.room.deadlineAt + RESULT_GRACE_MS) return 'QRESULT';
    return p;
  }
  function screenFor() {
    if (S.localPhase) return 'message';
    if (!S.roomId || !S.me) return 'boot';
    if (!S.room) return 'message';
    var p = effectivePhase();
    if (p === 'LOBBY') return 'lobby';
    if (p === 'QUESTION' || p === 'QRESULT') return 'play';
    if (p === 'GAME_RANKING') return 'rank';
    if (p === 'ALLTIME') return 'board';
    return 'message';
  }

  function showScreen(name) {
    $$('.screen').forEach(function (s) { s.classList.toggle('active', s.dataset.screen === name); });
    S.screen = name;
  }

  /* ---- 書き込みの直列化（順序逆転で古い回答が最終回答を上書きしないように） ---- */
  function serial(fn) {
    S.writeChain = S.writeChain.then(fn, fn)['catch'](function (e) { console.warn('[store]', e); });
    return S.writeChain;
  }

  /* 回答の通信を参加者・ゲームごとに1本へ絞る。
     画面上の最後のタップを即時表示し、保存待ちで次の操作を止めない。
     途中保存が通信中に重なった場合は最新スナップショットだけを後送する。 */
  function flushAnswerWrites() {
    var sync = S.answerWrites;
    if (sync.busy) return;
    var keys = Object.keys(sync.pending);
    if (!keys.length) return;
    var key = keys[0];
    var item = sync.pending[key];
    delete sync.pending[key];
    sync.busy = true;
    Promise.resolve().then(function () {
      return S.store.saveAnswer(item.gid, item.pid, item.payload);
    }).then(function () {}, function (e) {
      console.warn('[answer sync]', e);
    }).then(function () {
      sync.busy = false;
      flushAnswerWrites();
    });
  }

  function clearPendingAnswerWrites() {
    S.answerWrites.pending = {};
  }

  /* ---- 参加・作成 ---- */
  // 参加者ID / ホストトークンはタブの sessionStorage を優先し、localStorage を控えに使う。
  // 明示的な参加URLでリロードしたときだけ同じ参加者として復帰できる。
  // 開発モードでは同一ブラウザの別タブを別プレイヤーとして扱える。
  function readIdent(key) {
    try { var v = sessionStorage.getItem(key); if (v) return v; } catch (e) {}
    if (S.store && S.store.mode === 'local') return null;
    if (DEV_SEAT) return null;   // 検証用: 同じブラウザの別タブを別プレイヤーとして扱う
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeIdent(key, val) {
    try { sessionStorage.setItem(key, val); } catch (e) {}
    try { localStorage.setItem(key, val); } catch (e) {}
  }
  function clearIdent(key) {
    try { sessionStorage.removeItem(key); } catch (e) {}
    try { localStorage.removeItem(key); } catch (e) {}
  }
  function persistMe(roomId, me) {
    writeIdent('wq.me.' + roomId, JSON.stringify(me));
    try { localStorage.setItem('wq.nick', me.nickname); } catch (e) {}
  }
  function loadMe(roomId) {
    var s = readIdent('wq.me.' + roomId);
    try { return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  function persistHostToken(roomId, tok) { writeIdent('wq.host.' + roomId, tok); }
  function loadHostToken(roomId) { return readIdent('wq.host.' + roomId); }

  function validNick(raw) {
    var v = Array.from(String(raw || '')).filter(function (ch) { var c = ch.charCodeAt(0); return c >= 32 && c !== 127; }).join('').trim();
    if (!v) return { ok: false, msg: 'ニックネームを入力してください' };
    var n = nickLength(v);
    if (n > 20) return { ok: false, msg: 'ニックネームは20文字までです' };
    return { ok: true, value: v };
  }

  function normalizeRoomCode(raw) {
    var v = String(raw || '');
    try { v = v.normalize('NFKC'); } catch (e) {}
    return v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  }

  function createRoom(nickname) {
    var code = randCode(4);
    var token = randId(16);
    var pid = randId(12);
    return S.store.getRoom(code).then(function (existing) {
      if (existing) return createRoom(nickname);   // 衝突したら引き直し
      var room = {
        roomId: code,
        hostPid: pid,
        hostHash: hashToken(token),
        hostEpoch: 1,
        phase: 'LOBBY',
        difficulty: 'medium',
        gameId: null,
        qIndex: 0,
        questionStartsAt: null,
        deadlineAt: null,
        phaseRev: 1,
        gameSeq: 0,
        createdAt: nowMs(),
        updatedAt: nowMs(),
        lastActiveAt: nowMs()
      };
      return S.store.createRoom(room).then(function () {
        persistHostToken(code, token);
        var me = { pid: pid, nickname: nickname };
        persistMe(code, me);
        return S.store.putParticipant(code, {
          pid: pid, nickname: nickname, joinedAt: nowMs(), joinIndex: 0, host: true, lastSeen: nowMs()
        });
      }).then(function () {
        S.store.cleanupStaleRooms();
        enterRoom(code);
        // 作成直後に参加URLのコピーを試みる。ブラウザがユーザー操作の
        // 継続を認めない場合でも、ロビーのボタンから確実に再試行できる。
        setTimeout(function () { copyRoomLink(); }, 0);
      });
    });
  }

  /** 進行中のゲームを畳んでロビーへ戻す。 */
  function resetRoomToLobby(code, room) {
    var oldGid = room && room.gameId;
    return S.store.updateRoom(code, {
      phase: 'LOBBY', gameId: null, qIndex: 0, questionStartsAt: null, deadlineAt: null,
      phaseRev: (room && room.phaseRev || 0) + 1, updatedAt: nowMs(), lastActiveAt: nowMs()
    }).then(function () {
      if (!oldGid) return null;
      return S.store.deleteAnswers(oldGid).then(function () {
        return S.store.deleteGame(oldGid)['catch'](function () {});
      });
    })['catch'](function () {});
  }

  /** タブを閉じたまま戻ってこない参加者を名簿から外す */
  function pruneGhosts(code, participants) {
    var ghosts = participants.filter(isGhost);
    if (!ghosts.length) return Promise.resolve(participants);
    return ghosts.reduce(function (chain, p) {
      return chain.then(function () { return S.store.removeParticipant(code, p.pid)['catch'](function () {}); });
    }, Promise.resolve()).then(function () {
      return participants.filter(function (p) { return !isGhost(p); });
    });
  }

  function hostParticipant(room, participants) {
    if (room && room.hostPid) {
      return participants.filter(function (x) { return x.pid === room.hostPid; })[0] || null;
    }
    return participants.filter(function (x) { return x.host; })[0] || null;
  }

  function hasActiveHost(room, participants) {
    var p = hostParticipant(room, participants || []);
    return !!(p && isActive(p));
  }

  function hostCandidate(participants) {
    return participants.filter(isActive).slice().sort(function (a, b) {
      return (a.joinIndex || 0) - (b.joinIndex || 0) || String(a.pid).localeCompare(String(b.pid));
    })[0] || null;
  }

  function abandonedRoomPatch(room) {
    var t = nowMs();
    return {
      hostPid: null, hostHash: null, hostEpoch: (room.hostEpoch || 0) + 1,
      phase: 'LOBBY', gameId: null, qIndex: 0, questionStartsAt: null, deadlineAt: null,
      phaseRev: (room.phaseRev || 0) + 1, updatedAt: t, lastActiveAt: t, hostGoneAt: t
    };
  }

  function discardGameData(gid) {
    if (!gid) return Promise.resolve();
    return S.store.deleteAnswers(gid).then(function () {
      return S.store.deleteGame(gid)['catch'](function () {});
    });
  }

  /** ホスト不在を検知した全クライアントが同じルールで部屋を救出する。 */
  function recoverHostIfNeeded() {
    if (S.hostRecoveryBusy || S.leaving || !S.roomId || !S.room || !S.me) return Promise.resolve(false);
    if (hasActiveHost(S.room, S.participants)) return Promise.resolve(false);
    if (!S.participants.filter(isActive).length) return Promise.resolve(false);

    var rid = S.roomId;
    S.hostRecoveryBusy = true;
    return S.store.lockRoom(rid, S.me.pid + ':host-recovery', 10000).then(function (lock) {
      if (!lock || lock.acquired === false) return false;
      return Promise.all([S.store.getRoom(rid), S.store.getParticipants(rid)]).then(function (pair) {
        var room = pair[0], participants = pair[1] || [];
        if (!room || hasActiveHost(room, participants)) return false;

        var candidate = hostCandidate(participants);
        var oldGid = room.gameId;
        var patch = abandonedRoomPatch(room);
        var newToken = null;
        if (candidate && S.me && candidate.pid === S.me.pid) {
          newToken = randId(16);
          patch.hostPid = S.me.pid;
          patch.hostHash = hashToken(newToken);
        }
        return S.store.updateRoom(rid, patch).then(function () {
          if (!candidate || candidate.pid !== S.me.pid) return null;
          persistHostToken(rid, newToken);
          S.hostToken = newToken;
          S.isHost = true;
          return S.store.putParticipant(rid, {
            pid: S.me.pid, nickname: S.me.nickname, joinedAt: candidate.joinedAt || nowMs(),
            joinIndex: candidate.joinIndex || 0, host: true, lastSeen: nowMs()
          });
        }).then(function () {
          return discardGameData(oldGid);
        }).then(function () { return true; });
      });
    })['catch'](function (e) {
      console.warn('[host-recovery]', e);
      return false;
    }).then(function (result) {
      S.hostRecoveryBusy = false;
      render();
      return result;
    });
  }

  /** 新規参加・明示URLからの復帰前に、死んだホストのゲームを畳む。 */
  function prepareRoomForJoin(code, initialRoom, initialParticipants) {
    if (hasActiveHost(initialRoom, initialParticipants)) {
      return Promise.resolve(initialRoom);
    }
    return S.store.lockRoom(code, 'join-recovery:' + randId(8), 10000).then(function (lock) {
      if (!lock || lock.acquired === false) throw new Error('ルームの状態を確認できません。もう一度お試しください');
      return Promise.all([S.store.getRoom(code), S.store.getParticipants(code)]).then(function (pair) {
        var room = pair[0], participants = pair[1] || [];
        if (!room) throw new Error('ルームが見つかりません');
        if (hasActiveHost(room, participants)) return room;
        var oldGid = room.gameId;
        return S.store.updateRoom(code, abandonedRoomPatch(room)).then(function () {
          return discardGameData(oldGid);
        }).then(function () { return S.store.getRoom(code); });
      });
    });
  }

  function joinRoom(code, nickname) {
    code = normalizeRoomCode(code);
    if (!/^[A-Z0-9]{4}$/.test(code)) return Promise.reject(new Error('ルームコードは4文字です'));
    return S.store.getRoom(code).then(function (room) {
      if (!room) throw new Error('ルームが見つかりません');
      var stored = loadMe(code);
      return S.store.getParticipants(code).then(function (ps) {
        var mine = stored ? ps.filter(function (p) { return p.pid === stored.pid; })[0] : null;
        return prepareRoomForJoin(code, room, ps).then(function () {
          if (mine) { enterRoom(code); return; }   // URLを明示した復帰だけ許可する
          return S.store.getRoom(code).then(function (room2) {
            if (!room2) throw new Error('ルームが見つかりません');
            if (room2.phase !== 'LOBBY') throw new Error('現在ゲーム中です。次のゲームまでお待ちください');
            var pid = randId(12);
            return S.store.lockRoom(code, pid, 5000).then(function (lock) {
              if (!lock || lock.acquired === false) throw new Error('参加処理が混み合っています。もう一度お試しください');
              return S.store.getParticipants(code);
            }).then(function (ps2) {
              if (ps2.length >= MAX_PLAYERS) throw new Error('このルームは' + MAX_PLAYERS + '人で満員です');
              if (ps2.filter(function (p) { return p.nickname === nickname; }).length) {
                throw new Error('同じニックネームの人がすでにいます。別の名前にしてください');
              }
              var idx = ps2.reduce(function (m, p) { return Math.max(m, p.joinIndex || 0); }, 0) + 1;
              var me = { pid: pid, nickname: nickname };
              persistMe(code, me);
              return S.store.putParticipant(code, {
                pid: pid, nickname: nickname, joinedAt: nowMs(), joinIndex: idx, host: false, lastSeen: nowMs()
              });
            }).then(function () { enterRoom(code); });
          });
        });
      });
    });
  }

  function enterRoom(code) {
    teardownRoom();
    S.roomId = code;
    S.me = loadMe(code);
    S.hostToken = loadHostToken(code);
    S.localPhase = null;
    S.knownRev = -1;
    S.offsetSamples = [];
    S.clockOffset = 0;
    S.myAnswers = {};
    clearPendingAnswerWrites();
    S.leaving = false;
    S.unloadSent = false;
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('room', code);
      window.history.replaceState({}, '', u.toString());
    } catch (e) { /* iframe 内で失敗しても致命的ではない */ }

    S.unsub.room = S.store.watchRoom(code, onRoom, onStoreError);
    S.unsub.parts = S.store.watchParticipants(code, function (rows) {
      S.participants = rows.slice().sort(function (a, b) { return (a.joinIndex || 0) - (b.joinIndex || 0); });
      render();
      recoverHostIfNeeded();
    }, onStoreError);
    watchLeaderboards();
    startHeartbeat();
    render();
  }

  /* 参加者の生存通知。これが途切れた人は離席扱いになり、
     全員が離席した部屋は次の参加者が自動でロビーへ戻す。 */
  function startHeartbeat() {
    stopHeartbeat();
    var beat = function () {
      if (!S.roomId || !S.me) return;
      S.store.touchParticipant(S.roomId, S.me.pid)['catch'](function () {
        // ドキュメントが消えていた場合は作り直す（掃除とすれ違ったとき）
        if (!S.roomId || !S.me) return;
        var mine = S.participants.filter(function (p) { return p.pid === S.me.pid; })[0];
        S.store.putParticipant(S.roomId, {
          pid: S.me.pid, nickname: S.me.nickname, joinedAt: (mine && mine.joinedAt) || nowMs(),
          joinIndex: (mine && mine.joinIndex) || 0, host: !!S.isHost, lastSeen: nowMs()
        })['catch'](function () {});
      });
      if (nowMs() - S.lastGhostSweep > 30000) {
        S.lastGhostSweep = nowMs();
        S.store.getParticipants(S.roomId).then(function (rows) {
          return pruneGhosts(S.roomId, rows);
        })['catch'](function () {});
      }
    };
    beat();
    S.hb = setInterval(beat, HEARTBEAT_MS);
  }
  function stopHeartbeat() {
    if (S.hb) { clearInterval(S.hb); S.hb = null; }
  }

  function clearRoomUrl() {
    try {
      var u = new URL(window.location.href);
      u.searchParams['delete']('room');
      window.history.replaceState({}, '', u.toString());
    } catch (e) {}
  }

  function finishLeavingRoom(rid) {
    clearIdent('wq.me.' + rid);
    clearIdent('wq.host.' + rid);
    clearIdent('wq.lastRoom');
    teardownRoom();
    S.roomId = null; S.me = null; S.hostToken = null; S.isHost = false;
    S.leaving = false;
    clearRoomUrl();
    render();
  }

  function leaveCurrentRoom() {
    if (!S.roomId || !S.me || S.leaving) return Promise.resolve();
    var rid = S.roomId, pid = S.me.pid, wasHost = S.isHost;
    var hostHash = wasHost && S.room ? S.room.hostHash : null;
    var currentRoom = S.room;
    S.leaving = true;
    S.unloadSent = true;              // pagehide との二重送信を防ぐ
    stopHeartbeat();

    var fallback = function () {
      var chain = Promise.resolve();       // Artifact / 開発用ストアのフォールバック
      if (wasHost && currentRoom) {
        var oldGid = currentRoom.gameId;
        chain = S.store.updateRoom(rid, abandonedRoomPatch(currentRoom))
          .then(function () { return discardGameData(oldGid); });
      }
      return chain.then(function () { return S.store.removeParticipant(rid, pid); });
    };
    return S.store.leaveRoom(rid, pid, hostHash).then(function (result) {
      return result !== null ? result : fallback(); // HTTP版はホスト解放まで原子的に処理する
    })['catch'](function (e) {
      console.warn('[leave]', e);
      return fallback()['catch'](function () {});
    }).then(function () {
      finishLeavingRoom(rid);
    });
  }

  /** ブラウザ終了時も、対応するHTTPバックエンドなら即時退出を試みる。 */
  function sendLeaveBeacon() {
    if (S.unloadSent || S.leaving || !S.roomId || !S.me || !S.store || !S.store.raw
      || typeof S.store.raw.leaveRoom !== 'function') return;
    S.unloadSent = true;
    var body = JSON.stringify({
      roomId: S.roomId,
      pid: S.me.pid,
      hostHash: S.isHost && S.room ? S.room.hostHash : null
    });
    try {
      var blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon && navigator.sendBeacon('/api/leave', blob)) return;
    } catch (e) {}
    try {
      fetch('/api/leave', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true
      });
    } catch (e) {}
  }

  function teardownRoom() {
    stopHeartbeat();
    clearPendingAnswerWrites();
    ['room', 'parts', 'game', 'answers'].forEach(function (k) {
      if (S.unsub[k]) { try { S.unsub[k](); } catch (e) {} S.unsub[k] = null; }
    });
    S.room = null; S.game = null; S.answers = {}; S.participants = []; S.q = null;
    S.lastGhostSweep = 0;
  }

  function watchLeaderboards() {
    if (S.unsub.lb.length) return;
    ['easy', 'medium', 'hard', 'special'].forEach(function (d) {
      S.unsub.lb.push(S.store.watchLeaderboard(d, function (doc) {
        S.leaderboard[d] = (doc && doc.entries) || [];
        if (S.screen === 'board') renderBoard();
      }, function () {}));
    });
  }

  function onStoreError(e) {
    console.warn('[sync]', e && e.code, e && e.message);
    if (e && (e.code === 'revoked' || e.code === 'not_granted')) {
      showMessage('接続できません', 'このアーティファクトの共有ストレージにアクセスできませんでした。ページを再読み込みしてください。');
    }
  }

  function onRoom(room) {
    if (!room) {
      if (S.roomId) showMessage('ルームが見つかりません', 'ルームが終了したか、削除された可能性があります。');
      return;
    }
    if (typeof room.phaseRev === 'number' && room.phaseRev < S.knownRev) return;  // 遅れて届いた古い状態は捨てる
    S.knownRev = room.phaseRev || 0;
    var prev = S.room;
    S.room = room;
    S.isHost = !!(
      S.hostToken && room.hostHash && hashToken(S.hostToken) === room.hostHash
      && (!room.hostPid || !S.me || room.hostPid === S.me.pid)
    );
    sampleOffset(room.updatedAt);

    if (room.gameId && (!prev || prev.gameId !== room.gameId)) {
      if (S.unsub.game) { S.unsub.game(); S.unsub.game = null; }
      if (S.unsub.answers) { S.unsub.answers(); S.unsub.answers = null; }
      S.game = null; S.answers = {}; S.myAnswers = {};
      S.reveal = 0; S.revealDone = false;
      S.unsub.game = S.store.watchGame(room.gameId, function (g) { S.game = g; render(); }, onStoreError);
      S.unsub.answers = S.store.watchAnswers(room.gameId, function (rows) {
        var m = {};
        rows.forEach(function (r) { m[r.pid || r.__id] = r; });
        S.answers = m;
        // リロード復帰時は、自端末に無い自分の回答を共有ストアから引き継ぐ（#55）
        var mine = S.me ? m[S.me.pid] : null;
        if (mine && mine.a) {
          Object.keys(mine.a).forEach(function (k) {
            if (!(k in S.myAnswers)) S.myAnswers[k] = mine.a[k];
          });
        }
        render();
      }, onStoreError);
    }
    if (!room.gameId && prev && prev.gameId) {
      if (S.unsub.game) { S.unsub.game(); S.unsub.game = null; }
      if (S.unsub.answers) { S.unsub.answers(); S.unsub.answers = null; }
      S.game = null; S.answers = {}; S.myAnswers = {}; S.q = null;
      S.reveal = 0; S.revealDone = false;
    }
    syncQuestion();
    render();
    recoverHostIfNeeded();
  }

  /* ---- 問題タイマー ---- */
  function syncQuestion() {
    var p = S.room && S.room.phase;
    if (p !== 'QUESTION' || !S.game || !S.game.qids) { return; }
    var idx = S.room.qIndex;
    if (S.q && S.q.index === idx && S.q.gameId === S.room.gameId) return;
    var nowC = hostNow(), nowP = performance.now();
    S.q = {
      gameId: S.room.gameId,
      index: idx,
      targetId: S.game.qids[idx],
      t0: nowP + (S.room.questionStartsAt - nowC),
      tEnd: nowP + (S.room.deadlineAt - nowC),
      sel: null, ms: null, finalized: false, lastWrite: 0
    };
    if (S.q.tEnd - S.q.t0 > QUESTION_MS + 2000) S.q.tEnd = S.q.t0 + QUESTION_MS;  // 時計が大きくずれた場合の保険
    worldMap.setSelection(null);
    worldMap.clearResult();
    worldMap.resetView();
    S.resultViewIndex = -1;
    UI.detail.classList.remove('on');
    startTimerLoop();
  }

  // タイマーは requestAnimationFrame ではなくインターバル＋締切タイマーで動かす。
  // タブが非アクティブでも締切処理が確実に走り、10.000秒以降の回答は必ずロックされる。
  var timerInt = null, deadlineTO = null, lastWhole = -1;
  function stopTimerLoop() {
    if (timerInt) { clearInterval(timerInt); timerInt = null; }
    if (deadlineTO) { clearTimeout(deadlineTO); deadlineTO = null; }
  }
  function setGhost(text, hot) {
    UI.ghost.classList.toggle('hot', !!hot);
    UI.ghost.textContent = '';
    if (text != null) UI.ghost.appendChild(el('span', null, String(text)));
  }
  function startTimerLoop() {
    stopTimerLoop();
    lastWhole = -1;
    var C = 2 * Math.PI * 32;
    UI.timerRing.setAttribute('stroke-dasharray', C.toFixed(1));
    UI.drain.style.display = '';
    function tick() {
      if (!S.q || screenFor() !== 'play') { stopTimerLoop(); return; }
      var t = performance.now();
      if (t < S.q.t0) {
        // 開始前のリードイン。全員の開始タイミングを揃えるためのカウント。
        var lead = Math.max(1, Math.ceil((S.q.t0 - t) / 1000));
        UI.overlay.classList.add('on');
        UI.overlayBig.textContent = String(lead);
        UI.overlayMsg.textContent = '第' + (S.q.index + 1) + '問 まもなく開始';
        UI.timerVal.textContent = '10';
        UI.timerRing.setAttribute('stroke-dashoffset', '0');
        UI.timer.className = 'timer';
        UI.drainFill.style.transform = 'scaleX(1)';
        UI.drain.className = 'drain';
        setGhost(null);
        return;
      }
      UI.overlay.classList.remove('on');
      var remain = S.q.tEnd - t;
      if (remain <= 0) {
        UI.timerVal.textContent = '0';
        UI.timerRing.setAttribute('stroke-dashoffset', C.toFixed(1));
        UI.timer.className = 'timer hot';
        UI.drainFill.style.transform = 'scaleX(0)';
        setGhost(null);
        stopTimerLoop();
        finalizeAnswer();
        render();
        return;
      }
      var hot = remain <= 3000, warn = !hot && remain <= 5000;
      UI.timer.className = 'timer' + (hot ? ' hot' : warn ? ' warn' : '');
      UI.drain.className = 'drain' + (hot ? ' hot' : warn ? ' warn' : '');
      UI.drainFill.style.transform = 'scaleX(' + (remain / QUESTION_MS).toFixed(4) + ')';
      var whole = Math.ceil(remain / 1000);
      UI.timerVal.textContent = hot ? (remain / 1000).toFixed(1) : String(whole);
      UI.timerRing.setAttribute('stroke-dashoffset', (C * (1 - remain / QUESTION_MS)).toFixed(1));
      if (whole !== lastWhole) {
        lastWhole = whole;
        // 秒が変わるたびに数字を拍動させ、残り5秒からは地図上に大きく重ねる
        UI.timerVal.classList.remove('beat');
        void UI.timerVal.offsetWidth;
        UI.timerVal.classList.add('beat');
        if (remain <= 5200) setGhost(whole, hot);
      }
    }
    tick();
    timerInt = setInterval(tick, 50);
    deadlineTO = setTimeout(function () {
      if (!S.q || S.q.finalized) return;
      stopTimerLoop();
      finalizeAnswer();
      render();
    }, Math.max(0, S.q.tEnd - performance.now()) + 40);
  }

  function onPickEntity(eid, touchStartedAt) {
    if (!S.q || S.q.finalized) return;
    var t = touchStartedAt == null ? performance.now() : touchStartedAt;
    if (t < S.q.t0 || t >= S.q.tEnd) return;      // 10.000秒以降は回答変更不可
    S.q.sel = eid;
    S.q.ms = Math.round(clamp(t - S.q.t0, 0, QUESTION_MS));
    worldMap.setSelection(eid);
    updateMyStat();
    // 途中経過も保存する（切断時の保全）。ただし書き込みは間引く。
    if (t - S.q.lastWrite > 1200) { S.q.lastWrite = t; writeAnswer(false); }
  }

  function writeAnswer(final) {
    if (!S.q || !S.room || !S.room.gameId || !S.me) return;
    var idx = S.q.index;
    var key = String(idx);
    // リロード復帰などで自端末に選択が無いときは、既存の回答を消さない（#55）
    if (S.q.sel != null) S.myAnswers[key] = { s: S.q.sel, ms: S.q.ms };
    else if (!(key in S.myAnswers)) S.myAnswers[key] = { s: null, ms: null };
    var payload = {
      pid: S.me.pid,
      nickname: S.me.nickname,
      gameId: S.room.gameId,
      a: JSON.parse(JSON.stringify(S.myAnswers)),
      updatedAt: nowMs(),
      finalized: !!final,
      finalizedIndex: final ? idx : (S.q.finalizedIndex || -1)
    };
    var gid = S.room.gameId, pid = S.me.pid;
    // 同じ回答行への連続書き込みは、通信中の1件＋最新の1件に圧縮する。
    // ゲーム切替時に旧ゲームの確定回答を捨てないようキーはgid単位で持つ。
    S.answerWrites.pending[gid + '/' + pid] = { gid: gid, pid: pid, payload: payload };
    flushAnswerWrites();
  }

  function finalizeAnswer() {
    if (!S.q || S.q.finalized) return;
    if (worldMap.flushPendingTap) worldMap.flushPendingTap();
    S.q.finalized = true;
    writeAnswer(true);   // 無回答も記録して結果一覧を安定させる
    worldMap.setSelection(null);
    // ホストは共有状態にも結果フェーズを書き込む（authoritative source）
    if (S.isHost && S.room && S.room.phase === 'QUESTION') {
      setTimeout(function () {
        if (!S.room || S.room.phase !== 'QUESTION') return;
        hostUpdate({ phase: 'QRESULT' });
      }, RESULT_GRACE_MS);
    }
  }

  /* ---- ホスト操作 ---- */
  function hostUpdate(patch) {
    if (!S.isHost || !S.room) return Promise.resolve();
    patch.phaseRev = (S.room.phaseRev || 0) + 1;
    patch.updatedAt = nowMs();
    patch.lastActiveAt = nowMs();
    S.knownRev = patch.phaseRev;
    var rid = S.roomId;
    return serial(function () { return S.store.updateRoom(rid, patch); });
  }

  function hostStartGame() {
    if (!S.isHost || !S.room) return;
    var diff = S.room.difficulty || 'medium';
    var gid = S.roomId + '-' + ((S.room.gameSeq || 0) + 1) + '-' + randId(6);
    var qids = pickQuestions(diff);
    var startsAt = nowMs() + START_LEAD_MS;
    UI.lbStart.disabled = true;
    S.store.createGame({
      gameId: gid, roomId: S.roomId, difficulty: diff, qids: qids,
      startedAt: nowMs(), completedAt: null, status: 'playing', results: null, lbWritten: false
    }).then(function () {
      return hostUpdate({
        phase: 'QUESTION', gameId: gid, qIndex: 0,
        questionStartsAt: startsAt, deadlineAt: startsAt + QUESTION_MS,
        gameSeq: (S.room.gameSeq || 0) + 1
      });
    })['catch'](function (e) { console.warn(e); })
      .then(function () { UI.lbStart.disabled = false; });
  }

  function hostNextQuestion() {
    if (!S.isHost || !S.room || !S.game) return;
    var next = S.room.qIndex + 1;
    if (next >= QUESTIONS_PER_GAME) return;
    var startsAt = nowMs() + START_LEAD_MS;
    hostUpdate({ phase: 'QUESTION', qIndex: next, questionStartsAt: startsAt, deadlineAt: startsAt + QUESTION_MS });
  }

  function hostFinishGame() {
    if (!S.isHost || !S.room || !S.game) return;
    UI.nextBtn.disabled = true;
    var gid = S.room.gameId;
    var diff = S.game.difficulty;
    // 最新の回答を読み直してから確定（購読の取りこぼし対策）
    S.store.listAnswers(gid)['catch'](function () { return []; }).then(function (rows) {
      var ans = {};
      rows.forEach(function (r) { ans[r.pid || r.__id] = r; });
      Object.keys(S.answers).forEach(function (k) { if (!ans[k]) ans[k] = S.answers[k]; });
      if (S.me) ans[S.me.pid] = mergedAnswers()[S.me.pid];
      var results = computeResults(S.participants, ans, S.game.qids);
      var already = S.game.status === 'done' && S.game.results;
      var finalResults = already ? S.game.results : results;
      var chain = already ? Promise.resolve() :
        S.store.updateGame(gid, { results: finalResults, completedAt: nowMs(), status: 'done' });
      return chain.then(function () {
        if (S.game.lbWritten) return null;
        var at = nowMs();
        var entries = finalResults.map(function (r) {
          return {
            i: gid + '_' + r.pid, g: gid, n: r.nickname, d: diff,
            c: r.correctCount, s: r.netScore, t: r.correctTimeSumMs, at: at
          };
        });
        S.freshEntryIds = {};
        entries.forEach(function (e) { S.freshEntryIds[e.i] = 1; });
        return S.store.appendLeaderboard(diff, entries, S.me ? S.me.pid : 'host')
          .then(function () { return S.store.updateGame(gid, { lbWritten: true })['catch'](function () {}); });
      }).then(function () {
        return hostUpdate({ phase: 'GAME_RANKING' });
      }).then(function () {
        return S.store.deleteAnswers(gid);   // 確定後の一時データは削除（容量対策）
      });
    })['catch'](function (e) { console.warn(e); })
      .then(function () { UI.nextBtn.disabled = false; });
  }

  function hostToAllTime() { hostUpdate({ phase: 'ALLTIME' }); }

  function hostPlayAgain() {
    if (!S.isHost || !S.room) return;
    var oldGid = S.room.gameId;
    hostUpdate({
      phase: 'LOBBY', gameId: null, qIndex: 0, questionStartsAt: null, deadlineAt: null
    }).then(function () {
      if (oldGid) return S.store.deleteAnswers(oldGid).then(function () { return S.store.deleteGame(oldGid)['catch'](function () {}); });
    });
  }

  function showMessage(title, body, btnLabel, onBtn) {
    S.localPhase = 'MESSAGE';
    UI.msgTitle.textContent = title;
    UI.msgBody.textContent = body;
    UI.msgBtn.textContent = btnLabel || 'タイトルへ';
    UI.msgBtn.onclick = onBtn || function () {
      S.localPhase = null; teardownRoom(); S.roomId = null; S.me = null;
      try {
        var u = new URL(window.location.href);
        u.searchParams['delete']('room');
        window.history.replaceState({}, '', u.toString());
      } catch (e) {}
      render();
    };
    showScreen('message');
  }

  /* ===================================================================
     render
     =================================================================== */
  function render() {
    syncQuestion();   // room と game の到着順に依存せず、揃った時点で問題を開始する
    var target = screenFor();
    if (target !== S.screen) {
      showScreen(target);
      if (target === 'play') UI.mapWrap.insertBefore(worldMap.el, UI.mapWrap.firstChild);
      if (target === 'rank') startRevealScreen();
      if (target === 'board') renderBoard();
    }
    renderTopbar();
    if (target === 'lobby') renderLobby();
    if (target === 'play') renderPlay();
    if (target === 'rank') renderRank();
    if (target === 'board') renderBoardFoot();
  }

  function updateBootButtons() {
    var busy = !!S.busy;
    UI.bootCreate.disabled = !S.ready || busy;
    UI.bootCreate.textContent = S.ready ? 'ルームを作る' : '接続中…';
    UI.bootJoin.disabled = !S.ready || busy;
    UI.bootJoin.textContent = S.ready ? '参加する' : '接続中…';
  }

  function renderTopbar() {
    updateBootButtons();
    if (S.roomId) {
      UI.topRoom.style.display = '';
      UI.topRoom.textContent = '';
      UI.topRoom.appendChild(document.createTextNode('ROOM '));
      var b = el('b', null, S.roomId);
      UI.topRoom.appendChild(b);
    } else UI.topRoom.style.display = 'none';

    if (S.me) {
      UI.topMe.style.display = '';
      UI.topMe.className = 'chip' + (S.isHost ? ' host' : '');
      UI.topMe.textContent = '';
      UI.topMe.appendChild(document.createTextNode(S.isHost ? 'HOST ' : 'YOU '));
      UI.topMe.appendChild(el('b', null, S.me.nickname));
    } else UI.topMe.style.display = 'none';

    if (S.store && S.store.mode === 'local') {
      UI.topMode.style.display = '';
      UI.topMode.textContent = '開発モード：共有ストレージ未接続（同一ブラウザ内のみ同期）';
    } else if (S.store && S.online === false) {
      UI.topMode.style.display = '';
      UI.topMode.textContent = '同期中… サーバーへ再接続しています';
    } else UI.topMode.style.display = 'none';
  }

  function playerChip(p) {
    var d = el('div', 'pl' + (S.me && p.pid === S.me.pid ? ' me' : ''));
    var av = el('div', 'av', (Array.from(p.nickname)[0] || '?'));
    av.style.background = avatarColor(p.pid);
    d.appendChild(av);
    d.appendChild(el('div', 'nm', p.nickname));
    if (S.room && ((S.room.hostPid && p.pid === S.room.hostPid) || (!S.room.hostPid && p.host))) {
      d.appendChild(el('div', 'tag', 'HOST'));
    }
    return d;
  }

  function renderLobby() {
    UI.lbCode.textContent = S.roomId;
    UI.lbRoomCard.style.display = '';
    var canShareFullUrl = !FRAMED || (S.store && S.store.mode === 'shared');
    if (!canShareFullUrl) {
      UI.lbUrl.style.display = 'none';
      UI.lbCopy.textContent = 'ルームコードをコピー';
      UI.lbCopy.style.width = '100%';
      UI.lbShareHint.textContent = 'このページのリンクを共有し、上のルームコードを伝えてください';
    } else {
      UI.lbUrl.style.display = '';
      UI.lbCopy.style.width = '';
      UI.lbUrl.value = shareUrl();
      UI.lbShareHint.textContent = 'このURLを開くだけで参加できます';
      UI.lbCopy.textContent = '参加URLをコピー';
    }
    UI.lbCount.textContent = '';
    UI.lbCount.appendChild(document.createTextNode(String(S.participants.length)));
    UI.lbCount.appendChild(el('small', null, ' / ' + MAX_PLAYERS));

    UI.lbRoster.textContent = '';
    S.participants.forEach(function (p) { UI.lbRoster.appendChild(playerChip(p)); });

    var diff = (S.room && S.room.difficulty) || 'medium';
    $$('.diff-opt', UI.lbDiffs).forEach(function (b) {
      b.setAttribute('aria-checked', b.dataset.diff === diff ? 'true' : 'false');
      b.disabled = !S.isHost;
    });
    UI.lbDiffNote.textContent = S.isHost ? 'ホストが選びます。全10問。' : 'ホストが選択します。全10問。';
    UI.lbLeave.textContent = 'ルームを抜ける';
    UI.lbStart.style.display = S.isHost ? '' : 'none';
    UI.lbWait.style.display = S.isHost ? 'none' : '';
    UI.lbStart.disabled = S.participants.length < 1;
  }

  function shareUrl() {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('room', S.roomId);
      return u.toString();
    } catch (e) { return String(window.location.href); }
  }

  function copyRoomLink() {
    if (!S.roomId) return Promise.resolve(false);
    var framedCodeOnly = FRAMED && (!S.store || S.store.mode !== 'shared');
    var text = framedCodeOnly ? S.roomId : shareUrl();
    var done = function () {
      UI.lbCopy.textContent = framedCodeOnly ? 'コピーしました' : '参加URLをコピーしました';
      setTimeout(function () { UI.lbCopy.textContent = framedCodeOnly ? 'コピー' : '参加URLをコピー'; }, 1800);
      return true;
    };
    var fallback = function () {
      if (!UI.lbUrl || !UI.lbUrl.select) return false;
      UI.lbUrl.select();
      try {
        if (document.execCommand('copy')) return done();
      } catch (e) { /* clipboard API が使えない環境 */ }
      return false;
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(done, fallback);
    }
    return Promise.resolve(fallback());
  }

  function myAnswerFor(q) {
    var a = S.myAnswers[String(q)];
    if (a) return a;
    var doc = S.me ? S.answers[S.me.pid] : null;
    return doc && doc.a ? doc.a[String(q)] : null;
  }

  function updateMyStat() {
    if (!S.me) return;
    var qids = (S.game && S.game.qids) || [];
    var c = 0, done = 0;
    for (var i = 0; i < qids.length; i++) {
      var a = myAnswerFor(i);
      if (!a) continue;
      var isNow = S.q && S.q.index === i && !S.q.finalized;
      if (isNow) continue;
      done++;
      if (a.s === qids[i]) c++;
    }
    UI.mystat.textContent = '';
    UI.mystat.appendChild(el('b', null, S.me.nickname));
    UI.mystat.appendChild(document.createTextNode(done ? c + '問正解 / ' + done + '問' : 'これまでの成績はここに'));

    for (var k = 0; k < UI.qDots.children.length; k++) {
      var dot = UI.qDots.children[k];
      var cls = '';
      if (S.q && k === S.q.index && !S.q.finalized) cls = 'now';
      else if (k < qids.length) {
        var aa = myAnswerFor(k);
        if (aa) cls = (aa.s === qids[k]) ? 'hit' : 'miss';
        else if (S.room && k < S.room.qIndex) cls = 'done';
      }
      dot.className = cls;
    }
  }

  function focusResultMap(target, idx) {
    if (S.resultViewIndex === idx) return;
    S.resultViewIndex = idx;
    var defer = window.requestAnimationFrame || function (fn) { window.setTimeout(fn, 0); };
    defer(function () {
      // サイドパネルの開閉アニメーションと、PCの2カラム縮小が終わってから
      // 地図領域を測る。途中の幅で測ると、答えの国がパネルの下へずれる。
      window.setTimeout(function () {
        if (!S.room || effectivePhase() !== 'QRESULT' || S.room.qIndex !== idx) return;
        var pt = worldMap.pointOf(target);
        var mapRect = UI.mapWrap.getBoundingClientRect();
        if (!pt || !mapRect.width || !mapRect.height) return;

        var right = mapRect.right;
        if (!UI.arena.classList.contains('side-collapsed')) {
          if (isCompactViewport()) {
            // モバイルはパネルが地図の上に重なるため、実際のパネル幅を
            // レイアウト値から先に引いて、見えている左側だけを表示中心にする。
            right = mapRect.right - Math.min(320, mapRect.width * .46);
          } else {
            // PCはパネルが地図の外側にあるので、確定後の境界を使う。
            var sideRect = UI.sideWrap.getBoundingClientRect();
            if (sideRect.width > 1 && sideRect.left > mapRect.left + 4 && sideRect.left < mapRect.right - 4) {
              right = sideRect.left;
            }
          }
        }
        // 結果では答えの国を見失わないよう、通常表示の約2倍まで拡大する。
        worldMap.focusPoint(pt, 2.0, (mapRect.left + right) / 2, mapRect.top + mapRect.height / 2);
      }, 380);
    });
  }

  function renderPlay() {
    var phase = effectivePhase();
    var idx = S.room.qIndex;
    var qids = (S.game && S.game.qids) || [];
    var target = qids[idx];

    UI.abortBtn.style.display = S.isHost ? '' : 'none';
    if (!S.abortArmed) UI.abortBtn.textContent = 'ゲームを中断';
    UI.abortBtn.classList.toggle('armed', !!S.abortArmed);

    UI.qCount.textContent = '';
    UI.qCount.appendChild(document.createTextNode('第 '));
    UI.qCount.appendChild(el('b', null, String(idx + 1)));
    UI.qCount.appendChild(document.createTextNode(' 問 / ' + QUESTIONS_PER_GAME));

    if (phase === 'QUESTION') {
      UI.qName.className = 'qname';
      UI.qName.textContent = '';
      UI.qName.appendChild(el('span', 'pre', 'WHERE IS'));
      UI.qName.appendChild(document.createTextNode(target ? Master.name(target) : '…'));
      UI.timer.style.visibility = 'visible';
      UI.drain.style.display = '';
      UI.sideToggle.style.display = 'none';
      UI.arena.classList.remove('with-side');
      UI.arena.classList.remove('side-collapsed');
      UI.legend.style.display = 'none';
      UI.detail.classList.remove('on');
      worldMap.setMode('pick');
      worldMap.setPickHandler(onPickEntity);
      worldMap.onHover = null;
      UI.mapTip.style.display = 'none';
      updateMyStat();
      return;
    }

    // ---- 結果フェーズ ----
    UI.timer.style.visibility = 'hidden';
    UI.drain.style.display = 'none';
    UI.sideToggle.style.display = '';
    setGhost(null);
    UI.arena.classList.add('with-side');
    UI.legend.style.display = '';
    worldMap.setMode('view');
    worldMap.setPickHandler(null);
    worldMap.setInspectHandler(openDetail);
    worldMap.onHover = function (id, evt) {
      if (!id || !evt) { UI.mapTip.style.display = 'none'; return; }
      var r = UI.mapWrap.getBoundingClientRect();
      UI.mapTip.textContent = Master.name(id);
      UI.mapTip.style.left = (evt.clientX - r.left) + 'px';
      UI.mapTip.style.top = (evt.clientY - r.top) + 'px';
      UI.mapTip.style.display = 'block';
    };

    var mine = myAnswerFor(idx);
    var mySel = mine ? mine.s : null;
    UI.qName.className = 'qname result-mode';
    UI.qName.textContent = '';
    UI.qName.appendChild(el('span', 'pre', 'ANSWER'));
    UI.qName.appendChild(document.createTextNode(target ? Master.name(target) : ''));
    var verdict = el('span', mySel === target ? ' ans-ok' : ' ans-ng');
    verdict.style.marginLeft = '14px';
    verdict.style.fontSize = '.6em';
    verdict.textContent = mySel === target ? '◎ 正解 +1' : (mySel ? '× 不正解 −1' : '× 無回答 −1');
    UI.qName.appendChild(verdict);

    var rows = questionRows(idx, target, S.participants, mergedAnswers());
    var styles = {}, counts = {};
    rows.forEach(function (r) {
      if (!r.sel) return;
      counts[r.sel] = (counts[r.sel] || 0) + 1;
    });
    // 塗り分けの優先順位: 自分の正解 > 自分の誤答 > 正解 > 他人の誤答
    Object.keys(counts).forEach(function (eid) {
      if (eid === target) styles[eid] = (mySel === target) ? 'selfcorrect' : 'correct';
      else styles[eid] = (mySel === eid) ? 'selfwrong' : 'otherswrong';
    });
    if (target && !styles[target]) styles[target] = 'correct';
    worldMap.applyResult(styles, counts);
    updateMyStat();

    // サイド一覧
    var nCorrect = rows.filter(function (r) { return r.state === 'correct'; }).length;
    UI.sideTitle.textContent = '';
    UI.sideTitle.appendChild(document.createTextNode('第' + (idx + 1) + '問の結果'));
    UI.sideTitle.appendChild(el('span', null, nCorrect + ' / ' + rows.length + ' 人が正解'));
    UI.sideSummary.textContent = '地図の色が付いた国・地域をクリックすると、押した人が分かります。';

    UI.sideList.textContent = '';
    rows.forEach(function (r) {
      var row = el('div', 'res-row ' + (r.state === 'correct' ? 'correct' : r.state === 'unans' ? 'unans' : '') +
        (S.me && r.pid === S.me.pid ? ' me' : ''));
      row.appendChild(el('div', 'mk ' + (r.state === 'correct' ? 'ok' : 'ng'),
        r.state === 'correct' ? '○' : r.state === 'wrong' ? '×' : '—'));
      var who = el('div', 'who');
      who.appendChild(el('b', null, r.nickname));
      who.appendChild(el('small', null, r.sel ? Master.name(r.sel) : '無回答'));
      row.appendChild(who);
      var tm = el('div', 'tm');
      tm.appendChild(document.createTextNode(r.ms == null ? '—' : fmtSec(r.ms) + 's'));
      tm.appendChild(el('i', null, fmtSigned(r.score)));
      row.appendChild(tm);
      if (r.sel) row.addEventListener('click', function () { openDetail(r.sel, null); });
      UI.sideList.appendChild(row);
    });

    var last = idx >= QUESTIONS_PER_GAME - 1;
    UI.nextBtn.textContent = last ? 'ゲーム結果を発表' : '次の問題へ';
    UI.nextBtn.style.display = S.isHost ? '' : 'none';
    UI.sideWait.style.display = S.isHost ? 'none' : '';
    UI.sideWait.textContent = last ? 'ホストが結果発表するのを待っています…' : 'ホストが次の問題へ進むのを待っています…';
    UI.nextBtn.onclick = last ? hostFinishGame : hostNextQuestion;

    focusResultMap(target, idx);
    if (S.detailEid) openDetail(S.detailEid, null, true);
  }

  /** 共有ストアの回答に、自端末の記録を問題単位で上書きしたもの（自分の回答は自端末が正） */
  function mergedAnswers() {
    var m = {};
    Object.keys(S.answers).forEach(function (k) { m[k] = S.answers[k]; });
    if (S.me) {
      var stored = m[S.me.pid] || {};
      var a = {};
      Object.keys(stored.a || {}).forEach(function (k) { a[k] = stored.a[k]; });
      Object.keys(S.myAnswers).forEach(function (k) { a[k] = S.myAnswers[k]; });
      m[S.me.pid] = { pid: S.me.pid, nickname: S.me.nickname, a: a };
    }
    return m;
  }

  function openDetail(eid, evt, keepPos) {
    if (!S.room || effectivePhase() !== 'QRESULT') return;
    S.detailEid = eid;
    var idx = S.room.qIndex;
    var target = (S.game && S.game.qids) ? S.game.qids[idx] : null;
    var rows = questionRows(idx, target, S.participants, mergedAnswers()).filter(function (r) { return r.sel === eid; });

    UI.detailName.textContent = Master.name(eid);
    UI.detailCount.textContent = rows.length + '人が回答';
    UI.detailBody.textContent = '';
    if (!rows.length) {
      UI.detailBody.appendChild(el('div', 'detail-empty', 'ここを選んだ人はいません'));
    } else {
      rows.forEach(function (r) {
        var d = el('div', 'detail-row');
        d.appendChild(el('div', 'n', r.nickname));
        d.appendChild(el('div', 't', fmtSec(r.ms) + 's'));
        d.appendChild(el('div', 'm ' + (r.state === 'correct' ? 'ok' : 'ng'), r.state === 'correct' ? '○' : '×'));
        UI.detailBody.appendChild(d);
      });
    }
    UI.detail.classList.add('on');
    if (!keepPos) {
      var wrapRect = UI.mapWrap.getBoundingClientRect();
      var x, y;
      if (evt) { x = evt.clientX - wrapRect.left; y = evt.clientY - wrapRect.top; }
      else {
        var pt = worldMap.pointOf(eid);
        var c = pt ? worldMap.toClient(pt) : null;
        x = c ? c.x - wrapRect.left : wrapRect.width / 2;
        y = c ? c.y - wrapRect.top : wrapRect.height / 2;
      }
      var w = 258, h = Math.min(UI.detail.offsetHeight || 240, wrapRect.height * 0.62);
      UI.detail.style.left = clamp(x + 16, 8, Math.max(8, wrapRect.width - w - 8)) + 'px';
      UI.detail.style.top = clamp(y - 30, 8, Math.max(8, wrapRect.height - h - 8)) + 'px';
    }
  }

  /* ---- ランキング発表 ---- */
  function startRevealScreen() {
    UI.stack.textContent = '';
    S.reveal = 0;
    S.revealDone = false;
    fitStack();
  }

  function gameRanking() {
    if (S.game && S.game.results && S.game.results.length) return rankResults(S.game.results);
    return computeResults(S.participants, mergedAnswers(), (S.game && S.game.qids) || []);
  }

  function renderRank() {
    var list = gameRanking();
    UI.rankSub.textContent = Master.diffLabel(S.game ? S.game.difficulty : (S.room && S.room.difficulty)) +
      '・全' + QUESTIONS_PER_GAME + '問・' + list.length + '人';
    var done = S.reveal >= list.length;
    UI.rankHint.style.display = done ? 'none' : '';
    UI.rankNext.style.display = (done && S.isHost) ? '' : 'none';
    UI.rankWait.style.display = (done && !S.isHost) ? '' : 'none';
  }

  function revealNext() {
    var list = gameRanking();
    if (S.reveal >= list.length) return;
    var t = nowMs();
    if (t - S.lastRevealAt < 350) return;   // 連打で複数人ぶん進まないように
    S.lastRevealAt = t;
    var r = list[list.length - 1 - S.reveal];
    S.reveal++;
    var medal = r.rank <= 3;
    var plate = el('div', 'plate' + (medal ? ' medal m' + r.rank : '') + (S.me && r.pid === S.me.pid ? ' me' : ''));
    var rk = el('div', 'p-rank');
    rk.appendChild(document.createTextNode(String(r.rank)));
    rk.appendChild(el('small', null, r.rank === 1 ? 'CHAMPION' : 'PLACE'));
    plate.appendChild(rk);
    plate.appendChild(el('div', 'p-name', r.nickname));
    var sc = el('div', 'p-score');
    sc.appendChild(el('b', null, String(r.correctCount)));
    sc.appendChild(document.createTextNode(' / 10'));
    plate.appendChild(sc);
    var meta = el('div', 'p-meta');
    meta.appendChild(el('b', null, 'TIME ' + fmtSec(r.correctTimeSumMs) + 's'));
    meta.appendChild(el('br'));
    meta.appendChild(document.createTextNode('得失点 ' + fmtSigned(r.netScore)));
    plate.appendChild(meta);
    UI.stack.insertBefore(plate, UI.stack.firstChild);
    fitStack();
    if (medal) burst(r.rank);
    renderRank();
  }

  function fitStack() {
    var area = UI.stack.parentNode;
    UI.stack.style.transform = 'scale(1)';
    var h = UI.stack.scrollHeight, avail = area.clientHeight - 10;
    var k = h > avail && h > 0 ? Math.max(0.42, avail / h) : 1;
    UI.stack.style.transform = 'scale(' + k.toFixed(3) + ')';
  }

  /* ---- 祝勝エフェクト ---- */
  var fxParts = [], fxRAF = null;
  function burst(rank) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var cv = UI.fx;
    cv.width = cv.clientWidth; cv.height = cv.clientHeight;
    var n = rank === 1 ? 150 : rank === 2 ? 80 : 45;
    var colors = rank === 1 ? ['#ffd54a', '#fff2b8', '#ffb648', '#fff'] :
      rank === 2 ? ['#d7e2f5', '#ffffff', '#9fb4dd'] : ['#e08a4a', '#ffcb9a', '#b8703a'];
    var origins = rank === 1 ? [[0.14, 0.95], [0.86, 0.95], [0.5, 0.9]] : [[0.2, 0.95], [0.8, 0.95]];
    for (var i = 0; i < n; i++) {
      var o = origins[i % origins.length];
      var ang = -Math.PI / 2 + (Math.random() - 0.5) * (rank === 1 ? 1.5 : 1.1);
      var sp = (rank === 1 ? 9 : 7) + Math.random() * (rank === 1 ? 11 : 7);
      fxParts.push({
        x: o[0] * cv.width, y: o[1] * cv.height,
        vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
        g: 0.22 + Math.random() * 0.12,
        w: 4 + Math.random() * (rank === 1 ? 7 : 4),
        h: 3 + Math.random() * 5,
        rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
        c: colors[(Math.random() * colors.length) | 0], life: 0,
        max: 90 + Math.random() * 60
      });
    }
    if (!fxRAF) fxRAF = setTimeout(fxStep, 16);
  }
  function fxStep() {
    var cv = UI.fx, ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (var i = fxParts.length - 1; i >= 0; i--) {
      var p = fxParts[i];
      p.life++;
      p.vy += p.g; p.vx *= 0.995;
      p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      if (p.life > p.max || p.y > cv.height + 30) { fxParts.splice(i, 1); continue; }
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - p.life / p.max);
      ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    fxRAF = fxParts.length ? setTimeout(fxStep, 16) : null;
    if (!fxRAF) ctx.clearRect(0, 0, cv.width, cv.height);
  }

  /* ---- 通算ランキング ---- */
  function boardEntries() {
    var list = [];
    ['easy', 'medium', 'hard', 'special'].forEach(function (d) {
      (S.leaderboard[d] || []).forEach(function (e) { list.push(e); });
    });
    if (S.boardFilter !== 'all') list = list.filter(function (e) { return e.d === S.boardFilter; });
    list.sort(function (a, b) { return (b.c - a.c) || (a.t - b.t) || (a.at - b.at); });
    return list;
  }

  function renderBoard() {
    $$('.tab', UI.boardTabs).forEach(function (b) {
      b.setAttribute('aria-selected', b.dataset.filter === S.boardFilter ? 'true' : 'false');
    });
    var list = boardEntries();
    UI.boardList.textContent = '';
    if (!list.length) {
      UI.boardList.appendChild(el('div', 'empty-note',
        'まだ記録がありません。ゲームを最後まで遊ぶと、参加者全員の記録がここに残ります。'));
    }
    list.slice(0, 300).forEach(function (e, i) {
      var row = el('div', 'board-row' + (i < 3 ? ' top' + (i + 1) : '') + (S.freshEntryIds[e.i] ? ' fresh' : ''));
      row.appendChild(el('div', 'bd-rank', '#' + (i + 1)));
      row.appendChild(el('div', 'bd-name', e.n));
      var tm = el('div', 'bd-time');
      tm.appendChild(el('b', null, fmtSec(e.t)));
      tm.appendChild(el('span', null, 'sec'));
      row.appendChild(tm);
      row.appendChild(el('div', 'bd-score', e.c + ' / 10'));
      var bd = el('div', 'bd-diff');
      bd.appendChild(el('span', 'badge ' + e.d, Master.diffLabel(e.d)));
      row.appendChild(bd);
      UI.boardList.appendChild(row);
    });
    renderBoardFoot();
  }

  function renderBoardFoot() {
    var inRoom = !!(S.roomId && S.room);
    UI.boardAgain.style.display = (inRoom && S.isHost) ? '' : 'none';
    UI.boardWait.style.display = (inRoom && !S.isHost) ? '' : 'none';
    UI.boardBack.style.display = inRoom ? 'none' : '';
  }

  /* ===================================================================
     イベント配線
     =================================================================== */
  function wire() {
    UI.bootCreate.addEventListener('click', function () {
      var v = validNick(UI.bootHostNick.value);
      UI.bootCreateErr.textContent = '';
      if (!v.ok) { UI.bootCreateErr.textContent = v.msg; return; }
      if (!S.ready) { UI.bootCreateErr.textContent = '接続中です。少し待ってからもう一度お試しください'; return; }
      S.busy = true; updateBootButtons();
      createRoom(v.value)['catch'](function (e) {
        UI.bootCreateErr.textContent = e.message || 'ルームを作成できませんでした';
      }).then(function () { S.busy = false; updateBootButtons(); });
    });

    UI.bootJoin.addEventListener('click', function () {
      var v = validNick(UI.bootNick.value);
      UI.bootJoinErr.textContent = '';
      if (!v.ok) { UI.bootJoinErr.textContent = v.msg; return; }
      if (!S.ready) { UI.bootJoinErr.textContent = '接続中です。少し待ってからもう一度お試しください'; return; }
      S.busy = true; updateBootButtons();
      joinRoom(UI.bootCode.value, v.value)['catch'](function (e) {
        UI.bootJoinErr.textContent = e.message || '参加できませんでした';
      }).then(function () { S.busy = false; updateBootButtons(); });
    });
    UI.bootNick.addEventListener('keydown', function (e) { if (e.key === 'Enter') UI.bootJoin.click(); });
    UI.bootHostNick.addEventListener('keydown', function (e) { if (e.key === 'Enter') UI.bootCreate.click(); });
    UI.bootBoard.addEventListener('click', function () { showScreen('board'); S.screen = 'board'; renderBoard(); });
    UI.boardBack.addEventListener('click', function () { S.screen = 'boot'; showScreen('boot'); });

    UI.lbCopy.addEventListener('click', function () {
      copyRoomLink();
    });
    UI.lbDiffs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.diff-opt') : null;
      if (!b || !S.isHost) return;
      hostUpdate({ difficulty: b.dataset.diff });
    });
    UI.lbStart.addEventListener('click', hostStartGame);
    UI.lbLeave.addEventListener('click', function () {
      leaveCurrentRoom();
    });

    // 中断は誤爆すると全員のゲームが終わるので、2回押しで確定させる
    UI.abortBtn.addEventListener('click', function () {
      if (!S.isHost) return;
      if (!S.abortArmed) {
        S.abortArmed = true;
        UI.abortBtn.textContent = 'もう一度押すと中断';
        UI.abortBtn.classList.add('armed');
        clearTimeout(S.abortTO);
        S.abortTO = setTimeout(function () {
          S.abortArmed = false;
          UI.abortBtn.textContent = 'ゲームを中断';
          UI.abortBtn.classList.remove('armed');
        }, 4000);
        return;
      }
      clearTimeout(S.abortTO);
      S.abortArmed = false;
      resetRoomToLobby(S.roomId, S.room);
    });

    UI.sideToggle.addEventListener('click', function () {
      UI.arena.classList.toggle('side-collapsed');
    });

    function fullscreenElement() {
      return document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement || null;
    }
    function updateFullscreenButton() {
      var active = !!fullscreenElement();
      UI.fullscreenBtn.classList.toggle('active', active);
      UI.fullscreenBtn.setAttribute('aria-label', active ? '全画面表示を終了' : '全画面表示');
      UI.fullscreenBtn.title = active ? '全画面表示を終了' : '全画面表示';
    }
    function toggleFullscreen() {
      var active = !!fullscreenElement();
      var fn;
      var target = document.getElementById('app') || document.documentElement;
      try {
        if (active) {
          fn = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
          if (fn) fn.call(document);
        } else {
          fn = target.requestFullscreen || target.webkitRequestFullscreen || target.msRequestFullscreen;
          if (!fn) return;
          // Chromium系ではナビゲーションUIを隠すヒントを渡し、古い実装では引数なしに戻す。
          var result;
          try { result = fn.call(target, { navigationUI: 'hide' }); }
          catch (e) { result = fn.call(target); }
          if (result && typeof result.catch === 'function') result.catch(function () {});
        }
      } catch (e) {
        // ユーザー操作を起点にしても端末や埋め込みブラウザが拒否する場合がある。
        // ゲームを止めず、次回のタップで再試行できる状態を保つ。
        console.warn('[fullscreen] unavailable', e);
      }
      updateFullscreenButton();
    }
    UI.fullscreenBtn.addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', updateFullscreenButton);
    document.addEventListener('webkitfullscreenchange', updateFullscreenButton);
    document.addEventListener('MSFullscreenChange', updateFullscreenButton);
    updateFullscreenButton();

    UI.zoomIn.addEventListener('click', function () { worldMap.zoomBy(1.5); });
    UI.zoomOut.addEventListener('click', function () { worldMap.zoomBy(1 / 1.5); });
    UI.zoomReset.addEventListener('click', function () { worldMap.resetView(); });
    worldMap.onZoom = function (z) {
      UI.zoomHint.style.display = z > 1.001 ? 'none' : '';
      UI.zoomReset.disabled = z <= 1.001;
      UI.zoomOut.disabled = z <= 1.001;
    };

    UI.rankNext.addEventListener('click', function (e) { e.stopPropagation(); hostToAllTime(); });
    $('[data-screen="rank"]').addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('button')) return;
      revealNext();
    });
    document.addEventListener('keydown', function (e) {
      if (S.screen !== 'rank') return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); revealNext(); }
    });

    UI.boardTabs.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.tab') : null;
      if (!b) return;
      S.boardFilter = b.dataset.filter;
      renderBoard();
    });
    UI.boardAgain.addEventListener('click', hostPlayAgain);

    window.addEventListener('resize', function () {
      if (S.screen === 'rank') fitStack();
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        if (S.screen === 'rank') fitStack();
      });
    }
    window.addEventListener('pagehide', sendLeaveBeacon);
    window.addEventListener('beforeunload', sendLeaveBeacon);
    document.addEventListener('click', function (e) {
      if (S.screen !== 'play') return;
      if (UI.detail.contains(e.target)) return;
      if (worldMap.el.contains(e.target)) return;
      if (UI.sideList.contains(e.target)) return;
      UI.detail.classList.remove('on');
      S.detailEid = null;
    });
  }

  /* ===================================================================
     8. selftest（データとルールの検証）
     =================================================================== */
  function selfTest() {
    var fails = [];
    function ok(cond, name) { if (!cond) fails.push(name); }

    // #72 プール件数とクリック可能性
    ok(MASTER.pools.easy.length === 19, 'easy=19');
    ok(MASTER.pools.medium.length === 46, 'medium=46');
    ok(MASTER.pools.hard.length === 206, 'hard=206');
    ok(MASTER.pools.special.length === 27, 'special=27');
    ok(MASTER.pools.special.join(',') ===
      'PAK,KEN,UZB,PER,MAR,SAU,CHL,ARE,FJI,ARG,COL,ECU,ZAF,PHL,LKA,CRI,GTM,KWT,QAT,OMN,BHR,AUS,NZL,HKG,SGP,TWN,JPN',
      'special countries');
    var markerSet = {};
    MAP.markers.forEach(function (m) { markerSet[m.id] = 1; });
    var bad = MASTER.pools.hard.filter(function (id) {
      var e = MAP.entities[id];
      if (!e || !e.d) return true;
      if (!MASTER.entities[id] || !MASTER.entities[id].ja) return true;
      return e.maxRing < 42 && !markerSet[id];    // 面積が小さいのにクリック領域がない
    });
    ok(bad.length === 0, 'hard clickable (' + bad.join(',') + ')');
    ok(MASTER.pools.easy.every(function (i) { return MASTER.pools.medium.indexOf(i) >= 0; }), 'easy⊂medium');
    ok(MASTER.pools.medium.every(function (i) { return MASTER.pools.hard.indexOf(i) >= 0; }), 'medium⊂hard');

    // #73 問題生成
    ['easy', 'medium', 'hard', 'special'].forEach(function (d) {
      var q = pickQuestions(d);
      ok(q.length === 10, d + ' 10問');
      ok(new Set(q).size === 10, d + ' 重複なし');
      ok(q.every(function (x) { return MASTER.pools[d].indexOf(x) >= 0; }), d + ' プール内');
    });

    // #74/#76 回答変更・無回答
    var parts = [{ pid: 'A', nickname: 'A', joinIndex: 0 }, { pid: 'B', nickname: 'B', joinIndex: 1 }];
    var qids = ['FRA'];
    var ans = { A: { pid: 'A', a: { '0': { s: 'FRA', ms: 8415 } } } };  // JPN→DEU→FRA と押し直した最終結果
    var r = computeResults(parts, ans, qids);
    var ra = r.filter(function (x) { return x.pid === 'A'; })[0];
    var rb = r.filter(function (x) { return x.pid === 'B'; })[0];
    ok(ra.correctCount === 1 && ra.correctTimeSumMs === 8415 && ra.netScore === 1, '#74 最後のクリックが採用');
    ok(rb.correctCount === 0 && rb.unansweredCount === 1 && rb.netScore === -1, '#76 無回答は-1');

    // #79 netScore
    var q10 = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10'];
    [[10, 10], [9, 8], [8, 6], [5, 0], [0, -10]].forEach(function (pair) {
      var a = {};
      for (var i = 0; i < pair[0]; i++) a[String(i)] = { s: q10[i], ms: 1000 };
      for (var j = pair[0]; j < 10; j++) a[String(j)] = { s: 'ZZZ', ms: 1000 };
      var res = computeResults([{ pid: 'X', nickname: 'X', joinIndex: 0 }], { X: { pid: 'X', a: a } }, q10);
      ok(res[0].netScore === pair[1], '#79 ' + pair[0] + '正解→' + pair[1]);
    });

    // #78 順位（正解数優先、次にTIME）
    var rk = rankResults([
      { pid: 'A', nickname: 'A', correctCount: 10, correctTimeSumMs: 20000, joinIndex: 0 },
      { pid: 'B', nickname: 'B', correctCount: 10, correctTimeSumMs: 18000, joinIndex: 1 },
      { pid: 'C', nickname: 'C', correctCount: 9, correctTimeSumMs: 10000, joinIndex: 2 }
    ]);
    ok(rk[0].pid === 'B' && rk[1].pid === 'A' && rk[2].pid === 'C', '#78 順位');

    // #77 結果地図の塗り分け
    var P = ['A', 'B', 'C', 'D', 'E'].map(function (x, i) { return { pid: x, nickname: x, joinIndex: i }; });
    var A2 = {
      A: { pid: 'A', a: { '0': { s: 'FRA', ms: 1000 } } }, B: { pid: 'B', a: { '0': { s: 'FRA', ms: 2000 } } },
      C: { pid: 'C', a: { '0': { s: 'DEU', ms: 3000 } } }, D: { pid: 'D', a: { '0': { s: 'ESP', ms: 4000 } } },
      E: { pid: 'E', a: { '0': { s: 'DEU', ms: 5000 } } }
    };
    var rows = questionRows(0, 'FRA', P, A2);
    ok(rows.filter(function (x) { return x.sel === 'FRA' && x.state === 'correct'; }).length === 2, '#77 FRA=2人正解');
    ok(rows.filter(function (x) { return x.sel === 'DEU'; }).map(function (x) { return x.pid; }).join(',') === 'C,E', '#77 DEU=C,E');
    ok(rows[0].ms <= rows[1].ms, '#77 正解者は速い順');

    if (fails.length) console.error('[selftest] NG:', fails);
    else console.log('[selftest] OK — pools 19/46/206/27, 206 clickable, scoring & ranking verified');
    return fails;
  }

  /* ===================================================================
     起動
     =================================================================== */
  function boot() {
    buildShell();
    worldMap = createWorldMap();
    UI.mapWrap.insertBefore(worldMap.el, UI.mapWrap.firstChild);
    wire();
    selfTest();

    try {
      var last = localStorage.getItem('wq.nick');
      if (last) { UI.bootNick.value = last; UI.bootHostNick.value = last; }
    } catch (e) {}

    var urlRoom = null;
    try {
      urlRoom = new URLSearchParams(window.location.search).get('room');
      if (!urlRoom && window.location.hash) {
        var m = window.location.hash.match(/room=([A-Za-z0-9]{4})/);
        if (m) urlRoom = m[1];
      }
    } catch (e) {}
    if (urlRoom) UI.bootCode.value = String(urlRoom).toUpperCase().slice(0, 4);

    showScreen('boot');
    render();

    connectStore().then(function (ad) {
      S.store = GameStore(ad);
      S.ready = true;
      if (ad.mode === 'shared') {
        S.online = true;
        ad.onStatus = function (ok) { S.online = ok; renderTopbar(); };
      }
      watchLeaderboards();
      renderTopbar();
      // 明示的な参加URLがあるときだけ復帰する。履歴だけで自動復帰すると、
      // 共有URLを消して再読み込みした人まで古いゲームへ戻されてしまう。
      var rejoin = urlRoom ? String(urlRoom).toUpperCase().slice(0, 4) : null;
      if (rejoin && loadMe(rejoin)) {
        Promise.all([S.store.getRoom(rejoin), S.store.getParticipants(rejoin)]).then(function (pair) {
          if (!pair[0]) return null;
          return prepareRoomForJoin(rejoin, pair[0], pair[1] || []);
        }).then(function (r) {
          if (r) enterRoom(rejoin);
        })['catch'](function () {});
      }
      render();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
