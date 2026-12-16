"use strict";
var $ = function(id){ return document.getElementById(id); };
var IMG_EXT = ["jpg","jpeg","png","tif","tiff","gif","webp","bmp"];
var PAGE_SIZE = 50, CHUNK = 250, PICKER_MAX = 80, EXTRA_MAX = 60;

var state = {
  headers: [], rows: [], rowNorm: [], nameCol: 0, workbook: null,
  photos: [], /* {id, fileName, base, rel, norm, file, url} */
  matches: [], /* per row: {photoId, kind, score} */
  runId: 0, processing: false, sugVersion: 0, downloaded: false,
  /* Foto pengganti untuk baris tanpa foto: sumber "builtin"
     (template bawaan) atau "upload" (gambar editan pengguna).
     upload: {file, name, url, thumbUrl, w, h} — url/thumbUrl
     adalah object URL yang wajib dicabut saat diganti/dihapus. */
  ph: { enabled: false, source: "builtin", upload: null }
};
var BUILTIN_PH_NAME = "foto-kosong.jpg";
/* Template bawaan adalah gambar pilihan pengguna (siluet abu
   polos di latar abu sangat muda, tanpa teks), tersimpan sebagai
   aset halaman: versi penuh 4000×6000 hanya diambil saat tombol
   unduh diklik; semua tampilan memakai versi mini 200×300. */
var BUILTIN_PH_FULL = "assets/foto-kosong.jpg";
var BUILTIN_PH_THUMB = "assets/foto-kosong-thumb.jpg";
var photoSeq = 0;
var view = { page: 1, mode: "all", q: "" };
var pickerRow = -1;
var sugCache = {}, sugIdxCache = null, renderSeq = 0;

/* ---------- Util ---------- */
function normalize(s){
  return String(s == null ? "" : s)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function baseName(fn){
  var b = fn, i = b.lastIndexOf(".");
  if (i > 0) b = b.slice(0, i);
  /* "Ahmad.jpg.jpg" -> "Ahmad" */
  while ((i = b.lastIndexOf(".")) > 0 && IMG_EXT.indexOf(b.slice(i + 1).toLowerCase()) >= 0) b = b.slice(0, i);
  return b;
}
function extOf(fn){ var i = fn.lastIndexOf("."); return i > 0 ? fn.slice(i + 1).toLowerCase() : ""; }
function lev(a, b){
  if (a.length > 64) a = a.slice(0, 64);
  if (b.length > 64) b = b.slice(0, 64);
  var m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  if (Math.abs(m - n) > Math.max(m, n) * 0.5) return Math.max(m, n);
  var prev = [], cur = [], i, j;
  for (j = 0; j <= n; j++) prev[j] = j;
  for (i = 1; i <= m; i++){
    cur[0] = i;
    for (j = 1; j <= n; j++){
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i-1] === b[j-1] ? 0 : 1));
    }
    var t = prev; prev = cur; cur = t;
  }
  return prev[n];
}
function similarity(a, b){
  if (wasmSim) return wasmSim(a, b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  var mx = Math.max(a.length, b.length);
  var score = Math.abs(a.length - b.length) > mx * 0.45 ? 0 : 1 - lev(a, b) / mx;
  /* Satu nama terkandung di nama lain (gelar, nomor urut, suffix
     kelas) atau urutan kata terbalik: tandai mirip agar dicek,
     jangan sampai hilang jadi belum cocok. */
  var ta = a.split(" "), tb = b.split(" ");
  var small = ta.length <= tb.length ? ta : tb, big = ta.length <= tb.length ? tb : ta;
  if (small.length >= 2 && small.every(function(t){ return big.indexOf(t) >= 0; })){
    score = Math.max(score, ta.length === tb.length ? 0.92 : 0.86);
  }
  return score;
}
/* Inti similarity Rust (WebAssembly, wasm/match.wasm).
   Bila gagal dimuat, similarity JavaScript di atas tetap dipakai. */
var wasmSim = null;
(function(){
  if (!window.WebAssembly || !window.fetch) return;
  var b64 = window.__MATCH_WASM_B64;
  if (!b64) return;
  var bin = atob(b64), buf = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  WebAssembly.instantiate(buf, {})
    .then(function(res){
      var ex = res.instance.exports, enc = new TextEncoder();
      wasmSim = function(a, b){
        var ab = enc.encode(a), bb = enc.encode(b);
        var ap = ex.alloc_bytes(ab.length), bp = ex.alloc_bytes(bb.length);
        new Uint8Array(ex.memory.buffer).set(ab, ap);
        new Uint8Array(ex.memory.buffer).set(bb, bp);
        var s = ex.similarity(ap, ab.length, bp, bb.length);
        ex.free_bytes(ap, ab.length); ex.free_bytes(bp, bb.length);
        return s;
      };
    }).catch(function(){});
})();
function esc(s){
  return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];
  });
}
function toast(msg){
  var t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(t._h); t._h = setTimeout(function(){ t.classList.remove("show"); }, 3200);
}
function debounce(fn, ms){
  var h; return function(){ var a = arguments, s = this; clearTimeout(h); h = setTimeout(function(){ fn.apply(s, a); }, ms); };
}
/* ---------- Loading pixel-grid ----------
   Adaptasi vanilla dari komponen React pengguna: grid 3x3,
   wavefront chevron (delay = (kolom + |baris-1|) * 90ms,
   siklus 650ms), label shimmer, timer elapsed mono yang
   berdetak tiap 100ms. opts.elapsed=false untuk keadaan
   menunggu data belum lengkap (bukan proses berjalan). */
function pixelLoader(label, opts){
  opts = opts || {};
  var el = document.createElement("div");
  el.className = "px-loader"; el.setAttribute("role", "status");
  var grid = document.createElement("span");
  grid.className = "px-grid"; grid.setAttribute("aria-hidden", "true");
  for (var i = 0; i < 9; i++){
    var cell = document.createElement("i");
    var r = Math.floor(i / 3), c = i % 3;
    cell.style.animationDelay = ((c + Math.abs(r - 1)) * 90) + "ms";
    grid.appendChild(cell);
  }
  var lab = document.createElement("span");
  lab.className = "px-label"; lab.textContent = label;
  el.appendChild(grid); el.appendChild(lab);
  var timer = null;
  if (opts.elapsed !== false){
    var time = document.createElement("span");
    time.className = "px-time"; time.textContent = "0.0s";
    el.appendChild(time);
    var ds = 0;
    timer = setInterval(function(){
      ds++;
      var total = ds / 10;
      time.textContent = total < 60 ? total.toFixed(1) + "s"
        : Math.floor(total / 60) + "m " + (total % 60).toFixed(1) + "s";
    }, 100);
  }
  el.setLabel = function(t){ lab.textContent = t; };
  el.stop = function(){ if (timer) clearInterval(timer); };
  return el;
}
function showLoader(slotId, label, opts){
  clearLoader(slotId);
  var slot = $(slotId); if (!slot) return null;
  var loader = pixelLoader(label, opts);
  slot.appendChild(loader);
  slot.classList.remove("hidden");
  return loader;
}
function clearLoader(slotId){
  var slot = $(slotId); if (!slot) return;
  var old = slot.querySelector(".px-loader");
  if (old && old.stop) old.stop();
  slot.innerHTML = "";
}
/* Keadaan data belum lengkap: satu sisi sudah dipilih, sisi
   lain belum. Loader tanpa timer — ini menunggu, bukan proses. */
function updateWaitBar(){
  var bar = $("waitBar"); if (!bar) return;
  if (typeof revealState !== "undefined" && revealState === "loading") return;
  if (bar.dataset.error === "1") return;
  var label = "";
  if (state.rows.length && !state.photos.length) label = "Menunggu folder foto untuk mulai mencocokkan";
  else if (!state.rows.length && state.photos.length) label = "Menunggu file Excel untuk mulai mencocokkan";
  if (!label){ bar.classList.add("hidden"); bar.dataset.label = ""; clearLoader("waitBar"); return; }
  if (bar.dataset.label !== label){
    bar.dataset.label = label;
    showLoader("waitBar", label, { elapsed: false });
  }
  bar.classList.remove("hidden");
}

/* Keadaan error pada bar loading: progres berhenti dengan
   tanda x merah dan pesan penyebabnya — bukan cuma berhasil. */
var loadErrorTimer = null;
function showLoadError(msg){
  var bar = $("waitBar"); if (!bar){ toast(msg); return; }
  if (typeof revealTimer !== "undefined" && revealTimer){ clearInterval(revealTimer); revealTimer = null; }
  if (typeof revealState !== "undefined") revealState = "idle";
  bar.dataset.error = "1";
  bar.classList.add("error");
  bar.innerHTML = '<span class="match-label">' + esc(msg) + '</span>' +
    '<span class="match-track">[=#####x............]</span>' +
    '<span class="match-pct">Gagal</span>';
  bar.classList.remove("hidden");
  clearTimeout(loadErrorTimer);
  loadErrorTimer = setTimeout(function(){
    if (bar.dataset.error === "1"){ bar.classList.add("hidden"); bar.classList.remove("error"); bar.dataset.error = ""; bar.innerHTML = ""; }
  }, 8000);
}
var _pm = null, _pmLen = -1;
function photoById(id){
  if (!_pm || _pmLen !== state.photos.length){
    _pm = {};
    for (var i = 0; i < state.photos.length; i++) _pm[state.photos[i].id] = state.photos[i];
    _pmLen = state.photos.length;
  }
  return _pm[id] || null;
}
function photoPlaceholder(p){
  var init = (p.base || "?").split(" ").map(function(w){ return w.charAt(0); }).join("").slice(0, 2).toUpperCase() || "?";
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#262626"/><text x="40" y="50" font-family="sans-serif" font-size="26" font-weight="bold" fill="#ffffff" text-anchor="middle">' + init + "</text></svg>";
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}
function photoURL(p){
  if (p.url) return p.url;
  if (p.file){ p.url = URL.createObjectURL(p.file); return p.url; }
  p.url = photoPlaceholder(p);
  return p.url;
}
function revokePhotoURLs(){
  thumbQueue.length = 0;
  thumbGen++;
  if (thumbObserver) thumbObserver.disconnect();
  state.photos.forEach(function(p){
    if (p.url && p.url.indexOf("blob:") === 0) URL.revokeObjectURL(p.url);
    if (p.thumb) URL.revokeObjectURL(p.thumb);
    if (p.preview) URL.revokeObjectURL(p.preview);
    p.url = null; p.thumb = null; p.preview = null; p.thumbBusy = false; p.thumbFail = false;
  });
  lbPreviewFor = null;
}

/* ---------- Thumbnail ringan ----------
   Foto asli tidak pernah dirender penuh di tabel. Thumbnail dibuat
   dari canvas: maks sisi 168px (tampil 42px, cukup untuk retina),
   JPEG kualitas 0.55. Thumbnail TIDAK dibuat saat render — hanya
   saat <img>-nya terlihat/nyaris terlihat di layar
   (IntersectionObserver), maks 2 dekode bersamaan, dan dekode
   memakai createImageBitmap resizeWidth agar bitmap antara
   langsung kecil, bukan foto resolusi penuh. Hasilnya di-cache
   di p.thumb; ganti folder membatalkan antrean (thumbGen). */
var THUMB_PH = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#dfe5e0"/><text x="40" y="48" font-family="sans-serif" font-size="13" fill="#7a877d" text-anchor="middle">...</text></svg>');
var thumbQueue = [], thumbActive = 0, thumbGen = 0, thumbObserver = null;
function thumbURL(p){
  if (!p.file) return photoURL(p);
  if (p.thumb) return p.thumb;
  /* Format yang tidak bisa didekode browser (mis. TIF di Chrome):
     tampilkan placeholder inisial, bukan blob yang tampil rusak.
     Foto penuh tetap dibuka apa adanya di popup pratinjau. */
  if (p.thumbFail) return photoPlaceholder(p);
  return THUMB_PH;
}
function watchThumbs(scope){
  var imgs = (scope || document).querySelectorAll('img[data-tid]');
  if (!imgs.length) return;
  if (!("IntersectionObserver" in window)){
    for (var i = 0; i < imgs.length; i++){
      var pf = photoById(parseInt(imgs[i].getAttribute("data-tid"), 10));
      if (pf) queueThumb(pf);
    }
    return;
  }
  if (!thumbObserver){
    thumbObserver = new IntersectionObserver(function(es){
      es.forEach(function(en){
        if (!en.isIntersecting) return;
        thumbObserver.unobserve(en.target);
        var pp = photoById(parseInt(en.target.getAttribute("data-tid"), 10));
        if (pp) queueThumb(pp);
      });
    }, { rootMargin: "240px" });
  }
  for (var j = 0; j < imgs.length; j++) thumbObserver.observe(imgs[j]);
}
/* Dekode bitmap dengan lebar antara dibatasi (rasio dijaga
   browser bila hanya resizeWidth yang diberi) — jauh lebih
   ringan daripada mendekode foto 24MP penuh hanya untuk
   thumbnail/pratinjau. Gagal opsi resize → dekode biasa;
   gagal total → null (pemanggil jatuh ke jalur <img>). */
function decodeBitmap(file, width){
  if (!window.createImageBitmap) return Promise.resolve(null);
  function plain(){ return createImageBitmap(file).then(function(b){ return b; }, function(){ return null; }); }
  if (!width) return plain();
  var resized;
  try { resized = createImageBitmap(file, { resizeWidth: width, resizeQuality: "low" }); }
  catch (e) { return plain(); }
  return resized.then(function(b){ return b; }, plain);
}
function queueThumb(p){
  if (!p.file || p.thumb || p.thumbFail || p.thumbBusy) return;
  p.thumbBusy = true;
  thumbQueue.push(p);
  pumpThumbs();
}
function pumpThumbs(){
  while (thumbActive < 2 && thumbQueue.length){
    var p = thumbQueue.shift();
    thumbActive++;
    makeThumb(p, function(){ thumbActive--; pumpThumbs(); });
  }
}
function finishThumb(p, url){
  p.thumbBusy = false;
  if (url) p.thumb = url; else p.thumbFail = true;
  var src = thumbURL(p);
  var imgs = document.querySelectorAll('img[data-tid="' + p.id + '"]');
  for (var i = 0; i < imgs.length; i++) imgs[i].src = src;
}
/* Gambar ulang bitmap ke canvas dengan skala & kualitas tertentu,
   kembalikan object URL JPEG. Dipakai thumbnail tabel (kecil) dan
   pratinjau lightbox (sedang) — file asli tidak pernah dirender. */
