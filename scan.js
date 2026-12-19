/* =========================================================
   スキャン機能
   - カメラ映像から紙を自動で見つけて枠を表示
   - 撮影後に四隅と辺の点で紙のふちを合わせ、台形補正＋湾曲補正で平らにする
   - 仕上げ（影とり / カラー / グレー / 白黒）、回転、見開き分割、赤消し
   - ページは端末内（IndexedDB）に保存し、画像（既定）か PDF で書き出す
   すべて端末内で処理し、外部のライブラリや通信は使わない
   ========================================================= */
(() => {
'use strict';
const cam = window.cam;
if (!cam) return;
const $ = id => document.getElementById(id);
const IOS = cam.isIOS;

/* ---------- 見た目と部品 ---------- */
document.head.insertAdjacentHTML('beforeend', `<style>
#ov{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none}
body.scan #ov{display:block}
body.scan #shot{border-color:rgba(255,214,10,.75)}
#tw{position:relative;display:inline-block}
#pc{position:absolute;top:-8px;right:-8px;min-width:22px;height:22px;border-radius:11px;background:#ffd60a;color:#000;font-size:12px;font-weight:700;display:none;align-items:center;justify-content:center;padding:0 6px}
body.scan #pc.has{display:flex}
.sc-full{position:fixed;inset:0;background:#000;display:none;flex-direction:column;z-index:10}
.sc-full.open{display:flex}
.sc-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:calc(10px + env(safe-area-inset-top)) 12px 8px}
.sc-head b{font-size:15px}
.sc-head p{margin:0;font-size:12px;opacity:.75;flex:1}
.sc-row{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;padding:6px 12px}
.sc-row button{height:40px;min-width:0;font-size:14px;padding:0 14px}
.sc-row button.on{background:#ffd60a;color:#000}
.sc-foot{padding:8px 12px calc(12px + env(safe-area-inset-bottom))}
.sc-foot .main{background:#ffd60a;color:#000;font-weight:700}
#sedc{flex:1;min-height:0;width:100%;touch-action:none;display:block}
#spl{flex:1;min-height:0;overflow-y:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px;padding:8px 12px;align-content:start;-webkit-overflow-scrolling:touch}
#spl figure{margin:0;background:#1c1c1e;border-radius:12px;padding:8px;display:flex;flex-direction:column;gap:6px}
#spl img{width:100%;aspect-ratio:3/4;object-fit:contain;background:#000;border-radius:6px}
#spl figcaption{display:flex;justify-content:space-between;align-items:center;font-size:12px;opacity:.85}
#spl .pb{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
#spl .pb button{height:34px;min-width:0;padding:0;font-size:12px;border-radius:8px}
#spl .empty{grid-column:1/-1;text-align:center;opacity:.7;padding:40px 0}
.seg{display:inline-flex;background:rgba(255,255,255,.12);border-radius:999px;padding:3px}
.seg button{height:34px;background:transparent;font-size:14px;padding:0 16px}
.seg button.on{background:#fff;color:#000}
#sbusy{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center;z-index:20;font-size:15px}
#sbusy.open{display:flex}
</style>`);

const top1 = $('top').firstElementChild;
top1.insertAdjacentHTML('beforeend', '<button id="scanBtn" aria-pressed="false">スキャン</button>');
cam.stage.insertAdjacentHTML('beforeend', '<canvas id="ov" aria-hidden="true"></canvas>');
const thumb = $('thumb'), tw = document.createElement('span');
tw.id = 'tw'; thumb.replaceWith(tw); tw.append(thumb);
tw.insertAdjacentHTML('beforeend', '<span id="pc"></span>');

document.body.insertAdjacentHTML('beforeend', `
<div id="sed" class="sc-full" role="dialog" aria-label="スキャンの調整">
  <div class="sc-head"><p>角と辺の点をドラッグして、紙のふちに合わせてください。辺の点で曲がりも直せます。</p></div>
  <canvas id="sedc"></canvas>
  <div class="sc-row" id="sflt">
    <button data-f="shadow">影とり</button><button data-f="color">カラー</button><button data-f="gray">グレー</button><button data-f="bw">白黒</button>
  </div>
  <div class="sc-row">
    <button id="srot">回転</button><button id="ssplit">見開き分割</button><button id="sred">赤を消す</button>
    <button id="sstraight">まっすぐ</button><button id="sauto">自動検出</button>
  </div>
  <div class="sc-row sc-foot"><button id="sretake">撮り直し</button><button id="sadd" class="main">このページを追加</button></div>
</div>
<div id="spg" class="sc-full" role="dialog" aria-label="スキャンしたページ">
  <div class="sc-head"><b id="sptitle"></b><button id="spclose">閉じる</button></div>
  <div id="spl"></div>
  <div class="sc-row sc-foot">
    <span class="seg" role="radiogroup" aria-label="保存形式"><button data-fmt="img" class="on" role="radio" aria-checked="true">画像</button><button data-fmt="pdf" role="radio" aria-checked="false">PDF</button></span>
    <button id="spsave" class="main">保存</button>
    <button id="spclear">すべて削除</button>
  </div>
</div>
<div id="sbusy">補正中…</div>`);

/* ---------- 共通の小道具 ---------- */
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const paint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 30)));
const busy = on => $('sbusy').classList.toggle('open', on);
let lsGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } };
let lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

