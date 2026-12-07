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
function baseName(fn){ var i = fn.lastIndexOf("."); return i > 0 ? fn.slice(0, i) : fn; }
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
  if (!a || !b) return 0;
  if (a === b) return 1;
  var mx = Math.max(a.length, b.length);
  if (Math.abs(a.length - b.length) > mx * 0.45) return 0;
  return 1 - lev(a, b) / mx;
}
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
        usedBy[cands[i].id] = ri; break;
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
    render();
    if (ms != null) toast("Pencocokan selesai dalam " + ms + " — " + state.rows.length + " nama × " + state.photos.length + " foto.");
  }
  if (!pending.length || !state.photos.length){ finish(null); return; }
  if (pending.length <= CHUNK){
    pending.forEach(function(ri){
      var r = bestFuzzy(state.rowNorm[ri], idx, usedBy);
      if (r && r.s >= 0.8){ state.matches[ri] = { photoId: r.p.id, kind: "similar", score: r.s }; usedBy[r.p.id] = ri; }
    });
    finish(null); return;
  }
  /* Data besar: proses per potongan 250 baris, UI tetap hidup. */
  state.processing = true;
  $("procBar").classList.remove("hidden");
  $("procNote").classList.remove("hidden");
  render();
  var i = 0;
  (function step(){
    if (runId !== state.runId) return; /* dibatalkan oleh input baru */
    var end = Math.min(i + CHUNK, pending.length);
    for (; i < end; i++){
      var ri = pending[i];
      var r = bestFuzzy(state.rowNorm[ri], idx, usedBy);
      if (r && r.s >= 0.8){ state.matches[ri] = { photoId: r.p.id, kind: "similar", score: r.s }; usedBy[r.p.id] = ri; }
    }
    var pct = Math.round(i / pending.length * 100);
    $("procBar").firstElementChild.style.width = pct + "%";
    $("procNote").textContent = "Memproses pencocokan nama mirip… " + i + " dari " + pending.length + " nama (" + pct + "%). Halaman tetap bisa dipakai.";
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
    xlsxPromise = new Promise(function(res, rej){
      var sc = document.createElement("script");
      sc.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
      sc.onload = res; sc.onerror = rej;
      document.head.appendChild(sc);
    });
  }
  return xlsxPromise;
}
function loadSheet(name){
  var ws = state.workbook && state.workbook.Sheets ? state.workbook.Sheets[name] : null;
  if (!ws){ toast("Sheet tidak ditemukan di file ini."); return; }
  var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
  aoa = aoa.filter(function(r){ return r.some(function(c){ return String(c).trim() !== ""; }); });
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
  var guess = state.headers.findIndex(function(h){ return /nama|name|siswa|murid/i.test(h); });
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
  toast("Memuat file Excel…");
  loadXLSX().then(function(){
    var reader = new FileReader();
    reader.onerror = function(){ toast("File gagal dibaca dari perangkat — coba pilih ulang filenya."); };
    reader.onload = function(e){
      try { state.workbook = XLSX.read(new Uint8Array(e.target.result), { type: "array" }); }
      catch (err){ toast("File Excel tidak bisa dibaca. Pastikan formatnya .xlsx, .xls, atau .csv."); return; }
      var names = state.workbook.SheetNames || [];
      if (!names.length){ state.workbook = null; toast("File ini tidak berisi sheet apa pun."); return; }
      $("sheetSel").innerHTML = names.map(function(n){ return "<option>" + esc(n) + "</option>"; }).join("");
      $("sheetField").classList.toggle("hidden", names.length <= 1);
      $("excelName").textContent = file.name + " · " + names.length + " sheet";
      $("excelName").classList.remove("hidden");
      $("dropExcel").classList.add("has");
      loadSheet(names[0]);
      toast("Excel terbaca: " + state.rows.length + " baris nama.");
    };
    reader.readAsArrayBuffer(file);
  }, function(){ toast("Library Excel gagal dimuat — cek koneksi internet lalu coba lagi."); });
}