function drawScaled(bmp, w, h, scale, quality, cb){
  var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
  var cv = document.createElement("canvas");
  cv.width = cw; cv.height = ch;
  var ctx = cv.getContext("2d");
  if (!ctx || !cv.toBlob){ cb(null); return; }
  try { ctx.drawImage(bmp, 0, 0, cw, ch); } catch (e) { cb(null); return; }
  cv.toBlob(function(b){ cb(b ? URL.createObjectURL(b) : null); }, "image/jpeg", quality);
}
function drawThumb(bmp, w, h, cb){
  var maxSide = Math.max(w, h) || 1;
  drawScaled(bmp, w, h, Math.min(0.5, 168 / maxSide), 0.55, cb);
}
/* Dekode file foto lalu hasilkan versi downscale (maks sisi
   maxSide px, JPEG quality) lewat callback. Gagal dekode —
   misalnya TIF di Chrome — memanggil cb(null). */
function decodeScaled(p, maxSide, quality, cb){
  var called = false;
  function fin(url){ if (!called){ called = true; cb(url); } }
  function viaImg(){
    var url = URL.createObjectURL(p.file);
    var img = new Image();
    img.onload = function(){
      var ms = Math.max(img.naturalWidth, img.naturalHeight) || 1;
      drawScaled(img, img.naturalWidth, img.naturalHeight, Math.min(1, maxSide / ms), quality, function(u){ URL.revokeObjectURL(url); fin(u); });
    };
    img.onerror = function(){ URL.revokeObjectURL(url); fin(null); };
    img.src = url;
  }
  decodeBitmap(p.file, maxSide).then(function(bmp){
    if (!bmp){ viaImg(); return; }
    var ms = Math.max(bmp.width, bmp.height) || 1;
    drawScaled(bmp, bmp.width, bmp.height, Math.min(1, maxSide / ms), quality, function(u){ if (bmp.close) bmp.close(); fin(u); });
  });
}
function thumbViaImg(p, fin){
  var url = URL.createObjectURL(p.file);
  var img = new Image();
  img.onload = function(){
    drawThumb(img, img.naturalWidth, img.naturalHeight, function(u){ URL.revokeObjectURL(url); fin(u); });
  };
  img.onerror = function(){ URL.revokeObjectURL(url); fin(null); };
  img.src = url;
}
function makeThumb(p, done){
  var gen = thumbGen, called = false;
  function fin(url){
    if (called) return; called = true;
    /* Folder sudah diganti selagi dekode berjalan: buang hasil
       basi, jangan tulis ke DOM/memori foto baru. */
    if (gen === thumbGen) finishThumb(p, url);
    done();
  }
  decodeBitmap(p.file, 336).then(function(bmp){
    if (!bmp){ thumbViaImg(p, fin); return; }
    drawThumb(bmp, bmp.width, bmp.height, function(url){
      if (bmp.close) bmp.close();
      fin(url);
    });
  });
}
function invalidateSuggestions(){ sugCache = {}; sugIdxCache = null; state.sugVersion++; }

/* ---------- Indeks kandidat (kunci anti-macet) ----------
   Fuzzy tidak lagi membandingkan nama ke SEMUA foto. Foto diindeks
   per token nama + huruf awal; Levenshtein hanya dihitung ke
   kandidat yang berbagi token / huruf awal & panjang mirip. */
function buildIndex(usedBy){
  var byToken = {}, byFirst = {};
  state.photos.forEach(function(p){
    if (usedBy[p.id]) return;
    var seen = {};
    p.norm.split(" ").forEach(function(t){
      if (t.length < 3 || seen[t]) return; seen[t] = 1;
      (byToken[t] = byToken[t] || []).push(p.id);
    });
    var f = p.norm.charAt(0);
    if (f) (byFirst[f] = byFirst[f] || []).push(p.id);
  });
  return { byToken: byToken, byFirst: byFirst };
}
function candidateIds(nm, idx){
  var set = {}, out = [], i, arr;
  nm.split(" ").forEach(function(t){
    if (t.length < 3) return;
    arr = idx.byToken[t];
    if (arr) for (i = 0; i < arr.length; i++) set[arr[i]] = 1;
  });
  if (!Object.keys(set).length){
    arr = idx.byFirst[nm.charAt(0)] || [];
    for (i = 0; i < arr.length && out.length < 400; i++){
      var p = photoById(arr[i]);
      if (p && Math.abs(p.norm.length - nm.length) <= Math.max(nm.length, p.norm.length) * 0.35) out.push(arr[i]);
    }
    return out;
  }
  for (var k in set) out.push(+k);
  return out;
}
function bestFuzzy(nm, idx, usedBy){
  var ids = candidateIds(nm, idx), best = null, bestScore = 0;
  for (var i = 0; i < ids.length; i++){
    if (usedBy[ids[i]]) continue;
    var p = photoById(ids[i]);
    if (!p) continue;
    var s = similarity(nm, p.norm);
    if (s > bestScore){ bestScore = s; best = p; }
  }
  return best ? { p: best, s: bestScore } : null;
}

/* ---------- Pencocokan (bertahap, tidak memblokir UI) ---------- */
function runMatch(){
  var runId = ++state.runId;
  var t0 = performance.now();
  var usedBy = {};
  state.matches = state.rows.map(function(){ return { photoId: null, kind: null, score: 0 }; });
  var byNorm = {};
  state.photos.forEach(function(p){
    (byNorm[p.norm] = byNorm[p.norm] || []).push(p);
  });
  state.rows.forEach(function(row, ri){
    var cands = byNorm[state.rowNorm[ri]] || [];
    for (var i = 0; i < cands.length; i++){
      if (!usedBy[cands[i].id]){
        state.matches[ri] = { photoId: cands[i].id, kind: "exact", score: 1 };
        usedBy[cands[i].id] = true; break;
      }
    }
  });
  invalidateSuggestions();
  var pending = [];
  state.rows.forEach(function(row, ri){
    if (!state.matches[ri].photoId && state.rowNorm[ri]) pending.push(ri);
  });
  var idx = buildIndex(usedBy);
  function finish(ms){
    state.processing = false;
    $("procBar").classList.add("hidden");
    $("procNote").classList.add("hidden");
    clearLoader("procNote");
    render();
    if (ms != null) toast("Pencocokan selesai: " + state.rows.length + " nama × " + state.photos.length + " foto dalam " + ms + ".");
  }
  if (!pending.length || !state.photos.length){ finish(null); return; }
  if (pending.length <= CHUNK){
    pending.forEach(function(ri){
      var r = bestFuzzy(state.rowNorm[ri], idx, usedBy);
      if (r && r.s >= 0.8){ state.matches[ri] = { photoId: r.p.id, kind: "similar", score: r.s }; usedBy[r.p.id] = true; }
    });
    finish(null); return;
  }
  /* Data besar: proses per potongan 250 baris, UI tetap hidup. */
  state.processing = true;
  $("procBar").classList.remove("hidden");
  $("procNote").classList.remove("hidden");
  var procLoader = showLoader("procNote", "Mencari foto untuk nama yang mirip");
  render();
  var i = 0;
  (function step(){
    if (runId !== state.runId) return; /* dibatalkan oleh input baru */
    var end = Math.min(i + CHUNK, pending.length);
    for (; i < end; i++){
      var ri = pending[i];
      var r = bestFuzzy(state.rowNorm[ri], idx, usedBy);
      if (r && r.s >= 0.8){ state.matches[ri] = { photoId: r.p.id, kind: "similar", score: r.s }; usedBy[r.p.id] = true; }
    }
    var pct = Math.round(i / pending.length * 100);
    $("procBar").firstElementChild.style.width = pct + "%";
    if (procLoader) procLoader.setLabel("Mencari foto untuk nama yang mirip · " + i + " dari " + pending.length + " nama (" + pct + "%)");
    if (i < pending.length) setTimeout(step, 0);
    else finish((performance.now() - t0).toFixed(0) + " ms");
  })();
}
function suggestionsFor(ri){
  if (sugCache[ri]) return sugCache[ri];
  var nm = state.rowNorm[ri] || "";
  if (!nm || !state.photos.length){ sugCache[ri] = []; return []; }
  if (!sugIdxCache){
    var used = {};
    state.matches.forEach(function(m){ if (m.photoId) used[m.photoId] = true; });
    sugIdxCache = { idx: buildIndex(used), used: used };
  }
  var ids = candidateIds(nm, sugIdxCache.idx), scored = [];
  for (var i = 0; i < ids.length; i++){
    var p = photoById(ids[i]); if (!p) continue;
    var s = similarity(nm, p.norm);
    if (s >= 0.45) scored.push({ p: p, s: s });
  }
  scored.sort(function(a, b){ return b.s - a.s; });
  sugCache[ri] = scored.slice(0, 3);
  return sugCache[ri];
}

/* ---------- Excel (library dimuat saat dibutuhkan saja) ---------- */
var xlsxPromise = null;
function loadXLSX(){
  if (typeof XLSX !== "undefined") return Promise.resolve();
  if (!xlsxPromise){
    /* File lokal dulu (tidak tergantung internet/CDN), lalu CDN
       bergantian: satu diblokir/gangguan, coba berikutnya.
       Gagal total -> promise dibuang supaya pilihan berikutnya
       benar-benar mencoba lagi, bukan memakai kegagalan lama. */
    var cdns = [
      "js/xlsx.full.min.js",
      "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js",
      "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
      "https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js"
    ];
    xlsxPromise = new Promise(function(res, rej){
      (function coba(i){
        if (i >= cdns.length){ xlsxPromise = null; rej(new Error("xlsx cdn")); return; }
        var sc = document.createElement("script");
        sc.src = cdns[i];
        sc.onload = function(){ typeof XLSX !== "undefined" ? res() : coba(i + 1); };
        sc.onerror = function(){ sc.remove(); coba(i + 1); };
        document.head.appendChild(sc);
      })(0);
    });
  }
  return xlsxPromise;
}
function loadSheet(name){
  var ws = state.workbook && state.workbook.Sheets ? state.workbook.Sheets[name] : null;
  if (!ws){ showLoadError("Sheet tersebut tidak ditemukan di file ini."); return; }
  var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
  /* Nama file hasil mengikuti file Excel dan sheet-nya,
     contoh "Data Siswa - XII A", supaya tidak tertukar. */
  if (state.excelBase) $("outName").value = state.excelBase + " - " + name;
  applyAoa(aoa);
}
/* Terapkan data tabel (baris pertama = judul kolom) ke state.
   Dipakai loadSheet dan data contoh tutorial. */
function applyAoa(aoa){
  aoa = aoa.filter(function(r){ return r.some(function(c){ return String(c).trim() !== ""; }); });
  /* Judul laporan di atas header: cari baris header sungguhan
     (ada sel berbunyi nama/siswa/murid/guru) di 5 baris pertama. */
  for (var hi = 1; hi < Math.min(5, aoa.length); hi++){
    if (aoa[hi].length >= 2 && aoa[hi].some(function(c){
      var v = String(c).trim();
      return v.length <= 30 && !/\d/.test(v) && /^(nama|siswa|murid|guru|peserta)\b/i.test(v);
    })){ aoa = aoa.slice(hi); break; }
  }
  if (!aoa.length){ state.headers = []; state.rows = []; state.rowNorm = []; state.matches = []; render(); return; }
  /* Judul kolom kosong diisi "Kolom N"; judul yang sama persis
     diberi nomor — InDesign menolak nama field yang ganda. */
  var seenH = {};
  state.headers = aoa[0].map(function(h, i){
    var hn = String(h).trim() || ("Kolom " + (i + 1));
    if (seenH[hn]){ seenH[hn]++; hn = hn + " (" + seenH[hn] + ")"; }
    else seenH[hn] = 1;
    return hn;
  });
  state.rows = aoa.slice(1).map(function(r){
    var o = [];
    for (var i = 0; i < state.headers.length; i++) o.push(String(r[i] == null ? "" : r[i]).trim());
    return o;
  });
  /* "Nama Kelas" jangan sampai mengalahkan "Nama Siswa". */
  var guess = -1, guessScore = 0;
  state.headers.forEach(function(h, i){
    var s = 0;
    if (/nama\s*(siswa|murid|guru|peserta|anak)/i.test(h)) s = 4;
    else if (/^nama$/i.test(h.trim())) s = 3;
    else if (/nama|name|siswa|murid/i.test(h)) s = 2;
    if (/kelas|sekolah|mapel|mata pelajaran|ruang|jurusan|wali/i.test(h)) s = Math.min(s, 1);
    if (s > guessScore){ guessScore = s; guess = i; }
  });
  state.nameCol = guess >= 0 ? guess : 0;
  /* Nama ternormalisasi di-cache sekali di sini — render,
     pencarian, dan fuzzy tidak lagi menjalankan normalize()
     (NFD + regex) yang sama untuk ribuan baris berulang kali. */
  state.rowNorm = state.rows.map(function(r){ return normalize(r[state.nameCol] || ""); });
  $("colSel").innerHTML = state.headers.map(function(h, i){
    return '<option value="' + i + '"' + (i === state.nameCol ? " selected" : "") + ">" + esc(h) + "</option>";
  }).join("");
  $("colField").classList.remove("hidden");
  view.page = 1;
  runMatch();
}
function handleExcelFile(file){
  if (!file) return;
  showLoader("excelLoading", "Membaca file Excel");
  loadXLSX().then(function(){
    var reader = new FileReader();
    reader.onerror = function(){ clearLoader("excelLoading"); showLoadError("File Excel tidak bisa dibaca. Coba pilih file itu lagi."); };
    reader.onload = function(e){
      try { state.workbook = XLSX.read(new Uint8Array(e.target.result), { type: "array" }); }
      catch (err){ clearLoader("excelLoading"); showLoadError("File Excel rusak atau formatnya salah. Gunakan .xlsx, .xls, .xlsm, atau .csv."); return; }
      var names = state.workbook.SheetNames || [];
      if (!names.length){ state.workbook = null; clearLoader("excelLoading"); showLoadError("File ini tidak memiliki sheet."); return; }
      $("sheetSel").innerHTML = names.map(function(n){ return "<option>" + esc(n) + "</option>"; }).join("");
      $("sheetField").classList.toggle("hidden", names.length <= 1);
      state.excelBase = file.name.replace(/\.[^.]+$/, "");
      $("excelName").textContent = file.name + " · " + names.length + " sheet";
      $("excelName").classList.remove("hidden");
      $("dropExcel").classList.add("has");
      loadSheet(names[0]);
      clearLoader("excelLoading");
      toast("File Excel terbaca: " + state.rows.length + " baris data.");
    };
    reader.readAsArrayBuffer(file);
  }, function(){ clearLoader("excelLoading"); showLoadError("Komponen pembaca Excel gagal dimuat. Periksa koneksi internet, lalu coba lagi."); });
}

