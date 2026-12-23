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

/* 紙のふち Q = { c:[左上,右上,右下,左下], t:[上辺の点×5], b:[下辺×5], l:[左辺×1], r:[右辺×1], g:のどの点の番号 or null }
   見開きのときは上下の辺の真ん中の点（g=2）を「のど」に置き、補正後ののどがまっすぐ縦になるようにする */
const DEF_U = [1, 2, 3, 4, 5].map(i => i / 6);
const gutterU = g => [g / 3, g * 2 / 3, g, g + (1 - g) / 3, g + (1 - g) * 2 / 3];
function straightQ(c) {
  return {
    c: c.map(p => ({ ...p })),
    t: DEF_U.map(k => lerp(c[0], c[1], k)),
    b: DEF_U.map(k => lerp(c[3], c[2], k)),
    l: [lerp(c[0], c[3], .5)],
    r: [lerp(c[1], c[2], .5)],
    g: null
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

// 点を通るなめらかな曲線（centripetal Catmull-Rom：のどのような鋭い曲がりでも行き過ぎない）
// 戻り値の i*seg 番目は必ず pts[i] になる
function spline(pts, seg = 24) {
  const n = pts.length, out = [];
  if (n < 2) return pts.map(p => ({ ...p }));
  const ext = [{ x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y }, ...pts, { x: 2 * pts[n - 1].x - pts[n - 2].x, y: 2 * pts[n - 1].y - pts[n - 2].y }];
  const kn = (a, b) => Math.max(1e-4, Math.sqrt(dist(a, b)));
  const mix = (a, b, ta, tb, t) => { const k = (t - ta) / (tb - ta); return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }; };
  for (let i = 0; i < n - 1; i++) {
    const P0 = ext[i], P1 = ext[i + 1], P2 = ext[i + 2], P3 = ext[i + 3];
    const t0 = 0, t1 = t0 + kn(P0, P1), t2 = t1 + kn(P1, P2), t3 = t2 + kn(P2, P3);
    for (let k = 0; k < seg; k++) {
      const t = t1 + (t2 - t1) * k / seg;
      const A1 = mix(P0, P1, t0, t1, t), A2 = mix(P1, P2, t1, t2, t), A3 = mix(P2, P3, t2, t3, t);
      const B1 = mix(A1, A2, t0, t2, t), B2 = mix(A2, A3, t1, t3, t);
      out.push(mix(B1, B2, t1, t2, t));
    }
  }
  out.push({ ...pts[n - 1] });
  return out;
}
// iPhone の Safari は canvas のメモリ上限が厳しいので、使い終わった canvas はすぐ解放する
const free = (...cs) => cs.forEach(c => { if (c) { c.width = 0; c.height = 0; } });
const arcLen = pts => { let L = 0; for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]); return L; };
// 点列上で、長さの割合 f（0〜1）の位置の点
function atLen(pts, f) {
  const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + dist(pts[i - 1], pts[i]));
  const L = f * acc[acc.length - 1]; let i = 1;
  while (i < acc.length - 1 && acc[i] < L) i++;
  const s = acc[i] - acc[i - 1] || 1;
  return lerp(pts[i - 1], pts[i], (L - acc[i - 1]) / s);
}
const resample = (pts, n) => Array.from({ length: n }, (_, i) => atLen(pts, i / (n - 1)));

/* ---------- 紙の検出 ----------
   1. 2 通りの方法で「紙らしい領域」を作り、四角形への当てはまりが良い方を使う
      A: 明るくて色の薄いところ（白〜クリーム色の紙）。本の表紙や机の色に左右されにくい
      B: 画面のふち（背景）の色との差。色紙や、紙が背景より暗いとき用
   2. 領域を囲む最小の長方形から紙の向きを求め、その向きで四隅を決める（斜めに置いた紙にも対応）
   3. 四隅を結ぶ線から外向きに光線を伸ばし、領域の境目を辺の形として拾う
   4. 撮影後は元の解像度で、辺に垂直な方向の明るさの変化からふちの位置を細かく合わせ直し、
      角は合わせ直した辺の直線どうしの交点にする（角が折れたり指で隠れていても安定）
   5. 見開きは上下の辺の「のど」のくぼみを見つけて、そこに点を置く */
const dc = document.createElement('canvas'), dx = dc.getContext('2d', { willReadFrequently: true });
function otsu(hist, total, lo = 0, hi = 256) {
  if (lo || hi !== 256) { total = 0; for (let i = lo; i < hi; i++) total += hist[i]; }
  let sum = 0; for (let i = lo; i < hi; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = lo;
  for (let i = lo; i < hi; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; th = i; }
  }
  return th;
}
const med = a => { const b = Array.from(a).sort((p, q) => p - q); return b[b.length >> 1]; };