/* 紙のふち Q = { c:[左上,右上,右下,左下], t:[上辺の点×3], b:[下辺×3], l:[左辺×1], r:[右辺×1] } */
function straightQ(c) {
  return {
    c: c.map(p => ({ ...p })),
    t: [.25, .5, .75].map(k => lerp(c[0], c[1], k)),
    b: [.25, .5, .75].map(k => lerp(c[3], c[2], k)),
    l: [lerp(c[0], c[3], .5)],
    r: [lerp(c[1], c[2], .5)]
  };
}
function insetQ(w, h, m = .06) {
  return straightQ([{ x: w * m, y: h * m }, { x: w * (1 - m), y: h * m }, { x: w * (1 - m), y: h * (1 - m) }, { x: w * m, y: h * (1 - m) }]);
}
const edges = Q => ({
  top: [Q.c[0], ...Q.t, Q.c[1]],
  bottom: [Q.c[3], ...Q.b, Q.c[2]],
  left: [Q.c[0], ...Q.l, Q.c[3]],
  right: [Q.c[1], ...Q.r, Q.c[2]]
});

// 点を通るなめらかな曲線（Catmull-Rom）を細かい点列にする
function spline(pts, seg = 24) {
  const out = [], n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    for (let k = 0; k < seg; k++) {
      const t = k / seg, t2 = t * t, t3 = t2 * t;
      out.push({
        x: .5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: .5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
      });
    }
  }
  out.push({ ...pts[n - 1] });
  return out;
}
// iPhone の Safari は canvas のメモリ上限が厳しいので、使い終わった canvas はすぐ解放する
const free = (...cs) => cs.forEach(c => { if (c) { c.width = 0; c.height = 0; } });
const arcLen = pts => { let L = 0; for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]); return L; };

/* ---------- 紙の検出 ----------
   画面のふち（背景）の色の中央値を背景色とし、それとの色の差で「紙らしい部分」を取り出す。
   ふちからつながる背景を塗りつぶして、紙の中の文字などの穴は埋める。
   いちばん大きい塊の四隅（x+y や x−y が最大・最小の点）と、上下左右のふちの形から点を決める */
const dc = document.createElement('canvas'), dx = dc.getContext('2d', { willReadFrequently: true });
function otsu(hist, total) {
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 0;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; th = i; }
  }
  return th;
}
function detect(src, sx, sy, sw, sh, maxSide = 320) {
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(16, Math.round(sw * k)), h = Math.max(16, Math.round(sh * k)), N = w * h;
  dc.width = w; dc.height = h;
  dx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const d = dx.getImageData(0, 0, w, h).data;
  // 背景色＝画面のふち2pxの中央値
  const R = [], G = [], B = [];
  const take = i => { R.push(d[i * 4]); G.push(d[i * 4 + 1]); B.push(d[i * 4 + 2]); };
  for (let x = 0; x < w; x++) { take(x); take(w + x); take((h - 1) * w + x); take((h - 2) * w + x); }
  for (let y = 0; y < h; y++) { take(y * w); take(y * w + 1); take(y * w + w - 1); take(y * w + w - 2); }
  const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const br = med(R), bgc = med(G), bb = med(B);
  const df = new Uint16Array(N), hist = new Uint32Array(256);
  for (let i = 0; i < N; i++) {
    const v = Math.abs(d[i * 4] - br) + Math.abs(d[i * 4 + 1] - bgc) + Math.abs(d[i * 4 + 2] - bb);
    df[i] = v; hist[Math.min(255, (v / 3) | 0)]++;
  }
  const th = Math.max(30, otsu(hist, N) * 3);
  // 3×3 の多数決でざらつきを取る
  const m0 = new Uint8Array(N);
  for (let i = 0; i < N; i++) m0[i] = df[i] > th ? 1 : 0;
  const m = new Uint8Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const s = m0[i - w - 1] + m0[i - w] + m0[i - w + 1] + m0[i - 1] + m0[i] + m0[i + 1] + m0[i + w - 1] + m0[i + w] + m0[i + w + 1];
    m[i] = s >= 5 ? 1 : 0;
  }
  // ふちからつながる背景を塗る → それ以外が紙（中の文字の穴も埋まる）
  const lab = new Int32Array(N), q = new Int32Array(N);
  let qh = 0, qt = 0;
  const seed = i => { if (!m[i] && !lab[i]) { lab[i] = -1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (qh < qt) {
    const i = q[qh++], x = i % w;
    if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1); if (i >= w) seed(i - w); if (i < N - w) seed(i + w);
  }
  // 紙の塊のうちいちばん大きいもの
  let bestL = 0, bestA = 0, L = 0;
  for (let s0 = 0; s0 < N; s0++) {
    if (lab[s0]) continue;
    L++; let a = 0; qh = 0; qt = 0; q[qt++] = s0; lab[s0] = L;
    while (qh < qt) {
      const i = q[qh++], x = i % w; a++;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < N - w ? i + w : -1];
      for (const j of nb) if (j >= 0 && !lab[j]) { lab[j] = L; q[qt++] = j; }
    }
    if (a > bestA) { bestA = a; bestL = L; }
  }
  if (bestA < N * .12 || bestA > N * .97) return null;
  // 四隅と、上下左右のふちの形
  let tl, tr, brp, bl, vTL = Infinity, vTR = -Infinity, vBR = -Infinity, vBL = Infinity;
  const topY = new Float32Array(w).fill(Infinity), botY = new Float32Array(w).fill(-Infinity);
  const lefX = new Float32Array(h).fill(Infinity), rigX = new Float32Array(h).fill(-Infinity);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (lab[y * w + x] !== bestL) continue;
    const a = x + y, b = x - y;
    if (a < vTL) { vTL = a; tl = { x, y }; }
    if (a > vBR) { vBR = a; brp = { x, y }; }
    if (b > vTR) { vTR = b; tr = { x, y }; }
    if (b < vBL) { vBL = b; bl = { x, y }; }
    if (y < topY[x]) topY[x] = y; if (y > botY[x]) botY[x] = y;
    if (x < lefX[y]) lefX[y] = x; if (x > rigX[y]) rigX[y] = x;
  }
  const around = (arr, c) => {
    const v = []; for (let i = Math.round(c) - 2; i <= Math.round(c) + 2; i++) if (i >= 0 && i < arr.length && isFinite(arr[i])) v.push(arr[i]);
    return v.length ? med(v) : null;
  };
  const Q = straightQ([tl, tr, brp, bl]);
  Q.t.forEach((p, i) => { const y = around(topY, p.x); if (y != null) p.y = y; });
  Q.b.forEach((p, i) => { const y = around(botY, p.x); if (y != null) p.y = y + 1; });
  Q.l.forEach(p => { const x = around(lefX, p.y); if (x != null) p.x = x; });
  Q.r.forEach(p => { const x = around(rigX, p.y); if (x != null) p.x = x + 1; });
  // 縮小前の座標に戻す
  const back = p => ({ x: sx + (p.x + .5) / k, y: sy + (p.y + .5) / k });
  return { c: Q.c.map(back), t: Q.t.map(back), b: Q.b.map(back), l: Q.l.map(back), r: Q.r.map(back) };
}