/* ---------- Foto ---------- */
function filesToEntries(fileList){
  return Array.prototype.map.call(fileList || [], function(f){ return { file: f, rel: "" }; });
}
function addPhotos(entries){
  revokePhotoURLs();
  _pm = null; _pmLen = -1; /* folder baru, cache id lama tidak berlaku */
  state.photos = [];
  var added = 0, skipped = 0, seenRel = {};
  for (var i = 0; i < entries.length; i++){
    var f = entries[i].file;
    if (!f || IMG_EXT.indexOf(extOf(f.name)) < 0){ skipped++; continue; }
    var rel = entries[i].rel || f.webkitRelativePath || f.name;
    /* Kunci dedupe = path + ukuran + waktu ubah: file yang sama
       persis tidak dihitung dua kali, tapi dua foto berbeda yang
       kebetulan bernama sama (mis. dipilih satu-satu dari folder
       berbeda) tidak ikut terbuang. */
    var dkey = rel + "|" + f.size + "|" + (f.lastModified || 0);
    if (seenRel[dkey]) continue;
    seenRel[dkey] = 1;
    state.photos.push({
      id: ++photoSeq, fileName: f.name, base: baseName(f.name),
      rel: rel, norm: normalize(baseName(f.name)), file: f, url: null
    });
    added++;
  }
  clearLoader("fotoLoading");
  if (!added){
    showLoadError("Tidak ada file foto yang ditemukan" + (skipped ? " (" + skipped + " file dilewati, formatnya tidak didukung)" : "") + ". Pilih folder atau file gambar lain.");
    runMatch(); return;
  }
  state.photos.sort(function(a, b){ return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
  var root = state.photos[0].rel.indexOf("/") >= 0 ? state.photos[0].rel.split("/")[0] : "file pilihan";
  $("fotoName").textContent = state.photos.length + " foto terbaca · Folder: " + root;
  $("fotoName").classList.remove("hidden");
  $("dropFoto").classList.add("has");
  view.page = 1;
  runMatch();
  var normCount = {}, dupFoto = 0;
  state.photos.forEach(function(p){ normCount[p.norm] = (normCount[p.norm] || 0) + 1; });
  Object.keys(normCount).forEach(function(k){ if (normCount[k] > 1) dupFoto++; });
  toast(state.photos.length + " foto terbaca."
    + (dupFoto ? " Ada " + dupFoto + " nama foto yang sama di folder berbeda, periksa yang terpilih." : "")
    + (skipped ? " " + skipped + " file dilewati (format tidak didukung)." : ""));
}

/* ---------- Hitungan & render (maks 50 baris per halaman) ---------- */
function counts(){
  var ok = 0, sim = 0, man = 0, usedIds = {};
  state.matches.forEach(function(m){
    if (m.photoId) usedIds[m.photoId] = true;
    if (m.kind === "exact") ok++; else if (m.kind === "similar") sim++; else if (m.kind === "manual") man++;
  });
  var matched = ok + sim + man, extra = 0;
  state.photos.forEach(function(p){ if (!usedIds[p.id]) extra++; });
  return { total: state.rows.length, photos: state.photos.length, matched: matched, miss: state.rows.length - matched, extra: extra };
}
function filteredIdx(){
  var out = [];
  for (var ri = 0; ri < state.rows.length; ri++){
    if (view.mode === "miss" && state.matches[ri].photoId) continue;
    if (view.q && (state.rowNorm[ri] || "").indexOf(view.q) < 0) continue;
    out.push(ri);
  }
  return out;
}
/* Saran nama mirip (Levenshtein) TIDAK dihitung sinkron di dalam
   render — itu yang membuat tabel terasa macet sesaat setiap
   render. Render menggambar slot kosong dulu; saran diisi
   belakangan per potongan 8 baris saat browser senggang, dan
   dibatalkan bila render yang lebih baru sudah menggantikannya. */
function deferSuggestions(ris){
  var seq = renderSeq;
  var todo = [];
  ris.forEach(function(ri){ if (!state.matches[ri].photoId) todo.push(ri); });
  if (!todo.length || state.processing) return;
  var i = 0;
  function step(){
    if (seq !== renderSeq) return;
    var end = Math.min(i + 8, todo.length);
    for (; i < end; i++){
      var ri = todo[i];
      var slot = document.querySelector('[data-sug-slot="' + ri + '"]');
      if (!slot) continue;
      var sugs = suggestionsFor(ri);
      if (sugs.length){
        slot.innerHTML = "Saran: " + sugs.map(function(x){
          return '<button type="button" data-sug="' + ri + ':' + x.p.id + '">' + esc(x.p.fileName) + " (" + Math.round(x.s * 100) + "%)</button>";
        }).join(" · ");
      }
    }
    if (i < todo.length) setTimeout(step, 30);
  }
  if (window.requestIdleCallback) requestIdleCallback(function(){ setTimeout(step, 0); }, { timeout: 600 });
  else setTimeout(step, 60);
}
var revealState = "idle"; /* idle | loading | shown */
var revealTimer = null;
function render(){
  renderSeq++;
  var has = state.rows.length > 0 || state.photos.length > 0;
  var complete = state.rows.length > 0 && state.photos.length > 0;
  var tutOpen = document.body.classList.contains("tut-open");
  if (!complete){
    revealState = "idle";
    if (revealTimer){ clearInterval(revealTimer); revealTimer = null; }
  }
  else if (revealState === "idle" && !tutOpen){
    /* Data baru lengkap: loading singkat dengan progres
       [=#......] yang #-nya tumbuh kiri ke kanan, lalu hasil
       muncul dengan transisi halus, tidak tiba-tiba. */
    revealState = "loading";
    var bar = $("waitBar");
    bar.innerHTML = '<span class="match-label">Mencocokkan nama dengan foto</span>' +
      '<span class="match-track" id="matchTrack">[=#.................]</span>' +
      '<span class="match-pct" id="matchPct">0%</span>';
    bar.classList.remove("hidden");
    var t0 = Date.now();
    revealTimer = setInterval(function(){
      var pct = Math.min(100, Math.round((Date.now() - t0) / 600 * 100));
      var filled = Math.max(1, Math.round(pct / 100 * 18));
      var track = $("matchTrack"), pctEl = $("matchPct");
      if (track) track.textContent = "[=" + "#".repeat(filled) + ".".repeat(18 - filled) + "]";
      if (pctEl) pctEl.textContent = pct + "%";
      if (pct >= 100){
        clearInterval(revealTimer); revealTimer = null;
        if (revealState !== "loading") return;
        revealState = "shown";
        bar.classList.add("hidden"); bar.innerHTML = "";
        render();
        [$("hasilSection"), $("outputSection")].forEach(function(el){
          el.classList.remove("reveal-in"); void el.offsetWidth; el.classList.add("reveal-in");
        });
      }
    }, 100);
  } else if (tutOpen) revealState = "shown";
  var showHasil = complete && revealState === "shown";
  $("hasilSection").classList.toggle("hidden", !showHasil);
  $("outputSection").classList.toggle("hidden", !showHasil);
  $("minorBar").classList.toggle("hidden", !has);
  $("st1").classList.toggle("done", state.rows.length > 0);
  $("st2").classList.toggle("done", state.photos.length > 0);
  $("st3").classList.toggle("done", state.rows.length > 0 && state.photos.length > 0);
  $("st4").classList.toggle("done", state.downloaded);
  $("stExcel").textContent = state.rows.length ? state.rows.length + " baris terbaca" : "belum dipilih";
  $("stFoto").textContent = state.photos.length ? state.photos.length + " foto terbaca" : "belum dipilih";
  updateWaitBar();
  if (!has) return;
  var c = counts();
  $("stats").innerHTML =
    '<div class="stat"><div class="n">' + c.total + '</div><div class="l">Nama di Excel</div></div>' +
    '<div class="stat"><div class="n">' + c.photos + '</div><div class="l">Foto di folder</div></div>' +
    '<div class="stat ok"><div class="n">' + c.matched + '</div><div class="l">Sudah cocok</div></div>' +
    '<div class="stat bad"><div class="n">' + c.miss + '</div><div class="l">Belum cocok</div></div>' +
    '<div class="stat warn"><div class="n">' + c.extra + '</div><div class="l">Foto tidak terpakai</div></div>';
  $("matchSummary").textContent = c.total ? (c.matched + " dari " + c.total + " nama sudah cocok dengan foto") : "";

  var list = filteredIdx();
  var pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (view.page > pages) view.page = pages;
  var start = (view.page - 1) * PAGE_SIZE;
  var slice = list.slice(start, start + PAGE_SIZE);
  var html = "";
  slice.forEach(function(ri){
    var name = state.rows[ri][state.nameCol] || "";
    var m = state.matches[ri];
    var p = m.photoId ? photoById(m.photoId) : null;
    var vph = p ? null : phVirtual();
    var badge, photoCell;
    if (p && m.kind === "exact") badge = '<span class="badge ok">Cocok persis</span>';
    else if (p && m.kind === "similar") badge = '<span class="badge sim">Mirip ' + Math.round(m.score * 100) + '% · periksa dulu</span>';
    else if (p) badge = '<span class="badge man">Manual</span>';
    else if (vph) badge = '<span class="badge ph">Foto pengganti</span>';
    else badge = '<span class="badge none">Belum cocok</span>';
    if (p){
      photoCell = '<div class="photocell"><img class="thumb" data-tid="' + p.id + '" data-view="' + ri + '" loading="lazy" decoding="async" title="Klik untuk melihat lebih besar" src="' + thumbURL(p) + '" alt="Foto ' + esc(name) + '" /><div><div class="pf">' + esc(p.fileName) + '</div><div class="pp">' + esc(p.rel) + "</div></div></div>";
    } else if (vph){
      photoCell = '<div class="photocell"><img class="thumb" loading="lazy" decoding="async" src="' + phThumbSrc() + '" alt="Foto pengganti untuk ' + esc(name) + '" /><div><div class="pf">' + esc(vph.fileName) + '</div><div class="pp">' + esc(photoPath(vph)) + "</div></div></div>";
    } else {
      photoCell = '<div class="photocell"><div class="thumb-ph">—</div><div class="pp">belum ada foto</div></div>';
    }
    var sug = (!p && !state.processing) ? '<div class="suggest" data-sug-slot="' + ri + '"></div>' : "";
    html += '<tr data-row="' + ri + '"><td class="num">' + (ri + 1) + "</td>" +
      "<td><strong>" + esc(name) + "</strong>" + sug + "</td>" +
      "<td>" + photoCell + "</td><td>" + badge + "</td>" +
      '<td><button class="btn sm" type="button" data-pick="' + ri + '">' + (p ? "Ganti" : "Pilih foto") + "</button></td></tr>";
  });
  $("tbody").innerHTML = html;
  watchThumbs($("tbody"));
  deferSuggestions(slice);
  $("emptyState").classList.toggle("hidden", slice.length > 0);
  $("pageInfo").textContent = list.length ? ((start + 1) + "–" + (start + slice.length) + " dari " + list.length + " nama · Halaman " + view.page + "/" + pages) : "";
  $("pagePrev").disabled = view.page <= 1;
  $("pageNext").disabled = view.page >= pages;

  var usedIds = {};
  state.matches.forEach(function(m){ if (m.photoId) usedIds[m.photoId] = true; });
  var extras = state.photos.filter(function(p){ return !usedIds[p.id]; });
  $("extraSection").classList.toggle("hidden", extras.length === 0);
  $("extraCount").textContent = extras.length ? "(" + extras.length + " foto)" : "";
  $("extraChips").innerHTML = extras.slice(0, EXTRA_MAX).map(function(p){
    return '<span class="chip">' + esc(p.rel) + "</span>";
  }).join("") + (extras.length > EXTRA_MAX ? '<span class="chip">+ ' + (extras.length - EXTRA_MAX) + " foto lainnya</span>" : "");
  renderOutput();
}

/* ---------- Jangkar scroll untuk aksi pasang/ganti foto ----------
   Klik saran nama mirip atau pilihan manual memicu render ulang
   seluruh tabel. Tombol yang baru saja diklik ikut terhapus dari
   DOM, fokus browser jatuh ke <body>, dan halaman meloncat
   kembali ke atas — pengguna harus scroll ulang dari awal.
   assignPhoto() karena itu mencatat posisi scroll + posisi baris
   yang diklik terhadap viewport SEBELUM render, lalu
   memulihkannya persis di tempat yang sama SESUDAH render:
   baris dijangkar kembali ke offset viewport semula; bila baris
   itu hilang dari tampilan (filter "Belum cocok" atau halaman
   berubah), posisi scroll absolut lama yang dikembalikan
   (dijepit ke tinggi halaman baru). Fokus dipindah ke tombol
   aksi baris yang sama ("Ganti"/"Pilih foto") dengan
   preventScroll, bukan ke elemen di atas halaman. */
function captureRowView(ri){
  var cap = { y: window.pageYOffset || 0, top: null };
  var rowEl = document.querySelector('tr[data-row="' + ri + '"]');
  if (rowEl) cap.top = rowEl.getBoundingClientRect().top;
  return cap;
}
function restoreRowView(cap, ri){
  if (!cap) return;
  function apply(){
    var rowEl = document.querySelector('tr[data-row="' + ri + '"]');
    if (rowEl && cap.top != null){
      var d = rowEl.getBoundingClientRect().top - cap.top;
      if (d) window.scrollTo(0, (window.pageYOffset || 0) + d);
    } else {
      var maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      var y = Math.min(cap.y, maxY);
      if (Math.abs((window.pageYOffset || 0) - y) > 1) window.scrollTo(0, y);
    }
    var btn = document.querySelector('button[data-pick="' + ri + '"]');
    if (btn && document.activeElement !== btn){
      try { btn.focus({ preventScroll: true }); } catch (e) { /* browser lama tanpa opsi focus: biarkan fokus apa adanya */ }
    }
  }
  apply();
  /* Sekali lagi di frame berikutnya: thumbnail/saran yang terisi
     sesaat setelah render bisa menggeser tinggi baris lain. */
  if (window.requestAnimationFrame) requestAnimationFrame(apply);
}

/* ---------- Picker foto manual (satu modal untuk semua baris) ---------- */
function assignPhoto(ri, pid){
  var view0 = captureRowView(ri);
  if (pid != null){
    state.matches.forEach(function(m, i){
      if (m.photoId === pid && i !== ri) state.matches[i] = { photoId: null, kind: null, score: 0 };
    });
    state.matches[ri] = { photoId: pid, kind: "manual", score: 0 };
  } else {
    state.matches[ri] = { photoId: null, kind: null, score: 0 };
  }
  invalidateSuggestions();
  render();
  restoreRowView(view0, ri);
}
function openPicker(ri){
  pickerRow = ri;
  $("pickerWho").textContent = "Memilih foto untuk " + (state.rows[ri][state.nameCol] || "(nama kosong)") + " · " + state.photos.length + " foto tersedia";
  $("pickerUnassign").classList.toggle("hidden", !state.matches[ri].photoId);
  $("pickerSearch").value = "";
  $("pickerBk").classList.remove("hidden");
  renderPicker("");
  setTimeout(function(){ $("pickerSearch").focus(); }, 30);
}
function closePicker(){ $("pickerBk").classList.add("hidden"); pickerRow = -1; }
function renderPicker(q){
  q = normalize(q);
  var usedBy = {};
  state.matches.forEach(function(m, i){ if (m.photoId) usedBy[m.photoId] = i; });
  var shown = 0, total = 0, html = "";
  for (var i = 0; i < state.photos.length; i++){
    var p = state.photos[i];
    if (q && p.norm.indexOf(q) < 0 && p.rel.toLowerCase().indexOf(q) < 0) continue;
    total++;
    if (shown >= PICKER_MAX) continue;
    var usedOther = usedBy[p.id] !== undefined && usedBy[p.id] !== pickerRow;
    var cur = state.matches[pickerRow] && state.matches[pickerRow].photoId === p.id;
    html += '<button type="button" data-pick-id="' + p.id + '"' + (usedOther ? " disabled" : "") + '><img class="thumb sm-thumb" data-tid="' + p.id + '" loading="lazy" decoding="async" src="' + thumbURL(p) + '" alt="" /><span><span class="pf">' + esc(p.fileName) + '</span><br/><span class="pp">' + esc(p.rel) + "</span></span>" +
      (usedOther ? '<span class="used">dipakai di baris ' + (usedBy[p.id] + 1) + "</span>" : "") +
      (cur ? '<span class="used" style="color:var(--accent)">sedang dipakai</span>' : "") + "</button>";
    shown++;
  }
  $("pickerList").innerHTML = html || '<div class="empty">Tidak ada foto yang sesuai dengan pencarian ini.</div>';
  watchThumbs($("pickerList"));
  $("pickerNote").textContent = total > PICKER_MAX
    ? "Menampilkan " + PICKER_MAX + " dari " + total + " foto. Cari nama file untuk mempersempit hasil."
    : (total + " foto ditampilkan.");
}

/* ---------- Popup pratinjau foto (klik thumbnail) ---------- */
var lbList = [], lbPos = -1, lbRow = -1;

/* Pratinjau lightbox ringan: popup TIDAK memakai file asli penuh.
   Yang ditampilkan adalah versi downscale maks sisi 1200px, JPEG
   0.65 — cukup tajam untuk layar, jauh lebih ringan dimuat.
   Hanya pratinjau foto yang sedang dibuka yang disimpan; pindah
   foto atau tutup popup mencabut URL lama, jadi memori tidak
   menumpuk. Selama pratinjau dibuat, thumbnail tabel ditampilkan
   dulu supaya popup langsung terisi. */
var LB_PREVIEW_MAX = 1200;
var lbPreviewFor = null;
function dropLbPreview(){
  if (lbPreviewFor && lbPreviewFor.preview){
    URL.revokeObjectURL(lbPreviewFor.preview);
    lbPreviewFor.preview = null;
  }
  lbPreviewFor = null;
}
function setLbPlaceholder(p){
  var img = $("lbImg"), ph = photoPlaceholder(p);
  if (img.getAttribute("src") !== ph) img.src = ph;
}
function loadLbPreview(p){
  dropLbPreview();
  lbPreviewFor = p;
  if (!p.file) return;
  decodeScaled(p, LB_PREVIEW_MAX, 0.65, function(url){
    if (lbPreviewFor !== p){ if (url) URL.revokeObjectURL(url); return; }
    if (!url){ setLbPlaceholder(p); return; }
    p.preview = url;
    $("lbImg").src = url;
  });
}

/* ---------- Zoom lightbox ----------
   Skala 1 = pas (seluruh foto terlihat, object-fit: contain).
   Zoom mengubah transform foto di dalam stage; geser/pan dibatasi
   supaya foto tidak lari keluar. Reset setiap pindah foto. */
var lbScale = 1, lbTx = 0, lbTy = 0;
function clampLbPan(){
  var st = $("lbStage");
  if (!st) return;
  var mx = st.clientWidth * (lbScale - 1) / 2, my = st.clientHeight * (lbScale - 1) / 2;
  if (lbTx > mx) lbTx = mx; if (lbTx < -mx) lbTx = -mx;
  if (lbTy > my) lbTy = my; if (lbTy < -my) lbTy = -my;
}
function applyLbZoom(){
  clampLbPan();
  var img = $("lbImg");
  img.style.transform = "translate(" + lbTx + "px, " + lbTy + "px) scale(" + lbScale + ")";
  img.classList.toggle("zoomed", lbScale > 1);
  $("lbZoomPct").textContent = Math.round(lbScale * 100) + "%";
  $("lbZoomOut").disabled = lbScale <= 1.001;
  $("lbZoomFit").disabled = lbScale <= 1.001;
}
function setLbZoom(ns, fx, fy){
  ns = Math.min(5, Math.max(1, ns));
  var r = ns / lbScale;
  lbTx = fx - (fx - lbTx) * r;
  lbTy = fy - (fy - lbTy) * r;
  lbScale = ns;
  if (lbScale === 1){ lbTx = 0; lbTy = 0; }
  applyLbZoom();
}
function resetLbZoom(){ lbScale = 1; lbTx = 0; lbTy = 0; applyLbZoom(); }
function lbFocal(cx, cy){
  var r = $("lbStage").getBoundingClientRect();
  return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) };
}