/* ---------- Foto ---------- */
function filesToEntries(fileList){
  return Array.prototype.map.call(fileList || [], function(f){ return { file: f, rel: "" }; });
}
function addPhotos(entries){
  revokePhotoURLs();
  state.photos = [];
  var added = 0, seenRel = {};
  for (var i = 0; i < entries.length; i++){
    var f = entries[i].file;
    if (!f || IMG_EXT.indexOf(extOf(f.name)) < 0) continue;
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
  if (!added){ toast("Tidak ada file gambar yang ditemukan di pilihan itu."); render(); return; }
  state.photos.sort(function(a, b){ return a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0; });
  var root = state.photos[0].rel.indexOf("/") >= 0 ? state.photos[0].rel.split("/")[0] : "file pilihan";
  $("fotoName").textContent = state.photos.length + " foto terbaca · folder: " + root;
  $("fotoName").classList.remove("hidden");
  $("dropFoto").classList.add("has");
  view.page = 1;
  runMatch();
  toast(state.photos.length + " foto terbaca dari folder.");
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
        slot.innerHTML = "Mungkin: " + sugs.map(function(x){
          return '<button type="button" data-sug="' + ri + ':' + x.p.id + '">' + esc(x.p.fileName) + " (" + Math.round(x.s * 100) + "%)</button>";
        }).join(" · ");
      }
    }
    if (i < todo.length) setTimeout(step, 30);
  }
  if (window.requestIdleCallback) requestIdleCallback(function(){ setTimeout(step, 0); }, { timeout: 600 });
  else setTimeout(step, 60);
}
function render(){
  renderSeq++;
  var has = state.rows.length > 0 || state.photos.length > 0;
  $("hasilSection").classList.toggle("hidden", !has);
  $("outputSection").classList.toggle("hidden", state.rows.length === 0);
  $("btnReset").classList.toggle("hidden", !has);
  $("minorBar").classList.toggle("hidden", !has);
  $("st1").classList.toggle("done", state.rows.length > 0);
  $("st2").classList.toggle("done", state.photos.length > 0);
  $("st3").classList.toggle("done", state.rows.length > 0 && state.photos.length > 0);
  $("st4").classList.toggle("done", state.downloaded);
  $("stExcel").textContent = state.rows.length ? state.rows.length + " baris terbaca" : "belum dipilih";
  $("stFoto").textContent = state.photos.length ? state.photos.length + " foto terbaca" : "belum dipilih";
  if (!has) return;
  var c = counts();
  $("stats").innerHTML =
    '<div class="stat"><div class="n">' + c.total + '</div><div class="l">Nama di Excel</div></div>' +
    '<div class="stat"><div class="n">' + c.photos + '</div><div class="l">Foto di folder</div></div>' +
    '<div class="stat ok"><div class="n">' + c.matched + '</div><div class="l">Sudah cocok</div></div>' +
    '<div class="stat bad"><div class="n">' + c.miss + '</div><div class="l">Belum ada foto</div></div>' +
    '<div class="stat warn"><div class="n">' + c.extra + '</div><div class="l">Foto tak terpakai</div></div>';
  $("matchSummary").textContent = c.total ? (c.matched + " dari " + c.total + " nama ketemu fotonya") : "";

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
    else if (p && m.kind === "similar") badge = '<span class="badge sim">Mirip ' + Math.round(m.score * 100) + '% — cek dulu</span>';
    else if (p) badge = '<span class="badge man">Dipilih manual</span>';
    else if (vph) badge = '<span class="badge ph">Foto pengganti</span>';
    else badge = '<span class="badge none">Belum ada foto</span>';
    if (p){
      photoCell = '<div class="photocell"><img class="thumb" data-tid="' + p.id + '" data-view="' + ri + '" loading="lazy" decoding="async" title="Klik untuk memperbesar" src="' + thumbURL(p) + '" alt="Foto ' + esc(name) + '" /><div><div class="pf">' + esc(p.fileName) + '</div><div class="pp">' + esc(p.rel) + "</div></div></div>";
    } else if (vph){
      photoCell = '<div class="photocell"><img class="thumb" loading="lazy" decoding="async" src="' + phThumbSrc() + '" alt="Foto pengganti untuk ' + esc(name) + '" /><div><div class="pf">' + esc(vph.fileName) + '</div><div class="pp">' + esc(photoPath(vph)) + "</div></div></div>";
    } else {
      photoCell = '<div class="photocell"><div class="thumb-ph">—</div><div class="pp">belum ada</div></div>';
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
  $("pageInfo").textContent = list.length ? ("Menampilkan " + (start + 1) + "–" + (start + slice.length) + " dari " + list.length + " · Halaman " + view.page + "/" + pages) : "";
  $("pagePrev").disabled = view.page <= 1;
  $("pageNext").disabled = view.page >= pages;

  var usedIds = {};
  state.matches.forEach(function(m){ if (m.photoId) usedIds[m.photoId] = true; });
  var extras = state.photos.filter(function(p){ return !usedIds[p.id]; });
  $("extraSection").classList.toggle("hidden", extras.length === 0);
  $("extraCount").textContent = extras.length ? "(" + extras.length + " foto)" : "";
  $("extraChips").innerHTML = extras.slice(0, EXTRA_MAX).map(function(p){
    return '<span class="chip">' + esc(p.rel) + "</span>";
  }).join("") + (extras.length > EXTRA_MAX ? '<span class="chip">+ ' + (extras.length - EXTRA_MAX) + " lainnya</span>" : "");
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
  $("pickerWho").textContent = "Untuk: " + (state.rows[ri][state.nameCol] || "(nama kosong)") + " — " + state.photos.length + " foto tersedia.";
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
      (usedOther ? '<span class="used">dipakai baris ' + (usedBy[p.id] + 1) + "</span>" : "") +
      (cur ? '<span class="used" style="color:var(--accent)">terpilih</span>' : "") + "</button>";
    shown++;
  }
  $("pickerList").innerHTML = html || '<div class="empty">Tidak ada foto yang cocok dengan pencarian.</div>';
  watchThumbs($("pickerList"));
  $("pickerNote").textContent = total > PICKER_MAX
    ? "Menampilkan " + PICKER_MAX + " dari " + total + " foto — ketik nama untuk mempersempit."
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
  var kindTxt = m.kind === "exact" ? "Cocok persis" : m.kind === "similar" ? ("Mirip " + Math.round(m.score * 100) + "% — perlu dicek") : "Dipilih manual";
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
    $("phUploadDims").textContent = up.w ? (up.w + " × " + up.h + " px · " + Math.max(1, Math.round(up.file.size / 1024)) + " KB") : "Dimensi tidak terbaca di browser ini — file tetap dipakai apa adanya.";
  } else {
    $("phUploadPrev").removeAttribute("src");
    $("phUploadName").textContent = "Belum ada gambar dipilih";
    $("phUploadDims").textContent = "Pilih gambar hasil editanmu sendiri (JPG, PNG, WEBP, TIF…).";
  }
  $("phRemoveBtn").disabled = !up;
  $("phCopyBtn").disabled = !up;
  $("phPickBtn").textContent = up ? "Ganti gambar" : "Pilih gambar";
  var v = phVirtual();
  $("phPathVal").textContent = v ? photoPath(v) : "(pilih gambar dulu)";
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
  if (!isImg){ toast("File itu bukan gambar. Pilih file JPG, PNG, WEBP, atau TIF."); return; }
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
    toast("Foto pengganti memakai: " + file.name);
  };
  img.onerror = function(){
    if (ext === "tif" || ext === "tiff"){
      /* TIF sering tidak bisa didekode Chrome, tapi sah untuk
         InDesign — terima apa adanya tanpa dimensi/pratinjau. */
      clearPhUpload();
      state.ph.upload = { file: file, name: file.name, url: url, thumbUrl: null, w: 0, h: 0 };
      updatePhUI(); render();
      toast("Foto pengganti memakai: " + file.name + " (pratinjau TIF tidak tampil di browser ini).");
    } else {
      URL.revokeObjectURL(url);
      toast("Gambar tidak bisa dibaca — file mungkin rusak. Coba gambar lain.");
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
function renderOutput(){
  if (!state.rows.length) return;
  /* Pratinjau hanya membangun 21 baris pertama. Versi lama
     membangun SELURUH string output (ribuan baris) lalu membuang
     sisanya — pada setiap render dan setiap ketikan di panel
     output. String penuh hanya dibangun saat Unduh/Salin. */
  var fmt = currentFmt(), delim = fmt === "csv" ? "," : "\t";
  var imgCol = $("imgColInput").value.trim() || "@Foto";
  function cell(v){
    v = String(v == null ? "" : v);
    if (fmt === "csv" && /[",\n]/.test(v)) return '"' + v.replace(/"/g, '""') + '"';
    return v.replace(/[\t\r\n]+/g, " ");
  }
  var shownLines = [state.headers.map(cell).concat([cell(imgCol)]).join(delim)], total = 0;
  for (var ri = 0; ri < state.rows.length; ri++){
    var m = state.matches[ri];
    var rp = m.photoId ? photoById(m.photoId) : null;
    var p = rp || phVirtual();
    total++;
    if (shownLines.length <= 21) shownLines.push(state.rows[ri].map(cell).concat([cell(p ? photoPath(p) : "")]).join(delim));
  }
  var shown = shownLines.join("\n");
  if (total + 1 > 21) shown += "\n… (" + total + " baris data total)";
  $("outPreview").textContent = shown;
  var pf = $("previewFileName");
  if (pf) pf.textContent = safeFileName($("outName").value) + "." + currentFmt();
  var pc = $("previewCount");
  if (pc) pc.textContent = total + " baris";
  var pv = $("phPathVal");
  if (pv){ var v = phVirtual(); pv.textContent = v ? photoPath(v) : "(pilih gambar dulu)"; }
}
/* Nama file dari input pengguna: buang karakter yang dilarang
   sistem file ( / \ : * ? " < > | ) supaya unduhan tidak gagal. */
function safeFileName(s){
  return String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim() || "data-merge-indesign";
}
function download(name, text, mime){
  var blob = new Blob(["\ufeff" + text], { type: mime + ";charset=utf-8" });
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
  state.headers = []; state.rows = []; state.rowNorm = []; state.photos = []; state.matches = [];
  state.workbook = null; state.processing = false; state.downloaded = false;
  view.page = 1; view.q = ""; view.mode = "all";
  $("searchBox").value = "";
  $("filterAll").classList.add("on"); $("filterMiss").classList.remove("on");
  ["excelName", "fotoName"].forEach(function(id){ $(id).classList.add("hidden"); $(id).textContent = ""; });
  $("dropExcel").classList.remove("has"); $("dropFoto").classList.remove("has");
  $("sheetField").classList.add("hidden"); $("colField").classList.add("hidden");
  $("procBar").classList.add("hidden"); $("procNote").classList.add("hidden");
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
 ["dropFoto", function(dt){ dropToEntries(dt).then(function(list){ if (list.length) addPhotos(list); }); }]].forEach(function(pair){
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
    toast("Foto dipasangkan.");
    return;
  }
  var pick = e.target.closest("button[data-pick]");
  if (pick){
    if (!state.photos.length){ toast("Belum ada foto — pilih folder foto dulu."); return; }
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
  toast("Foto dipasangkan manual.");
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
  toast("Foto pengganti hasil upload dihapus.");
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
    toast("Template " + BUILTIN_PH_NAME + " terunduh (4000 × 6000 px). Letakkan sesuai path di kolom @Foto.");
  }
  function fallbackCanvas(){
    var cv = document.createElement("canvas");
    cv.width = 4000; cv.height = 6000;
    var ctx = cv.getContext("2d");
    if (!ctx || !cv.toBlob){ toast("Template gagal diunduh — coba lagi."); return; }
    drawPlaceholderArt(ctx, 4000, 6000);
    cv.toBlob(function(b){
      if (!b){ toast("Template gagal diunduh — coba lagi."); return; }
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

$("btnDownload").addEventListener("click", function(){
  var fmt = currentFmt();
  var base = safeFileName($("outName").value);
  download(base + "." + fmt, buildOutput(), "text/plain");
  state.downloaded = true;
  $("st4").classList.add("done");
  toast("File merge terunduh. Tinggal pilih file ini sebagai Data Source di InDesign.");
});
$("btnCopy").addEventListener("click", function(){
  var txt = buildOutput();
  function done(){ toast("Teks merge tersalin — tempel ke file .txt lalu pakai sebagai Data Source."); }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, function(){ fallbackCopy(txt); done(); });
  else { fallbackCopy(txt); done(); }
});
function fallbackCopy(txt){
  var ta = document.createElement("textarea");
  ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); } catch (e) {}
  ta.remove();
}
$("btnReport").addEventListener("click", function(){
  var c = counts();
  var lines = ["Daftar nama yang belum ketemu fotonya", "Total: " + c.miss + " dari " + c.total + " nama", ""];
  state.rows.forEach(function(row, ri){
    if (!state.matches[ri].photoId) lines.push((ri + 1) + ". " + (row[state.nameCol] || ""));
  });
  if (!c.miss) lines.push("(Semua nama sudah ketemu fotonya.)");
  download("belum-cocok.txt", lines.join("\r\n"), "text/plain");
  toast("Daftar belum cocok terunduh.");
});

$("btnReset").addEventListener("click", function(){ resetAll(); toast("Semua data dibersihkan."); });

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

/* ---------- Dynamic Island — iSWARA Jakarta ----------
   Stream MP3 publik dari situs resmi iSWARA (Radiojar),
   diputar langsung oleh browser — tanpa API key.
   Saat halaman dibuka radio mencoba memutar sendiri dengan
   volume awal 10% agar tidak mengagetkan. Kalau browser
   memblokir autoplay bersuara, stream DIMATIKAN TOTAL (src
   dicabut) sampai interaksi pertama — fallback lama yang
   memutar stream tanpa suara tetap mengunduh & mendekode
   audio terus-menerus dan membuat halaman terasa berat,
   padahal tidak ada yang terdengar. Berhenti juga mencabut
   src supaya unduhan/decode stream benar-benar berhenti. */
(function(){
  var island = $("island"), audio = $("radioAudio");
  var STREAM = "https://stream.radiojar.com/4ywdgup3bnzuv";
  var wantPlay = false;
  audio.volume = 0.1;
  function setStatus(t){ $("islStatus").textContent = t; }
  function setOpen(open){
    island.classList.toggle("open", open);
    $("islExpand").setAttribute("aria-expanded", open ? "true" : "false");
  }
  function playRadio(){
    wantPlay = true;
    setOpen(true);
    /* Putar ulang dari tepi live: muat ulang stream setiap mulai. */
    if ((audio.paused && audio.readyState === 0) || audio.ended || audio.dataset.needReload === "1"){
      audio.src = STREAM; audio.load(); audio.dataset.needReload = "";
    }
    setStatus("Menyambung ke stream…");
    var pr = audio.play();
    if (pr && pr.catch) pr.catch(function(){
      wantPlay = false;
      island.classList.remove("playing");
      $("islPlay").setAttribute("aria-label", "Putar iSWARA Jakarta");
      setStatus("Stream gagal dimuat — periksa koneksi lalu ketuk putar lagi.");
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
    island.classList.remove("playing");
    $("islPlay").setAttribute("aria-label", "Putar iSWARA Jakarta");
    setStatus("Berhenti. Ketuk putar untuk lanjut mendengarkan live.");
  }
  $("islPlay").addEventListener("click", function(){
    if (audio.paused) playRadio(); else pauseRadio();
  });
  $("islExpand").addEventListener("click", function(){
    setOpen(!island.classList.contains("open"));
  });
  audio.addEventListener("playing", function(){
    island.classList.add("playing");
    $("islPlay").setAttribute("aria-label", "Jeda iSWARA Jakarta");
    $("islLiveLabel").textContent = "Sedang live";
    setStatus("Live sekarang dari Jakarta — 101.4 FM.");
  });
  audio.addEventListener("waiting", function(){ if (wantPlay) setStatus("Menyambung ke stream…"); });
  audio.addEventListener("error", function(){
    if (!wantPlay) return;
    wantPlay = false;
    island.classList.remove("playing");
    $("islPlay").setAttribute("aria-label", "Putar iSWARA Jakarta");
    setStatus("Stream terputus — ketuk putar untuk coba lagi.");
  });
  $("islVol").addEventListener("input", function(){
    audio.volume = this.value / 100;
    $("islVolVal").textContent = this.value + "%";
  });
  $("islHide").addEventListener("click", function(){
    island.classList.add("hidden");
    $("islRestore").classList.remove("hidden");
  });
  $("islRestore").addEventListener("click", function(){
    island.classList.remove("hidden");
    $("islRestore").classList.add("hidden");
  });
  /* Animasi pulsa/EQ berhenti saat tab tidak terlihat. */
  document.addEventListener("visibilitychange", function(){
    island.classList.toggle("paused-anim", document.hidden);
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
      /* Ketukan di dalam island ditangani tombol putarnya
         sendiri — jangan mulai dua kali. */
      if (e && e.target && e.target.closest && e.target.closest("#island")) return;
      if (audio.paused) playRadio();
    }
    document.addEventListener("pointerdown", go, true);
    document.addEventListener("keydown", go, true);
  }
  function tryAutoplay(){
    wantPlay = true;
    setStatus("Menyambung ke stream…");
    if (!audio.getAttribute("src")) audio.src = STREAM;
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
      island.classList.remove("playing");
      setStatus("Ketuk di mana saja untuk menyalakan radio — volume mulai 10%.");
      armAutoplayOnInteract();
    });
  }
  tryAutoplay();
})();