/* ---------- プレビュー上の枠 ---------- */
const ov = $('ov'), ox = ov.getContext('2d');
let on = false, liveT = 0, liveQ = null, editing = false;
const allPts = Q => [...Q.c, ...Q.t, ...Q.b, ...Q.l, ...Q.r];
function smooth(prev, next, a = .5) {
  if (!prev || !next) return next;
  const P = allPts(prev), Nn = allPts(next);
  let mv = 0; P.forEach((p, i) => mv = Math.max(mv, dist(p, Nn[i])));
  if (mv > 80) return next;                                     // 大きく動いたら追従し直す
  const mix = (p, n) => ({ x: p.x + (n.x - p.x) * a, y: p.y + (n.y - p.y) * a });
  return { c: prev.c.map((p, i) => mix(p, next.c[i])), t: prev.t.map((p, i) => mix(p, next.t[i])), b: prev.b.map((p, i) => mix(p, next.b[i])), l: prev.l.map((p, i) => mix(p, next.l[i])), r: prev.r.map((p, i) => mix(p, next.r[i])) };
}
function outline(Q) {
  const e = edges(Q);
  return [...spline(e.top), ...spline(e.right).slice(1), ...spline(e.bottom).reverse().slice(1), ...spline(e.left).reverse().slice(1)];
}
function drawLive(r) {
  const W = ov.clientWidth, H = ov.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
  if (ov.width !== Math.round(W * dpr) || ov.height !== Math.round(H * dpr)) { ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr); }
  ox.setTransform(dpr, 0, 0, dpr, 0, 0); ox.clearRect(0, 0, W, H);
  if (!liveQ || !r) return;
  // 映像の切り出し範囲 → 画面（object-fit: cover と同じ計算）
  const sc = Math.max(W / r.sw, H / r.sh), offX = (W - r.sw * sc) / 2, offY = (H - r.sh * sc) / 2, mir = cam.facing === 'user';
  const map = p => { let X = offX + (p.x - r.sx) * sc; if (mir) X = W - X; return { x: X, y: offY + (p.y - r.sy) * sc }; };
  const pts = outline(liveQ).map(map);
  ox.beginPath(); pts.forEach((p, i) => i ? ox.lineTo(p.x, p.y) : ox.moveTo(p.x, p.y)); ox.closePath();
  ox.fillStyle = 'rgba(255,214,10,.14)'; ox.fill();
  ox.lineWidth = 3; ox.strokeStyle = '#ffd60a'; ox.stroke();
}
function live() {
  clearTimeout(liveT);
  if (!on) return;
  if (!editing && !cam.holding) {
    const r = cam.region();
    if (r && cam.v.readyState >= 2) {
      liveQ = smooth(liveQ, detect(r.src, r.sx, r.sy, r.sw, r.sh, 240));
      drawLive(r);
    }
  }
  liveT = setTimeout(live, 140);
}