function openLightbox(ri){
  lbList = [];
  state.rows.forEach(function(r, i){ if (state.matches[i].photoId) lbList.push(i); });
  lbPos = lbList.indexOf(ri);
  if (lbPos < 0) return;
  $("lightBk").classList.remove("hidden");
  showLb();
}
function showLb(){
  lbRow = lbList[lbPos];
  var m = state.matches[lbRow];
  var p = photoById(m.photoId);
  if (!p) return;
  var name = state.rows[lbRow][state.nameCol] || "";
  var kindTxt = m.kind === "exact" ? "Cocok persis" : m.kind === "similar" ? ("Mirip " + Math.round(m.score * 100) + "% · periksa dulu") : "Manual";
  $("lbName").textContent = name || "Pratinjau foto";
  /* Metadata dipisah per baris: nama file, path (dipotong ellipsis
     di CSS, path penuh di tooltip), dan status sebagai badge
     tersendiri — tidak lagi satu baris yang membungkus kata
     di tengah seperti "Cocok per / sis". */
  $("lbFile").textContent = p.fileName;
  $("lbFile").title = p.fileName;
  var pathEl = $("lbPath");
  if (p.rel && p.rel !== p.fileName){
    pathEl.textContent = p.rel;
    pathEl.title = p.rel;
    pathEl.classList.remove("hidden");
  } else {
    pathEl.textContent = "";
    pathEl.removeAttribute("title");
    pathEl.classList.add("hidden");
  }
  var stEl = $("lbStatus");
  stEl.textContent = kindTxt;
  stEl.className = "badge lb-status " + (m.kind === "exact" ? "ok" : m.kind === "similar" ? "sim" : "man");
  /* Zoom selalu mulai dari pas setiap foto ditampilkan. Muat
     thumbnail ringan dulu, lalu ganti ke pratinjau downscale
     begitu selesai dibuat — file asli tidak pernah dimuat. */
  resetLbZoom();
  var img = $("lbImg");
  img.removeAttribute("src");
  img.src = p.file ? thumbURL(p) : photoURL(p);
  img.alt = "Foto " + name;
  loadLbPreview(p);
  $("lbCount").textContent = (lbPos + 1) + " dari " + lbList.length + " foto";
  $("lbPrev").disabled = lbList.length <= 1;
  $("lbNext").disabled = lbList.length <= 1;
}
function closeLightbox(){
  $("lightBk").classList.add("hidden");
  lbRow = -1;
  dropLbPreview();
  $("lbImg").removeAttribute("src");
}
function lbStep(d){
  if (lbList.length <= 1) return;
  lbPos = (lbPos + d + lbList.length) % lbList.length;
  showLb();
}

/* ---------- Foto pengganti (placeholder) ----------
   Template bawaan adalah gambar asli pilihan pengguna: siluet
   abu polos (kepala oval terpisah dari bahu lebar membulat) di
   atas latar abu sangat muda, tanpa teks/dekorasi apa pun.
   File-nya tersimpan sebagai aset halaman dalam dua ukuran dari
   gambar yang sama: versi mini 200×300 untuk semua tampilan
   (pratinjau panel & thumbnail baris — ringan, tidak memuat
   file besar), dan versi penuh 4000×6000 yang hanya diambil
   saat tombol unduh template diklik. Fungsi canvas di bawah
   hanya cadangan darurat bila aset penuh gagal diambil. */
function builtinThumbSrc(){ return BUILTIN_PH_THUMB; }
var PH = {
  bg0: "#f0f1f3", bg1: "#e3e5e8", figure: "#6f7276"
};
/* Cadangan darurat: gambar siluet yang sama ke konteks canvas
   (dipakai hanya bila unduhan aset 4000×6000 gagal diambil).
   Semua bentuk digambar dalam koordinat acuan 400×600 lalu
   diskalakan. */