// 3×3 の多数決でざらつきを取り、ふちからつながる背景以外（＝紙と、その中の文字などの穴）を 1 にして、最大の塊だけ残す
function largest(m0, w, h) {
  const N = w * h, m = new Uint8Array(N);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    m[i] = (m0[i - w - 1] + m0[i - w] + m0[i - w + 1] + m0[i - 1] + m0[i] + m0[i + 1] + m0[i + w - 1] + m0[i + w] + m0[i + w + 1]) >= 5 ? 1 : 0;
  }
  const lab = new Int32Array(N), q = new Int32Array(N);
  let qh = 0, qt = 0;
  const seed = i => { if (!m[i] && !lab[i]) { lab[i] = -1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (qh < qt) { const i = q[qh++], x = i % w; if (x > 0) seed(i - 1); if (x < w - 1) seed(i + 1); if (i >= w) seed(i - w); if (i < N - w) seed(i + w); }
  const areas = [0]; let L = 0;
  for (let s0 = 0; s0 < N; s0++) {
    if (lab[s0]) continue;
    L++; let a = 0; qh = 0; qt = 0; q[qt++] = s0; lab[s0] = L;
    while (qh < qt) {
      const i = q[qh++], x = i % w; a++;
      if (x > 0 && !lab[i - 1]) { lab[i - 1] = L; q[qt++] = i - 1; }
      if (x < w - 1 && !lab[i + 1]) { lab[i + 1] = L; q[qt++] = i + 1; }
      if (i >= w && !lab[i - w]) { lab[i - w] = L; q[qt++] = i - w; }
      if (i < N - w && !lab[i + w]) { lab[i + w] = L; q[qt++] = i + w; }
    }
    areas.push(a);
  }
  const order = areas.map((a, i) => i).slice(1).sort((p, q) => areas[q] - areas[p]);
  const l1 = order[0], l2 = order[1];
  const comp = new Uint8Array(N); let area = areas[l1] || 0;
  for (let i = 0; i < N; i++) comp[i] = lab[i] === l1 ? 1 : 0;
  // 見開き：のどの影で左右のページが分かれることがある。同じくらいの大きさで近くにあれば 1 つにまとめる
  if (l2 && areas[l2] > areas[l1] * .35) {
    const r = Math.max(2, Math.round(Math.min(w, h) * .08)), near = dilate(comp, w, h, r);
    let touch = false; for (let i = 0; i < N && !touch; i++) if (lab[i] === l2 && near[i]) touch = true;
    if (touch) { for (let i = 0; i < N; i++) if (lab[i] === l2) comp[i] = 1; area += areas[l2]; }
  }
  return { comp, area };
}
// 正方形の範囲での膨張（行→列の 2 回に分けて速く）
function dilate(m, w, h, r) {
  const t = new Uint8Array(m.length), o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) { let last = -1e9; for (let x = 0; x < w; x++) { if (m[y * w + x]) last = x; if (x - last <= r) t[y * w + x] = 1; } last = 1e9; for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) last = x; if (last - x <= r) t[y * w + x] = 1; } }
  for (let x = 0; x < w; x++) { let last = -1e9; for (let y = 0; y < h; y++) { if (t[y * w + x]) last = y; if (y - last <= r) o[y * w + x] = 1; } last = 1e9; for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) last = y; if (last - y <= r) o[y * w + x] = 1; } }
  return o;
}
// 塊の凸包（各行の左端・右端から）
function hullOf(comp, w, h) {
  const P = [];
  for (let y = 0; y < h; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < w; x++) if (comp[y * w + x]) { if (a < 0) a = x; b = x; }
    if (a >= 0) { P.push({ x: a, y }); if (b !== a) P.push({ x: b + 1, y }); }
  }
  P.sort((p, q) => p.x - q.x || p.y - q.y);
  const cr = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