/* ---------- 補正（台形補正＋湾曲補正） ----------
   1. 四隅から射影変換（ホモグラフィ）を求め、斜めから撮った歪みを取る
   2. 補正後の空間で、上下左右の曲がった辺から Coons パッチを作り、
      曲がった辺がまっすぐな長方形の辺になるように内側をなめらかに引き伸ばす
   出力の縦横比は、辺の長さ（曲線の長さ）から撮った紙に合わせる */
function solve(A, b) {                      // ガウスの消去法
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  return x;
}
function homography(from, to) {             // from[i] → to[i] の 3×3 行列
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i], { x: X, y: Y } = to[i];
    A.push([x, y, 1, 0, 0, 0, -X * x, -X * y]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -Y * x, -Y * y]); b.push(Y);
  }
  const h = solve(A, b); h.push(1); return h;
}
const applyH = (h, p) => { const w = h[6] * p.x + h[7] * p.y + h[8]; return { x: (h[0] * p.x + h[1] * p.y + h[2]) / w, y: (h[3] * p.x + h[4] * p.y + h[5]) / w }; };

// 曲線を長さで等分した位置の点を返す関数（s: 0〜1）
function byLength(pts) {
  const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + dist(pts[i - 1], pts[i]));
  const T = acc[acc.length - 1] || 1;
  return s => {
    const L = s * T; let lo = 0, hi = acc.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (acc[mid] < L) lo = mid; else hi = mid; }
    const seg = acc[hi] - acc[lo] || 1; return lerp(pts[lo], pts[hi], (L - acc[lo]) / seg);
  };
}

const MAX_OUT = 2600;   // 出力の長辺の上限（px）
function flatten(img, Q) {
  const e = edges(Q), top = spline(e.top, 48), bot = spline(e.bottom, 48), lef = spline(e.left, 48), rig = spline(e.right, 48);
  const W0 = Math.max(arcLen(top), arcLen(bot)), H0 = Math.max(arcLen(lef), arcLen(rig));
  const f = Math.min(1, MAX_OUT / Math.max(W0, H0));
  const W = Math.max(8, Math.round(W0 * f)), H = Math.max(8, Math.round(H0 * f));
  const rect = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
  const toRect = homography(Q.c, rect), toSrc = homography(rect, Q.c);
  const T = byLength(top.map(p => applyH(toRect, p))), B = byLength(bot.map(p => applyH(toRect, p)));
  const Lf = byLength(lef.map(p => applyH(toRect, p))), Rf = byLength(rig.map(p => applyH(toRect, p)));
  const tx = new Float32Array(W), ty = new Float32Array(W), bx = new Float32Array(W), by = new Float32Array(W);
  for (let i = 0; i < W; i++) { const u = W > 1 ? i / (W - 1) : 0, a = T(u), b = B(u); tx[i] = a.x; ty[i] = a.y; bx[i] = b.x; by[i] = b.y; }
  const lx = new Float32Array(H), ly = new Float32Array(H), rx = new Float32Array(H), ry = new Float32Array(H);
  for (let j = 0; j < H; j++) { const v = H > 1 ? j / (H - 1) : 0, a = Lf(v), b = Rf(v); lx[j] = a.x; ly[j] = a.y; rx[j] = b.x; ry[j] = b.y; }

  const sw = img.width, sh = img.height;
  const sd = img.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  const out = new ImageData(W, H), od = out.data;
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = toSrc;
  let o = 0;
  for (let j = 0; j < H; j++) {
    const v = H > 1 ? j / (H - 1) : 0, v1 = 1 - v;
    const cLx = lx[j], cLy = ly[j], cRx = rx[j], cRy = ry[j];
    // 四隅（補正後の空間なので長方形の角）の双一次補間
    const cy0 = v * H;
    for (let i = 0; i < W; i++) {
      const u = W > 1 ? i / (W - 1) : 0, u1 = 1 - u;
      // Coons パッチ：上下の曲線＋左右の曲線−四隅の補間
      const X = v1 * tx[i] + v * bx[i] + u1 * cLx + u * cRx - u * W;
      const Y = v1 * ty[i] + v * by[i] + u1 * cLy + u * cRy - cy0;
      const ww = h6 * X + h7 * Y + h8;
      let sx = (h0 * X + h1 * Y + h2) / ww, sy = (h3 * X + h4 * Y + h5) / ww;
      if (sx < 0) sx = 0; else if (sx > sw - 1.001) sx = sw - 1.001;
      if (sy < 0) sy = 0; else if (sy > sh - 1.001) sy = sh - 1.001;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      const p = (y0 * sw + x0) * 4, p2 = p + sw * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      od[o] = sd[p] * w00 + sd[p + 4] * w10 + sd[p2] * w01 + sd[p2 + 4] * w11;
      od[o + 1] = sd[p + 1] * w00 + sd[p + 5] * w10 + sd[p2 + 1] * w01 + sd[p2 + 5] * w11;
      od[o + 2] = sd[p + 2] * w00 + sd[p + 6] * w10 + sd[p2 + 2] * w01 + sd[p2 + 6] * w11;
      od[o + 3] = 255; o += 4;
    }
  }
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  cv.getContext('2d').putImageData(out, 0, 0);
  return cv;
}