function drawPlaceholderArt(ctx, W, H){
  ctx.save();
  ctx.scale(W / 400, H / 600);
  var g = ctx.createLinearGradient(0, 0, 0, 600);
  g.addColorStop(0, PH.bg0); g.addColorStop(1, PH.bg1);
  ctx.fillStyle = g; ctx.fillRect(0, 0, 400, 600);
  ctx.fillStyle = PH.figure;
  /* Kepala: oval vertikal, terpisah dari bahu */
  ctx.beginPath(); ctx.ellipse(200, 186, 67.5, 96, 0, 0, Math.PI * 2); ctx.fill();
  /* Bahu: elips lebar yang pusatnya di tepi bawah, jadi
     lengkungnya mulai di y318, melebar, dan terpotong bawah */
  ctx.beginPath(); ctx.ellipse(200, 600, 138, 282, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
/* Foto virtual pengganti: cukup berisi fileName/rel supaya
   photoPath() memperlakukannya persis seperti foto asli
   (mode relatif / nama file / lengkap + prefix + pemisah). */
function phVirtual(){
  if (!state.ph.enabled) return null;
  if (state.ph.source === "builtin") return { fileName: BUILTIN_PH_NAME, rel: BUILTIN_PH_NAME };
  if (state.ph.upload) return { fileName: state.ph.upload.name, rel: state.ph.upload.name };
  return null;
}
function phThumbSrc(){
  if (state.ph.source === "upload" && state.ph.upload)
    return state.ph.upload.thumbUrl || state.ph.upload.url || builtinThumbSrc();
  return builtinThumbSrc();
}
function clearPhUpload(){
  var up = state.ph.upload;
  if (!up) return;
  if (up.url) URL.revokeObjectURL(up.url);
  if (up.thumbUrl) URL.revokeObjectURL(up.thumbUrl);
  state.ph.upload = null;
}
function updatePhUI(){
  $("phBody").classList.toggle("hidden", !state.ph.enabled);
  $("phBuiltin").classList.toggle("hidden", state.ph.source !== "builtin");
  $("phUpload").classList.toggle("hidden", state.ph.source !== "upload");
  var bp = $("phBuiltinPrev");
  if (!bp.getAttribute("src")) bp.src = builtinThumbSrc();
  var up = state.ph.upload;
  $("phUploadPrev").classList.toggle("hidden", !up);
  $("phUploadEmpty").classList.toggle("hidden", !!up);
  if (up){
    var prev = $("phUploadPrev");
    var src = up.thumbUrl || up.url;
    if (prev.getAttribute("src") !== src) prev.src = src;
    $("phUploadName").textContent = up.name;
    $("phUploadDims").textContent = up.w ? (up.w + " × " + up.h + " px · " + Math.max(1, Math.round(up.file.size / 1024)) + " KB") : "Dimensi gambar tidak terbaca, tetapi file tetap dapat digunakan.";
  } else {
    $("phUploadPrev").removeAttribute("src");
    $("phUploadName").textContent = "Belum ada gambar dipilih";
    $("phUploadDims").textContent = "Gunakan gambar buatanmu sendiri. Format JPG, PNG, WEBP, atau TIF.";
  }
  $("phRemoveBtn").disabled = !up;
  $("phCopyBtn").disabled = !up;
  $("phPickBtn").textContent = up ? "Ganti gambar" : "Pilih gambar";
  var v = phVirtual();
  $("phPathVal").textContent = v ? photoPath(v) : "(belum dipilih)";
}
function downloadBlob(blob, name){
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 400);
}
function handlePhFile(file){
  if (!file) return;
  var ext = extOf(file.name);
  var isImg = (file.type && file.type.indexOf("image/") === 0) || IMG_EXT.indexOf(ext) >= 0;
  if (!isImg){ toast("File tersebut bukan gambar. Pilih file JPG, PNG, WEBP, atau TIF."); return; }
  var url = URL.createObjectURL(file);
  var img = new Image();
  img.onload = function(){
    clearPhUpload();
    var up = { file: file, name: file.name, url: url, thumbUrl: null, w: img.naturalWidth, h: img.naturalHeight };
    state.ph.upload = up;
    /* Thumbnail kecil untuk pratinjau panel & tabel — file asli
       tidak dirender penuh hanya untuk gambar 56px/42px. */
    decodeScaled({ file: file }, 168, 0.6, function(turl){
      if (state.ph.upload !== up){ if (turl) URL.revokeObjectURL(turl); return; }
      if (turl){ up.thumbUrl = turl; updatePhUI(); render(); }
    });
    updatePhUI(); render();
    toast("Foto pengganti diganti menjadi " + file.name + ".");
  };
  img.onerror = function(){
    if (ext === "tif" || ext === "tiff"){
      /* TIF sering tidak bisa didekode Chrome, tapi sah untuk
         InDesign — terima apa adanya tanpa dimensi/pratinjau. */
      clearPhUpload();
      state.ph.upload = { file: file, name: file.name, url: url, thumbUrl: null, w: 0, h: 0 };
      updatePhUI(); render();
      toast("Foto pengganti diganti menjadi " + file.name + ". Pratinjau TIF tidak tersedia di browser ini.");
    } else {
      URL.revokeObjectURL(url);
      toast("Gambar tidak bisa dibaca. File mungkin rusak — coba gambar lain.");
    }
  };
  img.src = url;
}

/* ---------- Output InDesign ---------- */
function currentSep(){ var el = document.querySelector('input[name="sep"]:checked'); return el ? el.value : "\\"; }
function currentFmt(){ var el = document.querySelector('input[name="fmt"]:checked'); return el ? el.value : "txt"; }
function currentMode(){ var el = document.querySelector('input[name="pm"]:checked'); return el ? el.value : "rel"; }
function photoPath(p){
  var sep = currentSep(), mode = currentMode();
  if (state.zipMode) return "Foto" + sep + p.fileName;
  if (mode === "name") return p.fileName;
  if (mode === "abs"){
    var prefix = $("prefixInput").value.trim();
    var rest = p.rel;
    if (rest.indexOf("/") >= 0 && prefix) rest = rest.slice(rest.indexOf("/") + 1);
    return prefix ? (prefix.replace(/[\\/]+$/, "") + sep + rest.split("/").join(sep)) : rest.split("/").join(sep);
  }
  return p.rel.split("/").join(sep);
}
function buildOutput(){
  var fmt = currentFmt(), delim = fmt === "csv" ? "," : "\t";
  var imgCol = $("imgColInput").value.trim() || "@Foto";
  while (state.headers.indexOf(imgCol) >= 0) imgCol += "2";
  function cell(v){
    v = String(v == null ? "" : v);
    if (fmt === "csv" && /[",\n]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
    return v.replace(/[\t\r\n]+/g, " ");
  }
  var lines = [state.headers.map(cell).concat([cell(imgCol)]).join(delim)];
  state.rows.forEach(function(row, ri){
    var m = state.matches[ri];
    var rp = m.photoId ? photoById(m.photoId) : null;
    var p = rp || phVirtual();
    lines.push(row.map(cell).concat([cell(p ? photoPath(p) : "")]).join(delim));
  });
  return lines.join("\r\n");
}
/* Peringatan penempatan file hasil: penyebab paling sering
   InDesign bilang foto hilang adalah file .txt tertinggal di
   Downloads, sedangkan path fotonya relatif. Sebut nama folder
   aslinya supaya pengguna tidak perlu menebak. */
function pathPlaceText(){
  var mode = currentMode();
  var first = state.photos[0];
  var root = first && first.rel.indexOf("/") >= 0 ? first.rel.split("/")[0] : "";
  if (mode === "abs"){
    return $("prefixInput").value.trim()
      ? "Path Lengkap sudah menunjuk folder foto. File hasil boleh ditaruh di mana saja."
      : "Isi awalan path folder foto dulu. Tanpa itu, file hasil tetap harus sejajar folder foto.";
  }
  if (mode === "name")
    return "Setelah unduh, taruh file hasil di folder yang sama dengan file foto. Jangan tertinggal di Downloads.";
  return root
    ? "Setelah unduh, taruh file hasil sejajar folder \u201c" + root + "\u201d. Jangan di dalam folder itu atau Downloads, nanti InDesign bilang foto hilang."
    : "Setelah unduh, taruh file hasil di folder yang sama dengan file foto. Jangan tertinggal di Downloads.";
}
function renderOutput(){
  var pv = $("phPathVal");
  if (pv){ var v = phVirtual(); pv.textContent = v ? photoPath(v) : "(belum dipilih)"; }
  var pp = $("pathPlace");
  if (pp) pp.textContent = state.photos.length ? pathPlaceText() : "";
}
/* Nama file dari input pengguna: buang karakter yang dilarang
   sistem file ( / \ : * ? " < > | ) supaya unduhan tidak gagal. */
function safeFileName(s){
  return String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim() || "data-merge-indesign";
}
function download(name, text, mime){
  /* InDesign menolak file UTF-8 ber-BOM ("not a supported file
     format"). Tulis UTF-16LE ber-BOM, format Unicode Text yang
     dibaca Data Merge. */
  var buf = new Uint8Array(2 + text.length * 2);
  buf[0] = 0xFF; buf[1] = 0xFE;
  for (var i = 0; i < text.length; i++){
    var c = text.charCodeAt(i);
    buf[2 + i * 2] = c & 0xFF; buf[3 + i * 2] = c >> 8;
  }
  var blob = new Blob([buf], { type: mime + ";charset=utf-16le" });
  var a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 400);
}

/* ---------- Reset ---------- */
function resetAll(){
  state.runId++;
  revokePhotoURLs();
  clearPhUpload();
  state.ph.enabled = false; state.ph.source = "builtin";
  $("phEnable").checked = false;
  document.querySelectorAll('input[name="phsrc"]').forEach(function(r){ r.checked = r.value === "builtin"; });
  updatePhUI();

/* Ingat setting Data Merge di perangkat ini (localStorage):
   reload halaman tidak menggeser pilihan pengguna. */
(function(){
  var KEY = "sinkron-setting-datamerge-v1";
  var radios = ["pm", "sep", "fmt", "phsrc"];
  var texts = ["prefixInput", "imgColInput", "outName"];
  function save(){
    if (document.body.classList.contains("tut-open")) return;
    var s = {};
    radios.forEach(function(n){
      var el = document.querySelector('input[name="' + n + '"]:checked');
      if (el) s[n] = el.value;
    });
    texts.forEach(function(id){ s[id] = $(id).value; });
    s.phEnable = $("phEnable").checked;
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {}
  }
  try {
    var s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s){
      radios.forEach(function(n){
        if (!s[n]) return;
        var el = document.querySelector('input[name="' + n + '"][value="' + s[n] + '"]');
        if (el && !el.checked){ el.checked = true; el.dispatchEvent(new Event("change")); }
      });
      texts.forEach(function(id){ if (typeof s[id] === "string") $(id).value = s[id]; });
      if (typeof s.phEnable === "boolean" && $("phEnable").checked !== s.phEnable){
        $("phEnable").checked = s.phEnable;
        $("phEnable").dispatchEvent(new Event("change"));
      }
    }
  } catch (e) {}
  $("outputSection").addEventListener("change", save);
  $("outputSection").addEventListener("input", save);
})();
  state.headers = []; state.rows = []; state.rowNorm = []; state.photos = []; state.matches = [];
  state.workbook = null; state.processing = false; state.downloaded = false;
  view.page = 1; view.q = ""; view.mode = "all";
  $("searchBox").value = "";
  $("filterAll").classList.add("on"); $("filterMiss").classList.remove("on");
  ["excelName", "fotoName"].forEach(function(id){ $(id).classList.add("hidden"); $(id).textContent = ""; });
  $("dropExcel").classList.remove("has"); $("dropFoto").classList.remove("has");
  $("sheetField").classList.add("hidden"); $("colField").classList.add("hidden");
  $("procBar").classList.add("hidden"); $("procNote").classList.add("hidden");
  clearLoader("procNote"); clearLoader("excelLoading"); clearLoader("fotoLoading");
  invalidateSuggestions();
  render();
}
/* ---------- Events ---------- */
$("dropExcel").addEventListener("click", function(){ $("fileExcel").click(); });
$("dropExcel").addEventListener("keydown", function(e){ if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileExcel").click(); } });
$("fileExcel").addEventListener("change", function(){ handleExcelFile(this.files[0]); this.value = ""; });
$("sheetSel").addEventListener("change", function(){ loadSheet(this.value); });
$("colSel").addEventListener("change", function(){
  state.nameCol = parseInt(this.value, 10) || 0;
  state.rowNorm = state.rows.map(function(r){ return normalize(r[state.nameCol] || ""); });
  view.page = 1; runMatch();
});

$("dropFoto").addEventListener("click", function(){ $("fileFolder").click(); });
$("dropFoto").addEventListener("keydown", function(e){ if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileFolder").click(); } });
$("fileFolder").addEventListener("change", function(){ addPhotos(filesToEntries(this.files)); this.value = ""; });
$("btnFiles").addEventListener("click", function(){ $("fileMulti").click(); });
$("fileMulti").addEventListener("change", function(){ addPhotos(filesToEntries(this.files)); this.value = ""; });

/* Jatuhkan folder lewat drag & drop: telusuri entri folder secara
   rekursif (termasuk subfolder) — DataTransfer.files biasa tidak
   menjamin isi subfolder ikut terbawa. */
function readDropEntry(entry, path){
  return new Promise(function(res){
    if (entry.isFile){
      entry.file(function(f){ res([{ file: f, rel: path + f.name }]); }, function(){ res([]); });
    } else if (entry.isDirectory){
      var reader = entry.createReader(), all = [];
      (function batch(){
        reader.readEntries(function(list){
          if (!list.length){ res(all); return; }
          Promise.all(list.map(function(en){ return readDropEntry(en, path + entry.name + "/"); })).then(function(rs){
            rs.forEach(function(r){ all = all.concat(r); });
            batch();
          });
        }, function(){ res(all); });
      })();
    } else res([]);
  });
}
function dropToEntries(dt){
  var entries = [];
  if (dt.items){
    for (var i = 0; i < dt.items.length; i++){
      var en = dt.items[i].webkitGetAsEntry ? dt.items[i].webkitGetAsEntry() : null;
      if (en) entries.push(en);
    }
  }
  if (!entries.length) return Promise.resolve(filesToEntries(dt.files));
  return Promise.all(entries.map(function(en){ return readDropEntry(en, ""); })).then(function(rs){
    var out = [];
    rs.forEach(function(r){ out = out.concat(r); });
    return out;
  });
}

[["dropExcel", function(dt){ if (dt.files && dt.files.length) handleExcelFile(dt.files[0]); }],
 ["dropFoto", function(dt){ showLoader("fotoLoading", "Membaca folder foto"); dropToEntries(dt).then(function(list){ if (list.length) addPhotos(list); else clearLoader("fotoLoading"); }); }]].forEach(function(pair){
  var el = $(pair[0]);
  el.addEventListener("dragover", function(e){ e.preventDefault(); el.classList.add("over"); });
  el.addEventListener("dragleave", function(){ el.classList.remove("over"); });
  el.addEventListener("drop", function(e){
    e.preventDefault(); el.classList.remove("over");
    if (e.dataTransfer) pair[1](e.dataTransfer);
  });
});

$("tbody").addEventListener("click", function(e){
  var imgEl = e.target.closest("img[data-view]");
  if (imgEl){ openLightbox(parseInt(imgEl.getAttribute("data-view"), 10)); return; }
  var sug = e.target.closest("button[data-sug]");
  if (sug){
    /* Cegah aksi bawaan apa pun (navigasi/submit) — klik saran
       hanya memasangkan foto, halaman tidak boleh bergerak. */
    e.preventDefault();
    var parts = sug.getAttribute("data-sug").split(":");
    assignPhoto(parseInt(parts[0], 10), parseInt(parts[1], 10));
    toast("Foto berhasil dipasangkan.");
    return;
  }
  var pick = e.target.closest("button[data-pick]");
  if (pick){
    if (!state.photos.length){ toast("Belum ada foto yang dipilih. Pilih folder foto terlebih dahulu."); return; }
    openPicker(parseInt(pick.getAttribute("data-pick"), 10));
  }
});
$("searchBox").addEventListener("input", debounce(function(){ view.q = normalize(this.value); view.page = 1; render(); }, 200));
function setMode(m){
  view.mode = m; view.page = 1;
  $("filterAll").classList.toggle("on", m === "all");
  $("filterMiss").classList.toggle("on", m === "miss");
  render();
}
$("filterAll").addEventListener("click", function(){ setMode("all"); });
$("filterMiss").addEventListener("click", function(){ setMode("miss"); });
$("pagePrev").addEventListener("click", function(){ if (view.page > 1){ view.page--; render(); } });
$("pageNext").addEventListener("click", function(){ view.page++; render(); });

$("pickerSearch").addEventListener("input", debounce(function(){ renderPicker(this.value); }, 150));
$("pickerList").addEventListener("click", function(e){
  var btn = e.target.closest("button[data-pick-id]");
  if (!btn || btn.disabled) return;
  e.preventDefault();
  assignPhoto(pickerRow, parseInt(btn.getAttribute("data-pick-id"), 10));
  closePicker();
  toast("Foto berhasil dipasangkan.");
});
$("pickerUnassign").addEventListener("click", function(){
  assignPhoto(pickerRow, null); closePicker(); toast("Pasangan foto dilepas.");
});
$("pickerClose").addEventListener("click", closePicker);
$("pickerBk").addEventListener("click", function(e){ if (e.target === this) closePicker(); });
$("btnJumpOutput").addEventListener("click", function(){
  $("outputSection").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("lbClose").addEventListener("click", closeLightbox);
/* Pratinjau yang tidak bisa didekode browser (mis. TIF) diganti
   placeholder inisial — tidak tampil sebagai ikon gambar rusak. */
$("lbImg").addEventListener("error", function(){
  if (lbRow < 0 || !state.matches[lbRow]) return;
  var p = photoById(state.matches[lbRow].photoId);
  if (p) setLbPlaceholder(p);
});
$("lbPrev").addEventListener("click", function(){ lbStep(-1); });
$("lbNext").addEventListener("click", function(){ lbStep(1); });
/* --- Zoom: tombol, roda mouse, klik dua kali, geser, pinch --- */
$("lbZoomIn").addEventListener("click", function(){ setLbZoom(lbScale * 1.3, 0, 0); });
$("lbZoomOut").addEventListener("click", function(){ setLbZoom(lbScale / 1.3, 0, 0); });
$("lbZoomFit").addEventListener("click", resetLbZoom);
var lbStageEl = $("lbStage");
lbStageEl.addEventListener("wheel", function(e){
  e.preventDefault();
  var f = lbFocal(e.clientX, e.clientY);
  setLbZoom(lbScale * (e.deltaY < 0 ? 1.15 : 1 / 1.15), f.x, f.y);
}, { passive: false });
lbStageEl.addEventListener("dblclick", function(e){
  if (lbScale > 1) resetLbZoom();
  else { var f = lbFocal(e.clientX, e.clientY); setLbZoom(2.5, f.x, f.y); }
});
var lbPtrs = {}, lbDragId = null, lbLastX = 0, lbLastY = 0, lbPinchD = 0;
lbStageEl.addEventListener("pointerdown", function(e){
  lbPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
  try { lbStageEl.setPointerCapture(e.pointerId); } catch (err) {}
  var ids = Object.keys(lbPtrs);
  if (ids.length === 2){
    var a = lbPtrs[ids[0]], b = lbPtrs[ids[1]];
    lbPinchD = Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
    lbDragId = null;
  } else if (ids.length === 1){
    lbDragId = e.pointerId; lbLastX = e.clientX; lbLastY = e.clientY;
    if (lbScale > 1) $("lbImg").classList.add("grabbing");
  }
});
lbStageEl.addEventListener("pointermove", function(e){
  if (!lbPtrs[e.pointerId]) return;
  lbPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
  var ids = Object.keys(lbPtrs);
  if (ids.length === 2){
    var a = lbPtrs[ids[0]], b = lbPtrs[ids[1]];
    var d = Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
    if (lbPinchD > 0 && d > 0){
      var f = lbFocal((a.x + b.x) / 2, (a.y + b.y) / 2);
      setLbZoom(lbScale * d / lbPinchD, f.x, f.y);
    }
    lbPinchD = d;
  } else if (e.pointerId === lbDragId && lbScale > 1){
    lbTx += e.clientX - lbLastX;
    lbTy += e.clientY - lbLastY;
    lbLastX = e.clientX; lbLastY = e.clientY;
    applyLbZoom();
  }
});
function lbPtrEnd(e){
  delete lbPtrs[e.pointerId];
  if (e.pointerId === lbDragId) lbDragId = null;
  if (Object.keys(lbPtrs).length < 2) lbPinchD = 0;
  $("lbImg").classList.remove("grabbing");
}
lbStageEl.addEventListener("pointerup", lbPtrEnd);
lbStageEl.addEventListener("pointercancel", lbPtrEnd);
lbStageEl.addEventListener("dragstart", function(e){ e.preventDefault(); });
$("lbChange").addEventListener("click", function(){
  var r = lbRow;
  closeLightbox();
  if (r >= 0) openPicker(r);
});
$("lightBk").addEventListener("click", function(e){ if (e.target === this) closeLightbox(); });
document.addEventListener("keydown", function(e){
  var lbOpen = !$("lightBk").classList.contains("hidden");
  if (e.key === "Escape"){
    if (lbOpen) closeLightbox();
    else if (!$("pickerBk").classList.contains("hidden")) closePicker();
  }
  if (lbOpen){
    if (e.key === "ArrowRight") lbStep(1);
    if (e.key === "ArrowLeft") lbStep(-1);
    if (e.key === "+" || e.key === "=") setLbZoom(lbScale * 1.3, 0, 0);
    if (e.key === "-") setLbZoom(lbScale / 1.3, 0, 0);
    if (e.key === "0") resetLbZoom();
  }
});

document.querySelectorAll('input[name="pm"]').forEach(function(r){
  r.addEventListener("change", function(){
    $("prefixField").classList.toggle("hidden", currentMode() !== "abs");
    renderOutput();
  });
});
["sep", "fmt"].forEach(function(nm){
  document.querySelectorAll('input[name="' + nm + '"]').forEach(function(r){ r.addEventListener("change", renderOutput); });
});
$("prefixInput").addEventListener("input", debounce(renderOutput, 200));
$("imgColInput").addEventListener("input", debounce(renderOutput, 200));
$("outName").addEventListener("input", debounce(renderOutput, 200));

/* ---------- Events foto pengganti ---------- */
$("phEnable").addEventListener("change", function(){
  state.ph.enabled = this.checked;
  updatePhUI(); render();
});
document.querySelectorAll('input[name="phsrc"]').forEach(function(r){
  r.addEventListener("change", function(){
    state.ph.source = this.value;
    updatePhUI(); render();
  });
});
$("phPickBtn").addEventListener("click", function(){ $("phFile").click(); });
$("phFile").addEventListener("change", function(){ handlePhFile(this.files[0]); this.value = ""; });
$("phRemoveBtn").addEventListener("click", function(){
  clearPhUpload();
  updatePhUI(); render();
  toast("Gambar pengganti pilihanmu dihapus.");
});
$("phCopyBtn").addEventListener("click", function(){
  var up = state.ph.upload;
  if (up) downloadBlob(up.file, up.name);
});
$("phDownloadTpl").addEventListener("click", function(){
  /* Unduh file template asli 4000×6000 dari aset halaman —
     gambar persis yang tampil di pratinjau. File besar ini
     hanya diambil saat tombol diklik, tidak saat halaman dibuka. */
  function done(){
    toast("Template " + BUILTIN_PH_NAME + " terunduh. Letakkan file itu sesuai path pada kolom foto.");
  }
  function fallbackCanvas(){
    var cv = document.createElement("canvas");
    cv.width = 4000; cv.height = 6000;
    var ctx = cv.getContext("2d");
    if (!ctx || !cv.toBlob){ toast("Template gagal diunduh. Coba lagi."); return; }
    drawPlaceholderArt(ctx, 4000, 6000);
    cv.toBlob(function(b){
      if (!b){ toast("Template gagal diunduh. Coba lagi."); return; }
      downloadBlob(b, BUILTIN_PH_NAME); done();
    }, "image/jpeg", 0.92);
  }
  if (window.fetch){
    fetch(BUILTIN_PH_FULL).then(function(r){
      if (!r.ok) throw new Error("http " + r.status);
      return r.blob();
    }).then(function(b){
      downloadBlob(b, BUILTIN_PH_NAME); done();
    }).catch(fallbackCanvas);
  } else fallbackCanvas();
});
updatePhUI();

/* Paket ZIP: file Data Merge + foto dalam satu unduhan, path
   relatif "Foto\nama.jpg" selalu ketemu sesudah diekstrak,
   tanpa perlu mengatur path manual di InDesign. */
var _crcTable = null;
function crc32(bytes){
  if (!_crcTable){
    _crcTable = [];
    for (var n = 0; n < 256; n++){
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      _crcTable[n] = c >>> 0;
    }
  }
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < bytes.length; i++) crc = _crcTable[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function utf16Bytes(text){
  var buf = new Uint8Array(2 + text.length * 2);
  buf[0] = 0xFF; buf[1] = 0xFE;
  for (var i = 0; i < text.length; i++){
    var c = text.charCodeAt(i);
    buf[2 + i * 2] = c & 0xFF; buf[3 + i * 2] = c >> 8;
  }
  return buf;
}
function makeZip(entries){
  var enc = new TextEncoder(), chunks = [], central = [], offset = 0;
  entries.forEach(function(e){
    var name = enc.encode(e.name), crc = crc32(e.data), size = e.data.length;
    var head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true);
    head.setUint16(6, 0x0800, true);
    head.setUint32(14, crc, true); head.setUint32(18, size, true); head.setUint32(22, size, true);
    head.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(head.buffer), name, e.data);
    var cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, size, true); cen.setUint32(24, size, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + size;
  });
  var cenSize = central.reduce(function(a, c){ return a + c.length; }, 0);
  var end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true);
  return new Blob(chunks.concat(central, [new Uint8Array(end.buffer)]), { type: "application/zip" });
}
$("btnZip").addEventListener("click", function(){
  var fmt = currentFmt();
  var base = safeFileName($("outName").value);
  state.zipMode = true;
  var text = buildOutput();
  state.zipMode = false;
  var entries = [{ name: base + "." + fmt, data: utf16Bytes(text) }];
  var seen = {}, jobs = [];
  state.rows.forEach(function(row, ri){
    var m = state.matches[ri];
    var p = (m && m.photoId) ? photoById(m.photoId) : null;
    if (p && p.file && !seen[p.fileName]){
      seen[p.fileName] = 1;
      jobs.push(p.file.arrayBuffer().then(function(ab){
        entries.push({ name: "Foto/" + p.fileName, data: new Uint8Array(ab) });
      }));
    }
  });
  var vph = phVirtual();
  var needPh = vph && state.rows.some(function(row, ri){
    var m = state.matches[ri]; return !(m && m.photoId);
  });
  if (needPh && !seen[vph.fileName]){
    seen[vph.fileName] = 1;
    if (state.ph.source === "upload" && state.ph.upload){
      jobs.push(state.ph.upload.arrayBuffer().then(function(ab){
        entries.push({ name: "Foto/" + vph.fileName, data: new Uint8Array(ab) });
      }));
    } else {
      jobs.push(fetch(BUILTIN_PH_FULL).then(function(r){ return r.arrayBuffer(); }).then(function(ab){
        entries.push({ name: "Foto/" + vph.fileName, data: new Uint8Array(ab) });
      }).catch(function(){}));
    }
  }
  Promise.all(jobs).then(function(){
    downloadBlob(makeZip(entries), base + ".zip");
    state.downloaded = true;
    $("st4").classList.add("done");
    toast("Paket ZIP terunduh. Ekstrak dulu, lalu pilih file di dalamnya sebagai Data Source di InDesign.");
  });
});
$("btnDownload").addEventListener("click", function(){
  if (currentMode() === "abs" && !$("prefixInput").value.trim()){
    toast("Isi alamat folder foto dulu, contoh D:\\Foto\\Kelas 1. Buka foldernya di Explorer, salin alamatnya, tempel di kolom itu.");
    $("prefixInput").focus();
    return;
  }
  var fmt = currentFmt();
  var base = safeFileName($("outName").value);
  download(base + "." + fmt, buildOutput(), "text/plain");
  state.downloaded = true;
  $("st4").classList.add("done");
  toast("File Data Merge terunduh. " + pathPlaceText());
});
function fallbackCopy(txt){
  var ta = document.createElement("textarea");
  ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); } catch (e) {}
  ta.remove();
}
/* Salin data bermasalah: langsung intinya saja, 3 kolom tetap
   (Nama, Masalah, Foto) format tab siap tempel ke spreadsheet.
   Bahasa sehari-hari supaya orang biasa langsung paham.
   Urut per masalah: belum ada foto, mirip, lalu foto tanpa Excel. */
$("btnCopyMiss").addEventListener("click", function(){
  function cell(v){
    var s = String(v == null ? "" : v).replace(/[\t\r\n]+/g, " ").trim();
    /* Nama diawali = + - @ bisa dibaca spreadsheet sebagai rumus */
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return s;
  }
  var belum = [], mirip = [], tanpaExcel = [];
  state.rows.forEach(function(row, ri){
    var m = state.matches[ri] || { photoId: null, kind: null, score: 0 };
    if (m.photoId && m.kind !== "similar") return;
    var p = m.photoId ? photoById(m.photoId) : null;
    var nama = cell(row[state.nameCol]) || "(nama kosong di Excel)";
    if (p) mirip.push([nama, "Mirip " + Math.round(m.score * 100) + "%, periksa dulu", cell(p.fileName)].join("\t"));
    else belum.push([nama, "Belum ada foto", ""].join("\t"));
  });
  var used = {};
  state.matches.forEach(function(m){ if (m && m.photoId) used[m.photoId] = true; });
  state.photos.forEach(function(p){
    if (used[p.id]) return;
    tanpaExcel.push([cell(p.base) || cell(p.fileName), "Ada foto, tapi tidak ada di Excel", cell(p.fileName)].join("\t"));
  });
  var lines = ["Nama\tMasalah\tFoto"].concat(belum, mirip, tanpaExcel);
  var n = lines.length - 1;
  if (!n){ toast("Semua data sudah cocok, tidak ada yang perlu disalin."); return; }
  var txt = lines.join("\r\n");
  function done(){ toast(n + " data bermasalah tersalin. Tempel ke spreadsheet-mu."); }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, function(){ fallbackCopy(txt); done(); });
  else { fallbackCopy(txt); done(); }
});


/* Jaring pengaman foto: gambar mini yang gagal dimuat (format tak
   terdekode, blob sudah dicabut) diganti placeholder inisial —
   tidak pernah tampil sebagai ikon gambar rusak. Error pada <img>
   tidak menggelembung, jadi didengar pada fase capture. */
document.addEventListener("error", function(e){
  var t = e.target;
  if (!t || t.tagName !== "IMG" || !t.getAttribute("data-tid") || t.dataset.fbk) return;
  t.dataset.fbk = "1";
  var p = photoById(parseInt(t.getAttribute("data-tid"), 10));
  if (p) t.src = photoPlaceholder(p);
}, true);

/* ---------- Player radio iSWARA multi-kota ----------
   UI/UX mengikuti pola "Now playing" Bencho Sound: bar kecil
   (sleeve, nama stasiun, prev/play/next, garis progres live)
   membuka jadi player penuh selebar bar-nya. Prev/next dan
   grid stasiun mengganti kota; hati menandai favorit yang
   jadi stasiun awal kunjungan berikutnya.
   Stream publik Radiojar per kota, tanpa API key. Radio
   mencoba autoplay volume tersimpan (awal 10%) agar tidak
   mengagetkan; kalau browser memblokir autoplay bersuara,
   stream DIMATIKAN TOTAL (src dicabut) sampai interaksi
   pertama — stream tanpa suara tetap mengunduh & mendekode
   audio di latar dan membuat halaman terasa berat. Berhenti
   juga mencabut src supaya unduhan benar-benar berhenti. */
(function(){
  var player = $("player"), audio = $("radioAudio");
  if (!player || !audio) return; /* radio dihapus */
  /* Jakarta tetap iSWARA (satu-satunya yang redirect https).
     Kota lain memakai radio populer setempat dengan stream
     https yang terverifikasi bunyi (sumber: radio-browser). */
  var STATIONS = [
    { id: "jakarta",     name: "iSWARA Jakarta",    city: "Jakarta",     freq: "101.4", stream: "https://stream.radiojar.com/4ywdgup3bnzuv" },
    { id: "makassar",    name: "Venus FM Makassar", city: "Makassar",    freq: "",  stream: "https://stream.zeno.fm/3wiuocujuobtv" },
    { id: "bandung",     name: "Rama FM Bandung",   city: "Bandung",     freq: "104.7", stream: "https://i.klikhost.com/8330/;" },
    { id: "jogja",       name: "GCD FM Jogja",      city: "Jogja",       freq: "98.6",  stream: "https://studio1.indostreamers.com:8014/stream/1/" },
    { id: "medan",       name: "Voks Radio Medan",  city: "Medan",       freq: "", stream: "https://svara-stream.radioddns.net/medan_voksradio" },
    { id: "banjarmasin", name: "Sun FM Banjarmasin",city: "Banjarmasin", freq: "103.5", stream: "https://a1.siar.us/listen/sunfm/radio.mp3" },
    { id: "semarang",    name: "Rasika FM Semarang",city: "Semarang",    freq: "", stream: "https://svara-stream.radioddns.net/rasikafm_stereo" },
    { id: "surabaya",    name: "Elshinta Surabaya", city: "Surabaya",    freq: "",  stream: "https://stream-ssl.arenastreaming.com:8030/surabaya" },
    { id: "palembang",   name: "Sonora Palembang",  city: "Palembang",   freq: "", stream: "https://mediacp-sg2.arenastreaming.com:8004/stream" }
  ];
  function store(k, v){
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
    } catch (e) { return null; }
  }
  var favId = store("sinkron-radio-favorit-v2") || "jakarta";
  var cur = 0;
  STATIONS.forEach(function(s, i){ if (s.id === favId) cur = i; });
  var wantPlay = false, elapsedSec = 0, elapsedTimer = null;
  var savedVol = parseInt(store("sinkron-radio-volume"), 10);
  audio.volume = (savedVol >= 0 && savedVol <= 100 ? savedVol : 10) / 100;
  $("plVol").value = Math.round(audio.volume * 100);
  $("plVolVal").textContent = Math.round(audio.volume * 100) + "%";

  function station(){ return STATIONS[cur]; }
  function setStatus(t){ $("plStatus").textContent = t; }
  function setStatusFail(){
    $("plStatus").innerHTML = "Siaran gagal dimuat di halaman ini. " +
      '<a href="' + station().stream + '" target="_blank" rel="noopener">Buka siaran langsung</a>';
  }
  function fmtElapsed(s){
    var m = Math.floor(s / 60), d = s % 60;
    return m + ":" + (d < 10 ? "0" : "") + d;
  }
  function startElapsed(){
    if (elapsedTimer) return;
    elapsedTimer = setInterval(function(){
      elapsedSec++;
      $("plElapsed").textContent = fmtElapsed(elapsedSec);
    }, 1000);
  }
  function stopElapsed(){
    if (elapsedTimer) clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
  function renderStations(){
    $("plStations").innerHTML = STATIONS.map(function(s, i){
      return '<button type="button" class="pl-station-btn' + (i === cur ? " on" : "") +
        '" data-station="' + i + '" role="option" aria-selected="' + (i === cur) + '"' + '>' +
        "<b>" + s.city + "</b><span>" + (s.freq ? s.freq + " FM" : s.name.split(" ")[0]) + "</span></button>";
    }).join("");
  }
  function renderStation(){
    var s = station();
    $("plName").textContent = s.name;
    $("plSub").textContent = (s.freq ? s.freq + " FM · " : "") + "Siaran langsung";
    $("plSleeve").style.filter = "hue-rotate(" + (cur * 38) + "deg)";
    $("plRestoreText").textContent = s.name + " " + s.freq;
    $("plFav").setAttribute("aria-pressed", s.id === favId ? "true" : "false");
    $("plPlay").setAttribute("aria-label",
      (player.classList.contains("playing") ? "Jeda" : "Putar") + " " + s.name);
    renderStations();
    fetchNowPlaying();
  }
  /* API Radiojar (publik, CORS terbuka): lagu/acara yang sedang
     diputar stasiun ini. Judul generik stasiun diabaikan. */
  var npSeq = 0;
  function fetchNowPlaying(){
    var s = station(), seq = ++npSeq;
    if (s.id !== "jakarta"){ $("plRecent").innerHTML = ""; return; }
    var sid = s.stream.split("/").pop();
    fetch("https://www.radiojar.com/api/stations/" + sid + "/now_playing/")
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(d){
        if (!d || seq !== npSeq) return;
        var title = (d.title || "").trim(), artist = (d.artist || "").trim();
        if (title && !/FM|I-RADIO|ISWARA/i.test(title))
          $("plSub").textContent = s.freq + " FM · " + (artist ? artist + " — " : "") + title;
        $("plSleeve").style.backgroundImage = "url(" + (d.thumb ||
          "https://assets-static.iswaranetwork.com/2025/03/PLAYER-ISWARA-2025-COVER.jpg") + ")";
      })
      .catch(function(){ /* API gagal: subtitle bawaan tetap */ });
    /* Riwayat lagu resmi (endpoint yang sama dipakai
       iswaranetwork.com/streaming) */
    fetch("https://www.radiojar.com/api/stations/" + sid + "/tracks/")
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(list){
        if (!list || seq !== npSeq) return;
        var songs = list.filter(function(t){
          return t.track && !/ISWARA|I-RADIO/i.test(t.track);
        }).slice(-3).reverse();
        $("plRecent").innerHTML = songs.length
          ? "<span>Lagu terakhir</span>" + songs.map(function(t){
              return "<p>" + esc((t.artist ? t.artist + " — " : "") + t.track) + "</p>";
            }).join("")
          : "";
      })
      .catch(function(){});
  }
  setInterval(fetchNowPlaying, 30000);
  function setOpen(open){
    player.classList.toggle("open", open);
    $("plExpand").setAttribute("aria-expanded", open ? "true" : "false");
  }
  var radioRetry = 0;
  function playRadio(){
    wantPlay = true;
    showLoader("plLoading", "Menghubungkan ke siaran " + station().name);
    setStatus("Menghubungkan ke siaran…");
    if (audio.paused){
      audio.src = station().stream;
      audio.load(); audio.dataset.needReload = "";
    }
    var pr = audio.play();
    if (pr && pr.catch) pr.catch(function(err){
      if (!wantPlay) return; /* pengguna menekan jeda di tengah jalan */
      if (err && err.name === "NotAllowedError"){
        wantPlay = false;
        player.classList.remove("playing");
        clearLoader("plLoading"); stopElapsed(); renderStation();
        setStatus("Tekan tombol putar untuk menyalakan radio.");
        return;
      }
      if (radioRetry < 1){
        radioRetry++;
        setStatus("Siaran tersendat, mencoba lagi…");
        setTimeout(function(){
          if (!wantPlay) return;
          audio.src = station().stream; audio.load(); audio.dataset.needReload = "";
          playRadio();
        }, 900);
        return;
      }
      radioRetry = 0;
      wantPlay = false;
      player.classList.remove("playing");
      clearLoader("plLoading"); stopElapsed(); renderStation();
      setStatusFail();
    });
  }
  function pauseRadio(){
    wantPlay = false;
    audio.pause();
    /* Cabut src + load(): pause saja masih menyisakan unduhan
       buffer stream berjalan di latar. */
    audio.removeAttribute("src");
    try { audio.load(); } catch (e) {}
    audio.dataset.needReload = "1"; /* mulai lagi = kembali ke siaran live terbaru */
    player.classList.remove("playing");
    clearLoader("plLoading"); stopElapsed(); renderStation();
    setStatus("Radio berhenti. Tekan tombol putar untuk mendengarkan lagi.");
  }
  function selectStation(i, autoplay){
    cur = (i + STATIONS.length) % STATIONS.length;
    elapsedSec = 0; $("plElapsed").textContent = "0:00";
    renderStation();
    if (wantPlay || autoplay){
      /* Ganti stream di tempat: cabut yang lama, sambung kota baru. */
      audio.pause();
      audio.src = station().stream; audio.load(); audio.dataset.needReload = "";
      playRadio();
    } else {
      audio.removeAttribute("src");
      try { audio.load(); } catch (e) {}
      audio.dataset.needReload = "1";
      setStatus("Tekan tombol putar untuk mendengarkan " + station().name + ".");
    }
  }
  $("plPlay").addEventListener("click", function(){
    if (audio.paused) playRadio(); else pauseRadio();
  });
  $("plExpand").addEventListener("click", function(){
    setOpen(!player.classList.contains("open"));
  });
  $("plPrev").addEventListener("click", function(){ selectStation(cur - 1); });
  $("plNext").addEventListener("click", function(){ selectStation(cur + 1); });
  $("plStations").addEventListener("click", function(e){
    var btn = e.target.closest("button[data-station]");
    if (btn) selectStation(parseInt(btn.getAttribute("data-station"), 10));
  });
  $("plFav").addEventListener("click", function(){
    favId = station().id;
    store("sinkron-radio-favorit-v2", favId);
    renderStation();
    setStatus(station().name + " jadi stasiun favoritmu.");
  });
  audio.addEventListener("playing", function(){
    radioRetry = 0;
    player.classList.add("playing");
    clearLoader("plLoading"); startElapsed(); renderStation();
    setStatus("Sedang siaran langsung dari " + station().city + " · " + station().freq + " FM.");
  });
  audio.addEventListener("waiting", function(){
    if (wantPlay) showLoader("plLoading", "Menghubungkan ke siaran " + station().name);
  });
  audio.addEventListener("error", function(){
    if (!wantPlay) return;
    if (radioRetry < 1){
      radioRetry++;
      setStatus("Siaran tersendat, mencoba lagi…");
      setTimeout(function(){
        if (!wantPlay) return;
        audio.src = station().stream; audio.load(); audio.dataset.needReload = "";
        playRadio();
      }, 900);
      return;
    }
    radioRetry = 0;
    wantPlay = false;
    player.classList.remove("playing");
    clearLoader("plLoading"); stopElapsed(); renderStation();
    setStatusFail();
  });
  $("plVol").addEventListener("input", function(){
    audio.volume = this.value / 100;
    $("plVolVal").textContent = this.value + "%";
    store("sinkron-radio-volume", this.value);
  });
  $("plHide").addEventListener("click", function(){
    player.classList.add("auto-hidden");
    $("plRestore").classList.remove("hidden");
  });
  $("plRestore").addEventListener("click", function(){
    player.classList.remove("auto-hidden");
    $("plRestore").classList.add("hidden");
  });
  /* Sembunyi otomatis: kursor menjauh dari player lebih dari
     180px selama 2,5 detik -> player menyusut jadi chip kecil
     supaya tidak mengganggu UI lain. Dekatkan kursor ke chip /
     area atas tengah untuk memunculkannya lagi. */
  var hideTimer = null;
  function scheduleHide(){
    if (hideTimer || player.classList.contains("auto-hidden")) return;
    hideTimer = setTimeout(function(){
      hideTimer = null;
      setOpen(false);
      player.classList.add("auto-hidden");
      $("plRestore").classList.remove("hidden");
    }, 2500);
  }
  function cancelHide(){
    if (hideTimer){ clearTimeout(hideTimer); hideTimer = null; }
  }
  document.addEventListener("pointermove", function(e){
    if (e.pointerType && e.pointerType !== "mouse") return;
    var r = player.getBoundingClientRect();
    var dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
    var dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
    if (Math.hypot(dx, dy) > 180) scheduleHide(); else cancelHide();
    /* Muncul lagi bila kursor mendekati chip / atas tengah */
    if (player.classList.contains("auto-hidden")){
      var c = $("plRestore").getBoundingClientRect();
      var nearChip = e.clientX > c.left - 60 && e.clientX < c.right + 60 &&
                     e.clientY > c.top - 40 && e.clientY < c.bottom + 60;
      if (nearChip){
        player.classList.remove("auto-hidden");
        $("plRestore").classList.add("hidden");
        cancelHide();
      }
    }
  }, { passive: true });
  player.addEventListener("pointerenter", cancelHide);
  /* Animasi berhenti saat tab tidak terlihat. */
  document.addEventListener("visibilitychange", function(){
    player.classList.toggle("paused-anim", document.hidden);
  });
  /* ---------- Autoplay saat halaman dibuka ---------- */
  var autoplayArmed = false;
  function armAutoplayOnInteract(){
    if (autoplayArmed) return;
    autoplayArmed = true;
    function go(e){
      document.removeEventListener("pointerdown", go, true);
      document.removeEventListener("keydown", go, true);
      autoplayArmed = false;
      /* Ketukan di dalam player ditangani tombolnya sendiri —
         jangan mulai dua kali. */
      if (e && e.target && e.target.closest && e.target.closest("#player")) return;
      if (audio.paused) playRadio();
    }
    document.addEventListener("pointerdown", go, true);
    document.addEventListener("keydown", go, true);
  }
  function tryAutoplay(){
    wantPlay = true;
    if (!audio.getAttribute("src")) audio.src = station().stream;
    var pr = audio.play();
    if (!pr || !pr.catch) return;
    pr.catch(function(){
      /* Autoplay bersuara diblokir: matikan stream sepenuhnya
         (tidak ada unduhan/decode yang berjalan diam-diam) dan
         mulai pada interaksi pertama pengguna di halaman. */
      wantPlay = false;
      audio.pause();
      audio.removeAttribute("src");
      try { audio.load(); } catch (e) {}
      audio.dataset.needReload = "1";
      player.classList.remove("playing");
      clearLoader("plLoading");
      setStatus("Tekan di mana saja untuk menyalakan radio. Volume awal " +
        Math.round(audio.volume * 100) + "%.");
      armAutoplayOnInteract();
    });
  }
  renderStation();
  setStatus("Tekan tombol putar untuk mendengarkan " + station().name + ".");
})();