// 凸包を囲む面積最小の長方形の傾き（−45°〜45°）
function orientation(H) {
  let best = Infinity, phi = 0;
  for (let i = 0; i < H.length; i++) {
    const a = H[i], b = H[(i + 1) % H.length], th = Math.atan2(b.y - a.y, b.x - a.x), c = Math.cos(th), s = Math.sin(th);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of H) { const X = p.x * c + p.y * s, Y = -p.x * s + p.y * c; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    const A = (x1 - x0) * (y1 - y0); if (A < best) { best = A; phi = th; }
  }
  const q = Math.PI / 2; phi = ((phi % q) + q) % q; if (phi > q / 2) phi -= q;
  return phi;
}
// 傾きを打ち消した座標で x+y, x−y が最大・最小の点を四隅とする
function cornersOf(H, phi) {
  const c = Math.cos(phi), s = Math.sin(phi);
  let tl, tr, br, bl, a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const p of H) {
    const X = p.x * c + p.y * s, Y = -p.x * s + p.y * c, a = X + Y, b = X - Y;
    if (a < a0) { a0 = a; tl = p; } if (a > a1) { a1 = a; br = p; } if (b > b1) { b1 = b; tr = p; } if (b < b0) { b0 = b; bl = p; }
  }
  return [tl, tr, br, bl];
}
const polyArea = P => { let A = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; A += a.x * b.y - b.x * a.y; } return Math.abs(A) / 2; };

// 角どうしを結ぶ線から外向きの光線で、塊のふちを拾う（辺ごとに n 点）
function rayEdges(comp, w, h, C, n = 25) {
  const cx = (C[0].x + C[1].x + C[2].x + C[3].x) / 4, cy = (C[0].y + C[1].y + C[2].y + C[3].y) / 4;
  const inside = (x, y) => { const X = Math.round(x), Y = Math.round(y); return X >= 0 && Y >= 0 && X < w && Y < h && comp[Y * w + X] === 1; };
  const maxd = Math.min(w, h) * .25;
  const edge = (a, b) => {
    const L = dist(a, b) || 1; let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
    const out = [];
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1), P = lerp(a, b, u);
      if (i === 0 || i === n - 1) { out.push(P); continue; }
      let t = 0;
      if (inside(P.x, P.y)) { while (t < maxd && inside(P.x + nx * (t + .5), P.y + ny * (t + .5))) t += .5; t += .25; }
      else { while (t > -maxd && !inside(P.x + nx * t, P.y + ny * t)) t -= .5; t = t <= -maxd ? NaN : t - .25; }
      out.push({ x: P.x + nx * t, y: P.y + ny * t, t, nx, ny, P });
    }
    // 光線が塊に当たらなかった所（のどのすき間など）は前後から補間
    for (let i = 1; i < n - 1; i++) if (isNaN(out[i].t)) {
      let a = i - 1; while (a > 0 && isNaN(out[a].t)) a--; let b = i + 1; while (b < n - 1 && isNaN(out[b].t)) b++;
      const ta = a > 0 ? out[a].t : 0, tb = b < n - 1 ? out[b].t : 0, t = ta + (tb - ta) * (i - a) / (b - a), o = out[i];
      out[i] = { x: o.P.x + o.nx * t, y: o.P.y + o.ny * t, t };
    }
    return out.map(p => ({ x: p.x, y: p.y }));
  };
  return { top: edge(C[0], C[1]), right: edge(C[1], C[2]), bottom: edge(C[3], C[2]), left: edge(C[0], C[3]) };
}