/* ---------- 仕上げ ---------- */
// 紙の明るさのムラ（影・黄ばみ）を推定：小さく縮めて文字を消す（最大値フィルタ）→ ぼかす → 元の大きさに戻す
function background(cv) {
  const W = cv.width, H = cv.height, k = 64 / Math.max(W, H), w = Math.max(4, Math.round(W * k)), h = Math.max(4, Math.round(H * k));
  const s = document.createElement('canvas'); s.width = w; s.height = h;
  const sx = s.getContext('2d', { willReadFrequently: true }); sx.drawImage(cv, 0, 0, w, h);
  const img = sx.getImageData(0, 0, w, h), d = img.data, tmp = new Uint8ClampedArray(d.length);
  const pass = (src, dst, r, fn) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let acc = fn === 'max' ? 0 : 0, n = 0;
      for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
        const val = src[(yy * w + xx) * 4 + c]; if (fn === 'max') { if (val > acc) acc = val; } else { acc += val; n++; }
      }
      dst[(y * w + x) * 4 + c] = fn === 'max' ? acc : acc / n; dst[(y * w + x) * 4 + 3] = 255;
    }
  };
  pass(d, tmp, 2, 'max'); pass(tmp, d, 2, 'avg');
  sx.putImageData(img, 0, 0);
  const big = document.createElement('canvas'); big.width = W; big.height = H;
  const bx = big.getContext('2d', { willReadFrequently: true }); bx.imageSmoothingQuality = 'high'; bx.drawImage(s, 0, 0, W, H);
  const out = bx.getImageData(0, 0, W, H).data;
  free(s, big);
  return out;
}
function finish(cv, mode) {
  if (mode === 'color') return cv;
  const x = cv.getContext('2d', { willReadFrequently: true }), img = x.getImageData(0, 0, cv.width, cv.height), d = img.data, n = d.length;
  if (mode === 'gray') {
    for (let i = 0; i < n; i += 4) { const g = d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114; d[i] = d[i + 1] = d[i + 2] = g; }
  } else {
    const bg = background(cv);
    for (let i = 0; i < n; i += 4) for (let c = 0; c < 3; c++) {
      const v = d[i + c] * 255 / Math.max(40, bg[i + c]);            // 紙の色で割って白にそろえる
      d[i + c] = 255 - (255 - Math.min(255, v)) * 1.25;               // 文字を少し濃く
    }
    if (mode === 'bw') {
      const hist = new Uint32Array(256), N = n / 4;
      for (let i = 0; i < n; i += 4) { const g = (d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114) | 0; d[i] = g; hist[g]++; }
      const t = Math.min(220, Math.max(110, otsu(hist, N)));
      for (let i = 0; i < n; i += 4) { const v = d[i] > t ? 255 : 0; d[i] = d[i + 1] = d[i + 2] = v; }
    }
  }
  x.putImageData(img, 0, 0);
  return cv;
}
function rotate(cv, q) {                      // 90°×q 時計回り
  q = ((q % 4) + 4) % 4; if (!q) return cv;
  const o = document.createElement('canvas'), sw = q % 2;
  o.width = sw ? cv.height : cv.width; o.height = sw ? cv.width : cv.height;
  const x = o.getContext('2d'); x.translate(o.width / 2, o.height / 2); x.rotate(q * Math.PI / 2); x.drawImage(cv, -cv.width / 2, -cv.height / 2);
  return o;
}
function halves(cv) {
  const w = Math.floor(cv.width / 2);
  return [0, 1].map(i => { const o = document.createElement('canvas'); o.width = i ? cv.width - w : w; o.height = cv.height; o.getContext('2d').drawImage(cv, -i * w, 0); return o; });
}

/* ---------- 編集画面 ---------- */
const sed = $('sed'), ec = $('sedc'), ex = ec.getContext('2d');
let shot = null, Q = null, autoQ = null, view = null, drag = null;
const opt = { f: lsGet('scanFilter', 'shadow'), rot: 0, split: false, red: false };