/* ---------- Eye tracker di masthead ----------
   Komponen Bencho di js/eye-tracker.js (EyeTracker.mount).
   within "body": mata mengikuti kursor di mana pun di web ini. */
if (window.EyeTracker && $("eyeTracker")) {
  EyeTracker.mount($("eyeTracker"), {
    size: 72, shape: "Cube", eyes: "Slant",
    follow: 60, bounce: 30, within: "body"
  });
}

/* ---------- Data contoh untuk tutorial ----------
   10 guru + 8 foto dummy, dimuat lewat jalur yang sama dengan
   import asli (applyAoa + addPhotos) supaya hasil pencocokan,
   thumbnail, dan export-nya nyata: 7 nama cocok persis, 1 mirip
   ("Dewi Lestarii.jpg" untuk Dewi Lestari), 2 belum cocok
   (Rizky Ramadhan, Fitri Handayani). Foto dummy digambar di
   canvas: potret inisial berwarna. */
function dummyPhotoFile(name, hue){
  var fileName = name + ".jpg";
  function fallback(){
    return new File([], fileName, { type: "image/jpeg" });
  }
  try {
    var cv = document.createElement("canvas");
    cv.width = 400; cv.height = 600;
    var ctx = cv.getContext("2d");
    if (!ctx || !cv.toBlob) return Promise.resolve(fallback());
    var grad = ctx.createLinearGradient(0, 0, 0, 600);
    grad.addColorStop(0, "hsl(" + hue + ",45%,72%)");
    grad.addColorStop(1, "hsl(" + hue + ",45%,52%)");
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 400, 600);
    ctx.fillStyle = "hsla(" + hue + ",40%,30%,.55)";
    ctx.beginPath(); ctx.arc(200, 240, 95, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(200, 560, 150, 130, 0, Math.PI, 0); ctx.fill();
    var initials = name.split(" ").map(function(w){ return w[0]; }).slice(0, 2).join("");
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 84px sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(initials, 200, 248);
    ctx.font = "600 30px sans-serif";
    ctx.fillText(name, 200, 540);
    return new Promise(function(res){
      cv.toBlob(function(blob){
        res(blob ? new File([blob], fileName, { type: "image/jpeg" }) : fallback());
      }, "image/jpeg", 0.85);
    });
  } catch (e) { return Promise.resolve(fallback()); }
}
function loadDummyExcel(){
  var teachers = [
    ["Ahmad Fauzi", "Matematika"], ["Siti Rahmawati", "Bahasa Indonesia"],
    ["Budi Santoso", "IPA"], ["Dewi Lestari", "Bahasa Inggris"],
    ["Andi Pratama", "IPS"], ["Rina Amelia", "Seni Budaya"],
    ["Joko Prasetyo", "PJOK"], ["Maya Kusuma", "Informatika"],
["Rizky Ramadhan", "Agama"], ["Fitri Handayani", "PKn"],
    ["Dr. Bambang Sutrisno, S.Pd", "Sejarah"], ["Citra Lestari", "Sosiologi"],
    ["Ahmad Fauzi", "Matematika (kelas lain)"]
  ];
  state.workbook = null;
  $("sheetField").classList.add("hidden");
  $("excelName").textContent = "contoh-10-guru.xlsx · data contoh";
  $("excelName").classList.remove("hidden");
  $("dropExcel").classList.add("has");
  applyAoa([["Nama Guru", "Mata Pelajaran"]].concat(teachers));
}
function loadDummyPhotos(){
  var photoNames = ["Ahmad Fauzi", "Siti Rahmawati", "Budi Santoso", "Dewi Lestarii",
    "Andi Pratama", "Rina Amelia", "Joko Prasetyo", "Maya Kusuma",
    "Bambang Sutrisno", "02 Citra Lestari", "Dedi Kurniawan"];
  return Promise.all(photoNames.map(function(n, i){
    return dummyPhotoFile(n, (i * 45) % 360);
  })).then(function(files){
    addPhotos(files.map(function(f){
      return { file: f, rel: "Foto Guru Contoh/" + f.name };
    }));
  });
}