// 画像の一部（sx,sy,sw,sh）から、辺の点列 E = {top,bottom,left,right}（元の座標）を粗く求める
function coarse(src, sx, sy, sw, sh, maxSide) {
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const w = Math.max(16, Math.round(sw * k)), h = Math.max(16, Math.round(sh * k)), N = w * h;
  dc.width = w; dc.height = h;
  dx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  const d = dx.getImageData(0, 0, w, h).data;
  // A: 明るくて色の薄いところ
  const V = new Uint8Array(N), S = new Float32Array(N), hv = new Uint32Array(256);
  for (let i = 0; i < N; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    V[i] = mx; S[i] = mx ? (mx - mn) / mx : 0; hv[mx]++;
  }
  // しきい値は 2 段階で試す（1 段目は文字と紙を分けてしまうことがあるので、明るい側をもう一度分ける）
  const tv1 = Math.max(90, otsu(hv, N)), tv2 = Math.max(tv1 + 8, otsu(hv, 0, tv1 + 1, 256));
  const maskA = tv => { const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = V[i] > tv && S[i] < .3 ? 1 : 0; return m; };
  // B: 背景（画面のふち）の色との差。照明のムラ（片側が明るい・暗い）に合わせ、背景の色を x,y の一次式で近似する
  const S9 = [0, 0, 0, 0, 0, 0, 0, 0, 0], RHS = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const take = (x, y) => {
    const i = (y * w + x) * 4, u = x / w - .5, v = y / h - .5, f = [u, v, 1];
    for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) S9[a * 3 + b] += f[a] * f[b]; for (let c = 0; c < 3; c++) RHS[c][a] += f[a] * d[i + c]; }
  };
  for (let x = 0; x < w; x++) { take(x, 0); take(x, 1); take(x, h - 1); take(x, h - 2); }
  for (let y = 0; y < h; y++) { take(0, y); take(1, y); take(w - 1, y); take(w - 2, y); }
  const plane = [0, 1, 2].map(c => solve([[S9[0], S9[1], S9[2]], [S9[3], S9[4], S9[5]], [S9[6], S9[7], S9[8]]], RHS[c].slice()));
  const df = new Uint16Array(N), hd = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    const v = y / h - .5;
    for (let x = 0; x < w; x++) {
      const u = x / w - .5, i = y * w + x; let s = 0;
      for (let c = 0; c < 3; c++) { const pl = plane[c]; s += Math.abs(d[i * 4 + c] - (pl[0] * u + pl[1] * v + pl[2])); }
      df[i] = s; hd[Math.min(255, (s / 3) | 0)]++;
    }
  }
  const td1 = otsu(hd, N), td2 = otsu(hd, 0, 0, td1);
  const maskB = t => { const m = new Uint8Array(N), th = Math.max(30, t * 3); for (let i = 0; i < N; i++) m[i] = df[i] > th ? 1 : 0; return m; };

  // 四角形への当てはまり（塊の面積 ÷ 四隅で作る四角形の面積）が 1 に近い方を使う
  // 辺の内側と外側の明るさの差（4 辺それぞれの中央値の最小）。照明のムラで分かれただけの境目は差が小さい
  const contrast = E => {
    const C = [E.top[0], E.top[E.top.length - 1], E.bottom[E.bottom.length - 1], E.bottom[0]];
    const cx = (C[0].x + C[1].x + C[2].x + C[3].x) / 4, cy = (C[0].y + C[1].y + C[2].y + C[3].y) / 4;
    const at = (x, y) => { const X = Math.min(w - 1, Math.max(0, Math.round(x))), Y = Math.min(h - 1, Math.max(0, Math.round(y))); return V[Y * w + X]; };
    let worst = Infinity;
    for (const key of ['top', 'bottom', 'left', 'right']) {
      const P = E[key], diffs = [];
      for (let i = 2; i < P.length - 2; i++) {
        let tx = P[i + 1].x - P[i - 1].x, ty = P[i + 1].y - P[i - 1].y; const l = Math.hypot(tx, ty) || 1;
        let nx = -ty / l, ny = tx / l; if ((P[i].x - cx) * nx + (P[i].y - cy) * ny < 0) { nx = -nx; ny = -ny; }
        diffs.push(Math.abs(at(P[i].x - nx * 3, P[i].y - ny * 3) - at(P[i].x + nx * 3, P[i].y + ny * 3)));
      }
      worst = Math.min(worst, med(diffs));
    }
    return worst;
  };
  let best = null, good = null;
  const cands = [['A', () => maskA(tv1)], ['A', () => maskA(tv2)], ['B', () => maskB(td1)], ['B', () => maskB(td2)]];
  for (const [mode, mk] of cands) {
    const { comp, area } = largest(mk(), w, h);
    if (area < N * .08 || area > N * .97) continue;
    const H = hullOf(comp, w, h); if (H.length < 4) continue;
    const C = cornersOf(H, orientation(H)), qa = polyArea(C);
    if (qa < N * .05) continue;
    const fit = Math.abs(1 - area / qa) + Math.abs(1 - polyArea(H) / qa) * .5;
    if (fit > .35) continue;
    const E = rayEdges(comp, w, h, C);
    if (contrast(E) < 12) continue;
    const cand = { fit, E, mode };
    if (fit < .2) { good = cand; break; }    // 十分に四角く見つかれば、その候補を使う（紙らしさ → 背景との差 の順）
    if (!best || fit < best.fit) best = cand;
  }
  best = good || best;
  if (!best) return null;
  const E = best.E;
  const back = p => ({ x: sx + (p.x + .5) / k, y: sy + (p.y + .5) / k });
  for (const key in E) E[key] = E[key].map(back);
  E.mode = best.mode;
  return E;
}

/* 撮影後の合わせ直し：辺の点ごとに、辺に垂直な線上の明るさを調べ、
   紙（内側）から外側へ明るさが一番大きく変わる位置にふちを動かす。外れ値は中央値で除き、
   角は辺の端の部分に当てはめた直線どうしの交点にする */