function openEditor(cv) {
  shot = cv;
  autoQ = detect(cv, 0, 0, cv.width, cv.height, 480);
  Q = autoQ ? clone(autoQ) : insetQ(cv.width, cv.height);
  opt.rot = 0; opt.red = cam.redOn;
  editing = true; sed.classList.add('open'); paintOpts();
  requestAnimationFrame(layout);
  if (!autoQ) cam.toast('紙のふちが見つからなかったので、点を動かして合わせてください');
}
function closeEditor() { editing = false; sed.classList.remove('open'); free(shot, view && view.disp); shot = null; view = null; }
const clone = q => JSON.parse(JSON.stringify(q));
function layout() {
  if (!shot) return;
  const dpr = Math.min(2, devicePixelRatio || 1), W = ec.clientWidth, H = ec.clientHeight;
  ec.width = Math.round(W * dpr); ec.height = Math.round(H * dpr);
  const pad = 24, s = Math.min((W - pad * 2) / shot.width, (H - pad * 2) / shot.height);
  view = { dpr, W, H, s, ox: (W - shot.width * s) / 2, oy: (H - shot.height * s) / 2 };
  // 表示用の縮小画像（毎回フル解像度を描かないため）
  const dw = Math.max(1, Math.round(shot.width * s * dpr)), dh = Math.max(1, Math.round(shot.height * s * dpr));
  view.disp = document.createElement('canvas'); view.disp.width = dw; view.disp.height = dh;
  const vx = view.disp.getContext('2d'); vx.imageSmoothingQuality = 'high'; vx.drawImage(shot, 0, 0, dw, dh);
  draw();
}
const toScr = p => ({ x: view.ox + p.x * view.s, y: view.oy + p.y * view.s });
const toImg = (X, Y) => ({ x: Math.min(shot.width, Math.max(0, (X - view.ox) / view.s)), y: Math.min(shot.height, Math.max(0, (Y - view.oy) / view.s)) });
function handles() {
  return [
    ...Q.c.map((p, i) => ({ p, corner: i })),
    ...Q.t.map((p, i) => ({ p, edge: 't', i })), ...Q.b.map((p, i) => ({ p, edge: 'b', i })),
    ...Q.l.map((p, i) => ({ p, edge: 'l', i })), ...Q.r.map((p, i) => ({ p, edge: 'r', i }))
  ];
}
function draw() {
  if (!view) return;
  const { dpr, W, H } = view;
  ex.setTransform(dpr, 0, 0, dpr, 0, 0); ex.clearRect(0, 0, W, H);
  ex.drawImage(view.disp, view.ox, view.oy, shot.width * view.s, shot.height * view.s);
  const pts = outline(Q).map(toScr);
  // 紙の外側を暗くする
  ex.save(); ex.beginPath(); ex.rect(0, 0, W, H); pts.forEach((p, i) => i ? ex.lineTo(p.x, p.y) : ex.moveTo(p.x, p.y)); ex.closePath();
  ex.fillStyle = 'rgba(0,0,0,.45)'; ex.fill('evenodd'); ex.restore();
  ex.beginPath(); pts.forEach((p, i) => i ? ex.lineTo(p.x, p.y) : ex.moveTo(p.x, p.y)); ex.closePath();
  ex.lineWidth = 2.5; ex.strokeStyle = '#ffd60a'; ex.stroke();
  for (const hd of handles()) {
    const s = toScr(hd.p), r = hd.corner != null ? 13 : 9;
    ex.beginPath(); ex.arc(s.x, s.y, r, 0, Math.PI * 2);
    ex.fillStyle = drag && drag.p === hd.p ? '#ffd60a' : 'rgba(255,255,255,.9)'; ex.fill();
    ex.lineWidth = 3; ex.strokeStyle = '#ffd60a'; ex.stroke();
  }
  if (drag) loupe(drag.p);
}
// ドラッグ中は指で隠れる場所を拡大鏡で見せる
function loupe(p) {
  const s = toScr(p), R = 58, Z = 2.5, left = s.x > view.W / 2;
  const cx = left ? 16 + R : view.W - 16 - R, cy = 16 + R;
  ex.save(); ex.beginPath(); ex.arc(cx, cy, R, 0, Math.PI * 2); ex.clip();
  ex.fillStyle = '#000'; ex.fillRect(cx - R, cy - R, R * 2, R * 2);
  const k = R / (Z * view.s);                    // 画像上で見せる半径
  ex.drawImage(shot, p.x - k, p.y - k, k * 2, k * 2, cx - R, cy - R, R * 2, R * 2);
  ex.strokeStyle = '#ffd60a'; ex.lineWidth = 1.5;
  ex.beginPath(); ex.moveTo(cx - 10, cy); ex.lineTo(cx + 10, cy); ex.moveTo(cx, cy - 10); ex.lineTo(cx, cy + 10); ex.stroke();
  ex.restore();
  ex.beginPath(); ex.arc(cx, cy, R, 0, Math.PI * 2); ex.lineWidth = 3; ex.strokeStyle = '#fff'; ex.stroke();
}
// 角を動かしたら、その角に近い辺の点も一緒に動かす（辺の形を保つ）
const followers = ci => ({
  0: [['t', [.75, .5, .25]], ['l', [.5]]],
  1: [['t', [.25, .5, .75]], ['r', [.5]]],
  2: [['b', [.25, .5, .75]], ['r', [.5]]],
  3: [['b', [.75, .5, .25]], ['l', [.5]]]
}[ci]);
ec.addEventListener('pointerdown', e => {
  if (!view) return;
  const r = ec.getBoundingClientRect(), X = e.clientX - r.left, Y = e.clientY - r.top;
  let best = null, bd = 40;
  for (const hd of handles()) { const s = toScr(hd.p), d0 = Math.hypot(s.x - X, s.y - Y); if (d0 < bd) { bd = d0; best = hd; } }
  if (!best) return;
  const s = toScr(best.p);
  drag = { ...best, dx: s.x - X, dy: s.y - Y };
  ec.setPointerCapture(e.pointerId); draw();
});
ec.addEventListener('pointermove', e => {
  if (!drag) return;
  const r = ec.getBoundingClientRect(), np = toImg(e.clientX - r.left + drag.dx, e.clientY - r.top + drag.dy);
  const ddx = np.x - drag.p.x, ddy = np.y - drag.p.y;
  if (drag.corner != null) for (const [k, ws] of followers(drag.corner)) Q[k].forEach((p, i) => { p.x += ddx * ws[i]; p.y += ddy * ws[i]; });
  drag.p.x = np.x; drag.p.y = np.y;
  draw();
});
const endDrag = () => { if (drag) { drag = null; draw(); } };
ec.addEventListener('pointerup', endDrag); ec.addEventListener('pointercancel', endDrag);
addEventListener('resize', () => { if (editing) layout(); });