/* ---------- Tutorial kunjungan pertama ----------
   Kartu tooltip per langkah (judul, deskripsi, titik langkah,
   tombol panah) menunjuk elemen aslinya dengan ring sorot —
   termasuk baris tabel contoh per status dan tiap pengaturan
   Data Merge dari atas ke bawah. Eye tracker Bencho duduk di
   kepala kartu seolah dia yang menjelaskan, teksnya diketik
   huruf demi huruf. Dummy dimasukkan berurutan setelah teks
   langkahnya selesai diketik: Excel di langkah Excel, foto
   menunggu langkah folder foto. Di langkah export file contoh
   diunduh otomatis; menekan centang selesai membersihkan
   seluruh data dummy. Klik di luar kartu / tombol tutup /
   Escape tidak langsung keluar: ditanya dulu mau lewati atau
   lanjut, dan kalau lewati data dummy ikut dihapus supaya
   tidak tercampur data asli pengguna. Muncul sekali per
   perangkat (localStorage), bisa diulang lewat tombol
   "Lihat tutorial". */
(function(){
  var KEY = "sinkron-tutorial-selesai-v15";
  var STEPS = [
    { target: "dropExcel", title: "Mulai dari file Excel", load: "excel",
      text: "Halo! Di sini pilih file Excel. Contoh 13 baris kumasukkan, ada kasus bermasalahnya." },
    { target: "dropFoto", title: "Tambahkan folder foto", load: "photos",
      text: "Di sini pilih folder foto. Contoh 11 foto kumasukkan sekarang." },
    { target: "stats", title: "Hasil pencocokan",
      text: "Hasilnya: 10 cocok, 3 belum cocok, 1 foto tidak terpakai." },
    { row: 0, title: "Cocok persis · 100%",
      text: "Nama dan file foto sama persis. Aman." },
    { row: 3, title: "Mirip karena typo · 92%",
      text: "File foto typo: “Dewi Lestarii”. Mirip 92%, wajib dicek. Seperti “Jokowi Dodo” jadi “Jokowi Dod”." },
    { row: 8, title: "Belum cocok",
      text: "Tidak ada fotonya. Bisa pilih manual atau pakai foto pengganti." },
    { row: 10, title: "Kasus: ada gelar",
      text: "Excel menulis “Dr. Bambang Sutrisno, S.Pd”, fotonya cuma “Bambang Sutrisno”. Ditandai mirip: cek fotonya, kalau benar biarkan. Solusi: samakan penulisan nama." },
    { row: 11, title: "Kasus: foto bernomor",
      text: "File fotonya “02 Citra Lestari”, ada nomor urutnya. Tetap ketemu, ditandai mirip. Solusi: hapus nomor dari nama file biar cocok persis." },
    { row: 12, title: "Kasus: nama dobel",
      text: "Ahmad Fauzi muncul dua kali di Excel, fotonya cuma satu. Baris dobel ini belum cocok. Solusi: hapus baris dobelnya, atau pilih foto manual." },
    { target: "extraSection", title: "Kasus: foto tidak terpakai", openExtra: true,
      text: "Foto Dedi Kurniawan tidak ada namanya di Excel, jadi tidak masuk file hasil. Solusi: tambahkan namanya ke Excel, atau abaikan." },
    { target: "outRowPath", title: "Atur Data Merge · isi kolom foto",
      text: "Pilih isi kolom foto: relatif, nama file, atau path lengkap." },
    { target: "outGroupSep", title: "Pemisah, format, nama kolom",
      text: "Atur pemisah, format file, dan nama kolom @Foto." },
    { target: "outRowPh", title: "Foto pengganti", enablePh: true,
      text: "Kunyala-kan: baris tanpa foto diisi foto-kosong.jpg." },
    { target: "btnDownload", title: "Export hasilnya", load: "download",
      text: "File contoh sudah terunduh. Tekan centang, dummy kubersihkan." }
  ];
  var card = $("tutCard"), bk = $("tutBk"), idx = -1;
  var highlighted = [];
  var loaded = { excel: false, photos: false };
  var typeTimer = 0, typing = false, fullText = "", pendingLoad = null;
  var photosLoading = false;
  var reduceMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  function seen(){
    try { return localStorage.getItem(KEY) === "1"; } catch (e) { return false; }
  }
  function markSeen(){
    try { localStorage.setItem(KEY, "1"); } catch (e) {}
  }
  /* Eye tracker kecil di kartu: dia yang "menjelaskan", matanya
     mengikuti kursor ke mana pun di halaman. */
  var eyeMounted = false;
  function mountEye(){
    if (eyeMounted || !window.EyeTracker || !$("tutEye")) return;
    eyeMounted = true;
    EyeTracker.mount($("tutEye"), {
      size: 46, shape: "Cube", eyes: "Slant",
      follow: 60, bounce: 30, idle: true
    });
  }
  /* Teks diketik huruf demi huruf seperti bubble poke eye
     tracker; klik panah saat mengetik = tampilkan penuh dulu. */
  function typeText(text){
    var el = $("tutText");
    fullText = text;
    clearInterval(typeTimer);
    if (reduceMotion){ el.textContent = text; el.classList.remove("typing"); typing = false; return; }
    typing = true;
    el.classList.add("typing");
    el.textContent = "";
    var k = 0;
    typeTimer = setInterval(function(){
      k += 2;
      el.textContent = text.slice(0, k);
      if (k >= text.length) finishTyping();
    }, 24);
  }
  function finishTyping(){
    clearInterval(typeTimer);
    typing = false;
    var el = $("tutText");
    el.textContent = fullText;
    el.classList.remove("typing");
    doPendingLoad();
  }
  /* Aksi langkah tidak jalan bersamaan dengan tooltip muncul:
     penjelasan diketik dulu sampai selesai, baru datanya masuk
     (atau file diunduh, di langkah export). */
  function doPendingLoad(){
    if (!pendingLoad) return;
    var what = pendingLoad;
    pendingLoad = null;
    if (what === "excel" && !loaded.excel){
      loaded.excel = true;
      loadDummyExcel();
    } else if (what === "photos" && !loaded.photos){
      loaded.photos = true;
      photosLoading = true;
      loadDummyPhotos().then(function(){ photosLoading = false; },
        function(){ photosLoading = false; });
    } else if (what === "download"){
      $("btnDownload").click();
    }
  }
  function stepEls(step){
    if (step.row != null){
      var tr = document.querySelector('#tbody tr[data-row="' + step.row + '"]');
      return tr ? [tr] : [];
    }
    var ids = step.targets || [step.target];
    return ids.map(function(id){ return $(id); }).filter(Boolean);
  }
  function clearHighlight(){
    highlighted.forEach(function(el){ el.classList.remove("tut-target"); });
    highlighted = [];
  }
  /* Kartu diam di bawah tengah layar (CSS) — tidak pindah-pindah
     mengikuti target, jadi tombol Lewati/lanjut selalu di tempat
     yang sama. Yang bergerak hanya halaman: target digeser ke
     area atas, di atas kartu. */
  function place(){}
  function show(i){
    idx = i;
    clearHighlight();
    var step = STEPS[idx];
    highlighted = stepEls(step);
    $("tutTitle").textContent = step.title;
    $("tutDots").innerHTML = STEPS.map(function(_, k){
      return '<i class="' + (k === idx ? "on" : "") + '"></i>';
    }).join("");
    var last = idx === STEPS.length - 1;
    $("tutNext").classList.toggle("last", last);
    $("tutNext").setAttribute("aria-label", last ? "Selesai" : "Langkah berikutnya");
    bk.classList.remove("hidden");
    card.classList.remove("hidden");
    document.body.classList.add("tut-open");
    mountEye();
    highlighted.forEach(function(el){ el.classList.add("tut-target"); });
    if (highlighted.length){
      var el0 = highlighted[0];
      requestAnimationFrame(function(){
        /* Target berhenti dekat di atas kartu (jarak ±76px),
           bukan jauh di atas layar. Kalau target lebih tinggi
           dari ruang yang tersedia, sejajarkan atasnya. */
        var r = el0.getBoundingClientRect();
        var cardTop = window.innerHeight - card.offsetHeight - 16;
        var delta = (r.height <= cardTop - 76 - 104)
          ? r.bottom - (cardTop - 76)
          : r.top - 104;
        window.scrollBy({ top: delta, behavior: "smooth" });
      });
    }
    if (step.openExtra && $("extraSection")) $("extraSection").open = true;
    if (step.enablePh && !$("phEnable").checked){
      $("phEnable").checked = true;
      $("phEnable").dispatchEvent(new Event("change"));
      /* render ulang bisa mengganti baris tabel: sorot ulang */
      clearHighlight();
      highlighted = stepEls(step);
      highlighted.forEach(function(el){ el.classList.add("tut-target"); });
    }
    pendingLoad = step.load || null;
    typeText(step.text);
    if (!typing) doPendingLoad();
    setTimeout(place, 380);
    place();
  }
  function close(cleanDummy){
    clearInterval(typeTimer);
    typing = false;
    pendingLoad = null;
    clearHighlight();
    idx = -1;
    bk.classList.add("hidden");
    card.classList.add("hidden");
    document.body.classList.remove("tut-open");
    markSeen();
    if (cleanDummy){
      resetAll();
      toast("Tutorial selesai. Data dummy sudah dibersihkan.");
    }
  }
  /* Lewati itu sederhana: satu tombol Lewati (atau X / Escape)
     langsung menutup tutorial dan menghapus seluruh dummy.
     Klik di luar kartu tidak melakukan apa-apa — backdrop
     menghalangi klik ke halaman selama tutorial berjalan. */
  function skip(){ close(true); }
  function start(){
    /* Catat perangkat ini sudah diberi tutorial sejak pertama
       tampil — reload di tengah jalan tidak memunculkannya lagi.
       Catatannya di localStorage browser perangkat ini; tombol
       Lihat tutorial tetap bisa mengulang kapan pun. */
    markSeen();
    loaded = { excel: false, photos: false };
    resetAll();
    show(0);
    $("tutNext").focus({ preventScroll: true });
  }
  $("tutNext").addEventListener("click", function(){
    if (typing){ finishTyping(); return; }
    if (photosLoading) return; /* tunggu foto dummy selesai dimuat */
    if (idx >= STEPS.length - 1) close(true); else show(idx + 1);
  });
  $("tutSkip").addEventListener("click", skip);
  $("tutClose").addEventListener("click", skip);
  document.addEventListener("keydown", function(e){
    if (e.key === "Escape" && idx >= 0) skip();
  });
  window.addEventListener("resize", place);
  window.addEventListener("scroll", place, { passive: true });
  $("btnTutorial").addEventListener("click", start);
  if (!seen()) setTimeout(start, 700);
})();

/* Scribble muncul sebentar setelah unduh, menunjuk pojok
   kanan atas tempat hasil unduhan browser berada. */
(function(){
  var btn = $("btnDownload"), sc = $("scribble"), t = null;
  if (!btn || !sc) return;
  btn.addEventListener("click", function(){
    sc.classList.remove("hidden");
    clearTimeout(t);
    t = setTimeout(function(){ sc.classList.add("hidden"); }, 6000);
  });
  /* Jumlah keseluruhan pemakaian, teks biasa di footer.
     Abacus: counter gratis tanpa daftar/akun. */
  var vc = $("visitorCount");
  if (vc) {
    /* JSONP: Abacus tidak mengirim header CORS untuk fetch. */
    window.__datdetdotCount = function(d){
      if (d && d.value) vc.textContent = d.value + " kali dipakai";
    };
    var sc2 = document.createElement("script");
    sc2.src = "https://abacus.jasoncameron.dev/hit/datdetdot/visits?callback=__datdetdotCount";
    sc2.async = true;
    document.head.appendChild(sc2);
  }
})();