function refine(img, E0) {
  const E = E0;
  const W = img.width, H = img.height;
  const d = img.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const g = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  const gv = (x, y) => {
    if (x < 0) x = 0; else if (x > W - 1.001) x = W - 1.001;
    if (y < 0) y = 0; else if (y > H - 1.001) y = H - 1.001;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * W + x0;
    return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + W] * (1 - fx) + g[i + W + 1] * fx) * fy;
  };
  const diag = Math.hypot(W, H), Rr = Math.max(10, Math.round(diag * .014));
  const C0 = [E.top[0], E.top[E.top.length - 1], E.bottom[E.bottom.length - 1], E.bottom[0]];
  const cx = C0.reduce((s, p) => s + p.x, 0) / 4, cy = C0.reduce((s, p) => s + p.y, 0) / 4;
  const out = {}, M = 64;
  for (const key of ['top', 'bottom', 'left', 'right']) {
    const P = resample(E[key], M), N = [], prof = [];
    for (let i = 1; i < M - 1; i++) {
      let tx = P[i + 1].x - P[i - 1].x, ty = P[i + 1].y - P[i - 1].y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      let nx = -ty, ny = tx; if ((P[i].x - cx) * nx + (P[i].y - cy) * ny < 0) { nx = -nx; ny = -ny; }
      N[i] = { nx, ny };
      const pr = new Float32Array(2 * Rr + 1);
      for (let t = -Rr; t <= Rr; t++) {
        let s = 0; for (const o of [-3, 0, 3]) s += gv(P[i].x + nx * t + tx * o, P[i].y + ny * t + ty * o);
        pr[t + Rr] = s / 3;
      }
      prof[i] = pr;
    }
    // 紙が背景より明るいか暗いか（辺全体の多数決）
    let vote = 0;
    for (let i = 1; i < M - 1; i++) { let a = 0, b = 0; for (let t = 0; t < Rr / 2; t++) { a += prof[i][t]; b += prof[i][2 * Rr - t]; } vote += a > b ? 1 : -1; }
    const sgn = vote >= 0 ? 1 : -1;            // 1: 内側（t<0）が明るい
    const off = new Array(M).fill(NaN);
    for (let i = 1; i < M - 1; i++) {
      const pr = prof[i];
      if (E.mode === 'A' && sgn > 0) {
        // 紙の明るさ（内側の明るい所）からはっきり暗くなり、そのまま外側までずっと暗いままの最初の位置。
        // 本の小口（ページの束の側面）や表紙のふちは紙より少し暗いので、そこで止まる
        const ins = Array.from(pr.slice(0, Rr)).sort((p, q) => p - q), paper = ins[Math.floor(ins.length * .85)];
        const outLv = Math.min(...pr.slice(Rr + Math.floor(Rr / 2)));
        if (paper - outLv < 18) continue;
        const thr = paper - Math.max(10, (paper - outLv) * .15);
        let t0 = null;
        for (let t = Rr; t >= -Rr; t--) { if (pr[t + Rr] >= thr) { t0 = t; break; } }
        if (t0 == null || t0 >= Rr) continue;
        const a = pr[t0 + Rr], b = pr[t0 + Rr + 1];
        off[i] = t0 + (a - thr) / Math.max(1e-3, a - b);
        continue;
      }
      let bt = 0, bs = 0;
      for (let t = -Rr + 1; t < Rr; t++) {
        const sc = sgn * (pr[t + Rr - 1] - pr[t + Rr + 1]) * (1 - .35 * (t / Rr) * (t / Rr));
        if (sc > bs) { bs = sc; bt = t; }
      }
      if (bs < 8) continue;
      // 放物線あてはめで 1px 未満まで
      const f = t => sgn * (pr[t + Rr - 1] - pr[t + Rr + 1]);
      let sub = 0;
      if (bt > -Rr + 1 && bt < Rr - 1) { const a = f(bt - 1), b = f(bt), c = f(bt + 1), den = a - 2 * b + c; if (den < 0) sub = Math.max(-.5, Math.min(.5, .5 * (a - c) / den)); }
      off[i] = bt + sub;
    }
    const valid = off.filter(v => !isNaN(v)).length;
    if (valid < (M - 2) * .4) { out[key] = P; continue; }
    // 外れ値を中央値で除き、抜けを線形補間、軽くならす
    const filled = off.slice();
    for (let i = 1; i < M - 1; i++) {
      const win = []; for (let j = i - 3; j <= i + 3; j++) if (j >= 1 && j < M - 1 && !isNaN(off[j])) win.push(off[j]);
      filled[i] = win.length >= 3 ? med(win) : NaN;
    }
    for (let i = 1; i < M - 1; i++) if (isNaN(filled[i])) {
      let a = i - 1; while (a >= 1 && isNaN(filled[a])) a--; let b = i + 1; while (b < M - 1 && isNaN(filled[b])) b++;
      filled[i] = a >= 1 && b < M - 1 ? filled[a] + (filled[b] - filled[a]) * (i - a) / (b - a) : a >= 1 ? filled[a] : b < M - 1 ? filled[b] : 0;
    }
    const Pn = P.map(p => ({ ...p }));
    for (let i = 1; i < M - 1; i++) {
      const s = (filled[Math.max(1, i - 1)] + filled[i] * 2 + filled[Math.min(M - 2, i + 1)]) / 4;
      Pn[i] = { x: P[i].x + N[i].nx * s, y: P[i].y + N[i].ny * s };
    }
    out[key] = Pn;
  }
  // 角：辺の端 20% に直線を当てはめて交点を取る
  const fit = pts => {
    const n = pts.length, mx = pts.reduce((s, p) => s + p.x, 0) / n, my = pts.reduce((s, p) => s + p.y, 0) / n;
    let sxx = 0, sxy = 0, syy = 0; for (const p of pts) { sxx += (p.x - mx) ** 2; sxy += (p.x - mx) * (p.y - my); syy += (p.y - my) ** 2; }
    const th = .5 * Math.atan2(2 * sxy, sxx - syy); return { x: mx, y: my, dx: Math.cos(th), dy: Math.sin(th) };
  };
  const cross = (A, B) => {
    const den = A.dx * B.dy - A.dy * B.dx; if (Math.abs(den) < .2) return null;
    const t = ((B.x - A.x) * B.dy - (B.y - A.y) * B.dx) / den; return { x: A.x + A.dx * t, y: A.y + A.dy * t };
  };
  const head = k => fit(out[k].slice(1, 8)), tail = k => fit(out[k].slice(M - 8, M - 1));
  const C = [cross(head('top'), head('left')), cross(tail('top'), head('right')), cross(tail('bottom'), tail('right')), cross(head('bottom'), tail('left'))];
  const lim = diag * .05;
  C.forEach((p, i) => { if (!p || dist(p, C0[i]) > lim) C[i] = C0[i]; });
  out.top[0] = out.left[0] = C[0]; out.top[M - 1] = out.right[0] = C[1];
  out.bottom[M - 1] = out.right[M - 1] = C[2]; out.bottom[0] = out.left[M - 1] = C[3];
  return out;
}