function paintOpts() {
  for (const b of $('sflt').children) b.classList.toggle('on', b.dataset.f === opt.f);
  $('ssplit').classList.toggle('on', opt.split);
  $('sred').classList.toggle('on', opt.red);
  $('srot').textContent = '回転' + (opt.rot ? ' ' + opt.rot * 90 + '°' : '');
}
$('sflt').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; opt.f = b.dataset.f; lsSet('scanFilter', opt.f); paintOpts(); });
$('srot').addEventListener('click', () => { opt.rot = (opt.rot + 1) % 4; paintOpts(); });
$('ssplit').addEventListener('click', () => { opt.split = !opt.split; paintOpts(); cam.toast(opt.split ? '左右2ページに分けて追加します' : '1ページとして追加します'); });
$('sred').addEventListener('click', () => { opt.red = !opt.red; paintOpts(); });
$('sstraight').addEventListener('click', () => { Q = straightQ(Q.c); draw(); });
$('sauto').addEventListener('click', () => { if (autoQ) { Q = clone(autoQ); draw(); } else cam.toast('紙のふちを自動で見つけられませんでした'); });
$('sretake').addEventListener('click', closeEditor);
$('sadd').addEventListener('click', async () => {
  if (!shot) return;
  busy(true); await paint();
  try {
    let cv = flatten(shot, Q);
    const step = next => { if (next !== cv) free(cv); cv = next; };
    if (opt.red) step(cam.redApply(cv));          // 赤の判定には色が必要なので仕上げより先に
    step(finish(cv, opt.f));
    step(rotate(cv, opt.rot));
    const list = opt.split ? halves(cv) : [cv];
    if (opt.split) free(cv);
    for (const c of list) { await addPage(c); free(c); }
    closeEditor();
    cam.toast(list.length > 1 ? `2ページ追加しました（全${pages.length}ページ）` : `${pages.length}ページ目を追加しました`);
  } catch (err) {
    cam.toast('補正に失敗しました：' + err.message);
  } finally { busy(false); }
});