// 辺の点列から、のど（見開きの真ん中のくぼみ）を探す。戻り値 {u: 長さの割合, prom: くぼみの深さ}
function gutterOf(pts, center) {
  const a = pts[0], b = pts[pts.length - 1], L = dist(a, b) || 1;
  let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  if ((center.x - mx) * nx + (center.y - my) * ny < 0) { nx = -nx; ny = -ny; }     // 内向き
  const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + dist(pts[i - 1], pts[i]));
  const T = acc[acc.length - 1] || 1, f = acc.map(v => v / T), dd = pts.map(p => (p.x - a.x) * nx + (p.y - a.y) * ny);
  let gi = -1;
  for (let i = 0; i < pts.length; i++) if (f[i] >= .3 && f[i] <= .7 && (gi < 0 || dd[i] > dd[gi])) gi = i;
  if (gi < 0) return { u: .5, prom: 0, L };
  let mL = Infinity, mR = Infinity;
  for (let i = 0; i < pts.length; i++) { if (f[i] > .05 && f[i] < f[gi] - .1) mL = Math.min(mL, dd[i]); if (f[i] > f[gi] + .1 && f[i] < .95) mR = Math.min(mR, dd[i]); }
  return { u: f[gi], prom: dd[gi] - Math.max(mL, mR), L };
}