/* ---------- ページの保存（IndexedDB） ---------- */
let db = null, pages = [];
function idb() {
  return new Promise(res => {
    try {
      const rq = indexedDB.open('webcamera-scan', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('pages', { keyPath: 'id', autoIncrement: true });
      rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
const tx = (mode, fn) => new Promise(res => {
  if (!db) return res(null);
  const t = db.transaction('pages', mode), st = t.objectStore('pages'), r = fn(st);
  t.oncomplete = () => res(r && r.result); t.onerror = () => res(null);
});
const toBlob = cv => new Promise(r => cv.toBlob(r, 'image/jpeg', .9));
async function wrap(rec) {
  rec.bytes = new Uint8Array(await rec.blob.arrayBuffer());
  rec.url = URL.createObjectURL(rec.blob);
  return rec;
}
async function addPage(cv) {
  const blob = await toBlob(cv);
  const rec = { order: pages.length ? pages[pages.length - 1].order + 1 : 1, blob, w: cv.width, h: cv.height };
  const id = await tx('readwrite', st => st.add({ order: rec.order, blob, w: rec.w, h: rec.h }));
  rec.id = id ?? ('m' + Date.now() + Math.random());
  pages.push(await wrap(rec));
  paintCount();
}
const persist = p => tx('readwrite', st => st.put({ id: p.id, order: p.order, blob: p.blob, w: p.w, h: p.h }));
async function loadPages() {
  db = await idb();
  const all = (await tx('readonly', st => st.getAll())) || [];
  all.sort((a, b) => a.order - b.order);
  pages = await Promise.all(all.map(wrap));
  paintCount();
}
function paintCount() {
  const pc = $('pc'); pc.textContent = pages.length; pc.classList.toggle('has', pages.length > 0);
  if (on && pages.length) thumb.src = pages[pages.length - 1].url;
}

/* ---------- ページ一覧 ---------- */
const spg = $('spg');
let fmt = 'img';
function openPages() { fmt = 'img'; paintFmt(); renderPages(); spg.classList.add('open'); editing = true; }
function closePages() { spg.classList.remove('open'); editing = false; paintCount(); }
function renderPages() {
  $('sptitle').textContent = `スキャン ${pages.length}ページ`;
  $('spl').innerHTML = pages.length ? pages.map((p, i) => `
    <figure data-i="${i}">
      <img src="${p.url}" alt="${i + 1}ページ目">
      <figcaption><span>${i + 1}</span><span>${p.w}×${p.h}</span></figcaption>
      <div class="pb"><button data-a="l" aria-label="前へ">←</button><button data-a="r" aria-label="後ろへ">→</button><button data-a="rot">回転</button><button data-a="del">削除</button></div>
    </figure>`).join('') : '<p class="empty">まだページがありません</p>';
  $('spsave').disabled = $('spclear').disabled = !pages.length;
}
$('spl').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.closest('figure').dataset.i, p = pages[i], a = b.dataset.a;
  if (a === 'l' || a === 'r') {
    const j = a === 'l' ? i - 1 : i + 1; if (j < 0 || j >= pages.length) return;
    const q = pages[j];[p.order, q.order] = [q.order, p.order];[pages[i], pages[j]] = [q, p];
    await persist(p); await persist(q);
  } else if (a === 'rot') {
    const bmp = await createImageBitmap(p.blob), c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
    const r = rotate(c, 1); p.blob = await toBlob(r); p.w = r.width; p.h = r.height; free(c, r); bmp.close?.();
    URL.revokeObjectURL(p.url); await wrap(p); await persist(p);
  } else if (a === 'del') {
    pages.splice(i, 1); URL.revokeObjectURL(p.url);
    await tx('readwrite', st => st.delete(p.id));
  }
  renderPages();
});
function paintFmt() {
  for (const b of document.querySelectorAll('#spg .seg button')) { const s = b.dataset.fmt === fmt; b.classList.toggle('on', s); b.setAttribute('aria-checked', s); }
}
document.querySelector('#spg .seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { fmt = b.dataset.fmt; paintFmt(); } });
$('spclose').addEventListener('click', closePages);
$('spclear').addEventListener('click', async () => {
  if ($('spclear').dataset.sure !== '1') {                    // 2回押して確定（誤操作防止）
    $('spclear').dataset.sure = '1'; $('spclear').textContent = 'もう一度押すと全部消えます';
    setTimeout(() => { $('spclear').dataset.sure = ''; $('spclear').textContent = 'すべて削除'; }, 2500);
    return;
  }
  pages.forEach(p => URL.revokeObjectURL(p.url)); pages = [];
  await tx('readwrite', st => st.clear());
  $('spclear').dataset.sure = ''; $('spclear').textContent = 'すべて削除';
  renderPages(); paintCount();
});

/* ---------- 書き出し ----------
   iPhone は共有画面（タップ直後でないと開けないので、ここは同期処理だけで作る）、それ以外はダウンロード */
function baseName() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `SCAN_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
// JPEG をそのまま埋め込むだけの最小限の PDF。ページの大きさは長辺を A4 の長辺（297mm）にそろえ、縦横比は写真のまま
function buildPdf(list) {
  const enc = new TextEncoder(), parts = [], offs = [];
  let size = 0;
  const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
  const obj = (n, body) => { offs[n] = size; put(`${n} 0 obj\n`); body(); put('\nendobj\n'); };
  put('%PDF-1.4\n'); put(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));   // 2行目はバイナリを含む印
  const n = list.length, kids = list.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  list.forEach((p, i) => {
    const pn = 3 + i * 3, k = 841.89 / Math.max(p.w, p.h), W = +(p.w * k).toFixed(2), H = +(p.h * k).toFixed(2);
    const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(pn, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${pn + 2} 0 R >> >> /Contents ${pn + 1} 0 R >>`));
    obj(pn + 1, () => put(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(pn + 2, () => { put(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`); put(p.bytes); put('\nendstream'); });
  });
  const total = 3 + n * 3, xref = size;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  put(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
$('spsave').addEventListener('click', () => {
  if (!pages.length) return;
  const base = baseName();
  let files;
  if (fmt === 'pdf') files = [new File([buildPdf(pages)], base + '.pdf', { type: 'application/pdf' })];
  else files = pages.map((p, i) => new File([p.blob], `${base}_${String(i + 1).padStart(3, '0')}.jpg`, { type: 'image/jpeg' }));
  if (IOS && navigator.canShare && navigator.canShare({ files })) {
    navigator.share({ files }).catch(() => {});
  } else {
    files.forEach((f, i) => setTimeout(() => cam.download(f, f.name), i * 350));
    cam.toast(fmt === 'pdf' ? 'PDFを保存しました' : `${files.length}枚の画像を保存しました`);
  }
});

/* ---------- モード切替と撮影 ---------- */
const btn = $('scanBtn');
let normalThumb = '';
function setOn(v) {
  on = v;
  document.body.classList.toggle('scan', on);
  btn.textContent = 'スキャン' + (on ? ' ON' : ''); btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', on);
  lsSet('scanOn', on ? '1' : '0');
  if (on) { normalThumb = thumb.getAttribute('src') || ''; paintCount(); live(); }
  else { clearTimeout(liveT); liveQ = null; ox.clearRect(0, 0, ov.width, ov.height); if (normalThumb) thumb.src = normalThumb; else thumb.removeAttribute('src'); }
}
btn.addEventListener('click', () => { setOn(!on); cam.toast(on ? '紙や本を画面に入れて撮影してください' : '通常のカメラに戻しました'); });

window.scanHook = {
  shutter() {
    if (!on) return false;
    const cv = cam.grab();
    if (cv) openEditor(cv);
    return true;
  },
  thumb() {
    if (!on) return false;
    openPages();
    return true;
  }
};
// テスト・デバッグ用
window.__scan = { detect, flatten, finish, buildPdf, straightQ, get pages() { return pages; }, get Q() { return Q; }, set Q(q) { Q = q; draw(); } };

loadPages().then(() => { if (lsGet('scanOn', '0') === '1') setOn(true); });
})();