// 辺の点列 E から Q（調整画面の点）を作る
function toQ(E) {
  const c = [E.top[0], E.top[E.top.length - 1], E.bottom[E.bottom.length - 1], E.bottom[0]];
  const center = { x: (c[0].x + c[1].x + c[2].x + c[3].x) / 4, y: (c[0].y + c[1].y + c[2].y + c[3].y) / 4 };
  const gt = gutterOf(E.top, center), gb = gutterOf(E.bottom, center);
  const spread = gt.prom > gt.L * .012 && gb.prom > gb.L * .006 && Math.abs(gt.u - gb.u) < .1;
  return {
    c: c.map(p => ({ ...p })),
    t: (spread ? gutterU(gt.u) : DEF_U).map(u => atLen(E.top, u)),
    b: (spread ? gutterU(gb.u) : DEF_U).map(u => atLen(E.bottom, u)),
    l: [atLen(E.left, .5)], r: [atLen(E.right, .5)],
    g: spread ? 2 : null
  };
}
// プレビュー用（粗い検出だけ）
function detect(src, sx, sy, sw, sh, maxSide = 320) {
  const E = coarse(src, sx, sy, sw, sh, maxSide);
  return E ? toQ(E) : null;
}
// 撮影後用（粗い検出＋元の解像度で合わせ直し）
function detectFull(cv) {
  const E = coarse(cv, 0, 0, cv.width, cv.height, 480);
  return E ? toQ(refine(cv, E)) : null;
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
  if (prev.g !== next.g) return next;
  return { c: prev.c.map((p, i) => mix(p, next.c[i])), t: prev.t.map((p, i) => mix(p, next.t[i])), b: prev.b.map((p, i) => mix(p, next.b[i])), l: prev.l.map((p, i) => mix(p, next.l[i])), r: prev.r.map((p, i) => mix(p, next.r[i])), g: next.g };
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
      liveQ = smooth(liveQ, detect(r.src, r.sx, r.sy, r.sw, r.sh, 320));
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

// 2 本の曲線（同じ数の点を通る spline、seg ごとに通過点）を、通過点どうしがそろうように 0〜1 で引けるようにする
function paired(a, b, seg) {
  const cum = pts => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + dist(pts[i - 1], pts[i])); return c; };
  const ca = cum(a), cb = cum(b), La = ca[ca.length - 1] || 1, Lb = cb[cb.length - 1] || 1;
  const n = (a.length - 1) / seg;                      // 区間の数
  const fa = [], fb = [], U = [];
  for (let k = 0; k <= n; k++) { fa.push(ca[k * seg] / La); fb.push(cb[k * seg] / Lb); U.push((fa[k] + fb[k]) / 2); }
  const at = (pts, c, L, f) => {
    const target = f * L; let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] < target) lo = m; else hi = m; }
    const s = c[hi] - c[lo] || 1; return lerp(pts[lo], pts[hi], (target - c[lo]) / s);
  };
  const map = (fs, u) => { let k = 0; while (k < n - 1 && u > U[k + 1]) k++; const s = (u - U[k]) / ((U[k + 1] - U[k]) || 1); return fs[k] + (fs[k + 1] - fs[k]) * s; };
  return [u => at(a, ca, La, map(fa, u)), u => at(b, cb, Lb, map(fb, u)), U];
}
const MAX_OUT = 3200;   // 出力の長辺の上限（px）
function flatten(img, Q) {
  const e = edges(Q), top = spline(e.top, 48), bot = spline(e.bottom, 48), lef = spline(e.left, 48), rig = spline(e.right, 48);
  const W0 = Math.max(arcLen(top), arcLen(bot)), H0 = Math.max(arcLen(lef), arcLen(rig));
  const f = Math.min(1, MAX_OUT / Math.max(W0, H0));
  const W = Math.max(8, Math.round(W0 * f)), H = Math.max(8, Math.round(H0 * f));
  const rect = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
  const toRect = homography(Q.c, rect), toSrc = homography(rect, Q.c);
  // 向かい合う辺（上と下、左と右）の点どうしが同じ位置にそろうように対応づける。
  // 見開きでは上下ののどの点が同じ横位置になり、補正後ののどがまっすぐ縦になる
  const [T, B, U] = paired(top.map(p => applyH(toRect, p)), bot.map(p => applyH(toRect, p)), 48);
  const [Lf, Rf] = paired(lef.map(p => applyH(toRect, p)), rig.map(p => applyH(toRect, p)), 48);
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
  cv.gutter = Q.g != null ? U[Q.g + 1] : null;     // のどの横位置（0〜1）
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
/* 文字をくっきりさせる（アンシャープマスク）：ぼかした画像との差を足して輪郭を強める。
   ぼかしは 3×3 の平均を 2 回（ガウスぼかしの近似）で、行と列に分けて速く計算する */
function sharpen(cv, amount) {
  const W = cv.width, H = cv.height, x = cv.getContext('2d', { willReadFrequently: true });
  const img = x.getImageData(0, 0, W, H), d = img.data, n = W * H;
  const a = new Uint8ClampedArray(n * 3), b = new Uint8ClampedArray(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) { a[i * 3] = d[j]; a[i * 3 + 1] = d[j + 1]; a[i * 3 + 2] = d[j + 2]; }
  const box = (src, dst, dx, len, stride, lines, lstride) => {
    for (let l = 0; l < lines; l++) {
      const base = l * lstride;
      for (let k = 0; k < len; k++) {
        const p = base + k * stride, pm = base + Math.max(0, k - 1) * stride, pp = base + Math.min(len - 1, k + 1) * stride;
        for (let c = 0; c < 3; c++) dst[p + c] = (src[pm + c] + src[p + c] + src[pp + c]) / 3;
      }
    }
  };
  const orig = a.slice();
  for (let r = 0; r < 2; r++) { box(a, b, 0, W, 3, H, W * 3); box(b, a, 0, H, W * 3, W, 3); }
  for (let i = 0, j = 0; i < n; i++, j += 4) for (let c = 0; c < 3; c++) {
    const o = orig[i * 3 + c]; d[j + c] = o + (o - a[i * 3 + c]) * amount;
  }
  x.putImageData(img, 0, 0);
  return cv;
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
function halves(cv, frac = .5) {
  const w = Math.max(1, Math.min(cv.width - 1, Math.round(cv.width * frac)));
  return [0, 1].map(i => { const o = document.createElement('canvas'); o.width = i ? cv.width - w : w; o.height = cv.height; o.getContext('2d').drawImage(cv, -i * w, 0); return o; });
}

/* ---------- 編集画面 ---------- */
const sed = $('sed'), ec = $('sedc'), ex = ec.getContext('2d');
let shot = null, Q = null, autoQ = null, view = null, drag = null;
const opt = { f: lsGet('scanFilter', 'shadow'), rot: 0, split: false, red: false };

function openEditor(cv) {
  shot = cv;
  autoQ = detectFull(cv);
  Q = autoQ ? clone(autoQ) : insetQ(cv.width, cv.height);
  opt.rot = 0; opt.red = cam.redOn; opt.split = !!(autoQ && autoQ.g != null);
  editing = true; sed.classList.add('open'); paintOpts();
  requestAnimationFrame(layout);
  if (!autoQ) cam.toast('紙のふちが見つからなかったので、点を動かして合わせてください');
  else if (opt.split) cam.toast('見開きを見つけました。のどで左右2ページに分けます');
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
// 角 ci に隣り合う辺と、その辺の反対側の角
const followers = ci => ({ 0: [['t', 1], ['l', 3]], 1: [['t', 0], ['r', 2]], 2: [['b', 3], ['r', 1]], 3: [['b', 2], ['l', 0]] }[ci]);
// 点 p が、角 a→b を結ぶ線のどの位置にあるか（0〜1）
const along = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1; return Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)); };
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
  if (drag.corner != null) for (const [k, other] of followers(drag.corner)) Q[k].forEach(p => {
    const w = 1 - along(p, Q.c[drag.corner], Q.c[other]);   // 動かす角に近い点ほど大きく動く
    p.x += ddx * w; p.y += ddy * w;
  });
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
    let gut = cv.gutter;                          // のどの位置（回転したら合わせて動かす）
    if (gut != null) gut = opt.rot === 2 ? 1 - gut : opt.rot % 2 ? null : gut;
    const step = next => { if (next !== cv) free(cv); cv = next; };
    if (opt.red) step(cam.redApply(cv));          // 赤の判定には色が必要なので仕上げより先に
    step(sharpen(cv, opt.f === 'color' ? .6 : 1));
    step(finish(cv, opt.f));
    step(rotate(cv, opt.rot));
    const list = opt.split ? halves(cv, gut ?? .5) : [cv];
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
const toBlob = cv => new Promise(r => cv.toBlob(r, 'image/jpeg', .93));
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
    if (editing) return true;
    cam.grabBest().then(cv => { if (cv) openEditor(cv); });
    return true;
  },
  thumb() {
    if (!on) return false;
    openPages();
    return true;
  }
};
// テスト・デバッグ用
window.__scan = { coarse, refine, toQ, detect, detectFull, flatten, finish, buildPdf, straightQ, get pages() { return pages; }, get Q() { return Q; }, set Q(q) { Q = q; draw(); } };

loadPages().then(() => { if (lsGet('scanOn', '0') === '1') setOn(true); });
})();
