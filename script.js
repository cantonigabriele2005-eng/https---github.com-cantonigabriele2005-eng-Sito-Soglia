(() => {
  "use strict";

  // ---------- Elementi ----------
  const body        = document.body;
  const viewer      = document.getElementById("viewer");
  const canvas      = document.getElementById("preview");
  const ctx         = canvas.getContext("2d", { willReadFrequently: true });
  const overlay     = document.getElementById("overlay");
  const octx        = overlay.getContext("2d");
  const dropzone    = document.getElementById("dropzone");
  const fileInput   = document.getElementById("file-input");
  const closeBtn    = document.getElementById("close-button");
  const zoomInBtn   = document.getElementById("zoom-in");
  const zoomOutBtn  = document.getElementById("zoom-out");
  const undoBtn     = document.getElementById("undo");
  const redoBtn     = document.getElementById("redo");
  const downloadBtn = document.getElementById("download-button");
  const downloadMob = document.getElementById("download-mobile");

  const slider      = document.getElementById("threshold");
  const sliderOut   = document.getElementById("threshold-value");
  const brushSlider = document.getElementById("brush-size");
  const toolBtns    = [...document.querySelectorAll(".tool")];

  const sidebar     = document.getElementById("sidebar");
  const handle      = document.getElementById("sheet-handle");
  const mobileMQ    = window.matchMedia("(max-width: 700px)");

  // ---------- Colori (fissi) ----------
  const DARK   = [0x33, 0x33, 0x33]; // #333333
  const LIGHT  = [0xff, 0xff, 0xff]; // #FFFFFF
  const ORANGE = [0xff, 0x5b, 0x00]; // #FF5B00

  const MAX_SIDE = 2400;       // lato massimo dell'immagine di lavoro
  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 8;
  const ZOOM_STEP = 1.25;
  const SHEET_PEEK = 36;       // parte di pannello visibile quando è nascosto

  // ---------- Stato ----------
  let W = 0, H = 0;            // dimensioni dell'immagine di lavoro
  let luminance = null;        // luminanza di ogni pixel
  let output = null;           // ImageData mostrata
  let maskCanvas = null, maskCtx = null;
  let maskBits = null;         // 1 = pixel dentro un'area arancione
  let baseName = "immagine";
  let rafId = 0;

  let hasImage = false;
  let zoom = 1, panX = 0, panY = 0;
  let cssW = 0, cssH = 0;      // dimensione "adattata" della foto

  // strumenti e cronologia
  let activeTool = null;       // null | "pen" | "brush"
  let history = [];            // azioni: point | close | cancel | stroke
  let histIndex = 0;
  let openPath = [];           // punti del tracciato non ancora chiuso

  // puntatori
  const pointers = new Map();
  let gesture = null;          // pizzico / due dita
  let gestureUsed = false;     // finché non si alzano tutte le dita
  let panning = null;
  let stroke = null;           // pennellata in corso
  let penDown = null;          // clic con la penna
  let spaceDown = false;
  let cursor = null;           // posizione del mouse nell'area foto
  let sizePreviewUntil = 0;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isMobile = () => mobileMQ.matches;

  // ---------- Geometria della vista ----------
  // Spazio libero per la foto: su telefono è quello sopra il pannello
  function insetBottom() {
    if (!isMobile()) return 0;
    return sidebar.classList.contains("is-collapsed") ? SHEET_PEEK : sidebar.offsetHeight;
  }

  function metrics() {
    const vw = viewer.clientWidth;
    const vh = viewer.clientHeight - insetBottom();
    return { vw, vh, cx: vw / 2, cy: vh / 2 };
  }

  // pixel dello schermo per ogni pixel dell'immagine
  function scale() {
    if (hasImage) return (cssW / W) * zoom;
    const m = metrics();
    return Math.min(m.vw, m.vh) / 1000;
  }

  function toImage(clientX, clientY) {
    const r = viewer.getBoundingClientRect();
    const m = metrics();
    const s = scale();
    return {
      x: (clientX - r.left - (m.cx + panX)) / s + W / 2,
      y: (clientY - r.top - (m.cy + panY)) / s + H / 2,
    };
  }

  function toScreen(p) {
    const m = metrics();
    const s = scale();
    return { x: m.cx + panX + (p.x - W / 2) * s, y: m.cy + panY + (p.y - H / 2) * s };
  }

  // diametro del pennello in pixel dell'immagine
  function brushSize() {
    const side = hasImage ? Math.max(W, H) : 1000;
    return Math.max(2, (Number(brushSlider.value) / 100) * 0.25 * side);
  }

  // ---------- Caricamento immagine ----------
  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;

    baseName = file.name.replace(/\.[^.]+$/, "") || "immagine";
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      W = Math.max(1, Math.round(img.width * k));
      H = Math.max(1, Math.round(img.height * k));

      canvas.width = W;
      canvas.height = H;

      // sfondo bianco per i PNG con trasparenza
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(img, 0, 0, W, H);

      const data = ctx.getImageData(0, 0, W, H);
      const px = data.data;

      // Luminanza percettiva (Rec. 601, come Photoshop)
      luminance = new Uint8ClampedArray(W * H);
      for (let i = 0, p = 0; i < px.length; i += 4, p++) {
        luminance[p] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      }
      output = data;

      // maschera delle aree arancioni
      maskCanvas = document.createElement("canvas");
      maskCanvas.width = W;
      maskCanvas.height = H;
      maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
      maskBits = new Uint8Array(W * H);
      history = [];
      histIndex = 0;
      openPath = [];

      hasImage = true;
      viewer.classList.add("has-image");
      body.classList.add("has-image");

      zoom = 1; panX = 0; panY = 0;
      layout();
      render();
      updateHistoryButtons();
      URL.revokeObjectURL(url);
    };

    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  // ---------- Rimozione immagine ----------
  function clearImage() {
    hasImage = false;
    luminance = output = maskCanvas = maskCtx = maskBits = null;
    history = [];
    histIndex = 0;
    openPath = [];
    stroke = panning = gesture = penDown = null;
    pointers.clear();
    zoom = 1; panX = 0; panY = 0;

    canvas.width = 0;
    canvas.height = 0;
    canvas.style.cssText = "";
    viewer.classList.remove("has-image", "is-panning");
    body.classList.remove("has-image");
    updateHistoryButtons();
    drawOverlay();
  }

  // ---------- Effetto: soglia + mappa gradiente + area arancione ----------
  // Un pixel è arancione solo se è chiaro (sopra soglia) E dentro l'area.
  // I pixel scuri non vengono mai toccati.
  function render(x = 0, y = 0, w = W, h = H) {
    if (!luminance || !output) return;
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(W - x, Math.ceil(w));
    h = Math.min(H - y, Math.ceil(h));
    if (w <= 0 || h <= 0) return;

    const t = Number(slider.value);
    const px = output.data;

    for (let yy = y; yy < y + h; yy++) {
      let p = yy * W + x;
      let i = p * 4;
      for (let xx = 0; xx < w; xx++, p++, i += 4) {
        const c = luminance[p] >= t ? (maskBits[p] ? ORANGE : LIGHT) : DARK;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
      }
    }
    ctx.putImageData(output, 0, 0, x, y, w, h);
  }

  function scheduleRender() {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => render());
  }

  slider.addEventListener("input", () => {
    sliderOut.textContent = slider.value;
    scheduleRender();
  });

  // ---------- Maschera ----------
  function syncMask(x, y, w, h) {
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(W - x, Math.ceil(w));
    h = Math.min(H - y, Math.ceil(h));
    if (w <= 0 || h <= 0) return;
    const d = maskCtx.getImageData(x, y, w, h).data;
    for (let yy = 0; yy < h; yy++) {
      let p = (y + yy) * W + x;
      let i = yy * w * 4 + 3;
      for (let xx = 0; xx < w; xx++, p++, i += 4) {
        maskBits[p] = d[i] >= 128 ? 1 : 0; // bordo netto
      }
    }
  }

  function bounds(pts, pad) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
  }

  function fillPoly(pts) {
    maskCtx.fillStyle = "#fff";
    maskCtx.beginPath();
    pts.forEach((p, i) => (i ? maskCtx.lineTo(p.x, p.y) : maskCtx.moveTo(p.x, p.y)));
    maskCtx.closePath();
    maskCtx.fill();
  }

  function strokeSegment(a, b, size) {
    maskCtx.strokeStyle = "#fff";
    maskCtx.fillStyle = "#fff";
    maskCtx.lineWidth = size;
    maskCtx.lineCap = "round";
    maskCtx.lineJoin = "round";
    maskCtx.beginPath();
    if (!b) { // singolo punto
      maskCtx.arc(a.x, a.y, size / 2, 0, Math.PI * 2);
      maskCtx.fill();
    } else {
      maskCtx.moveTo(a.x, a.y);
      maskCtx.lineTo(b.x, b.y);
      maskCtx.stroke();
    }
  }

  function drawStroke(pts, size) {
    if (pts.length === 1) return strokeSegment(pts[0], null, size);
    for (let i = 1; i < pts.length; i++) strokeSegment(pts[i - 1], pts[i], size);
  }

  // Ricostruisce tutto a partire dalla cronologia (usato da indietro / avanti)
  function rebuildMask() {
    if (!maskCtx) return;
    maskCtx.clearRect(0, 0, W, H);
    let open = [];
    for (let i = 0; i < histIndex; i++) {
      const a = history[i];
      if (a.type === "point") open.push(a.p);
      else if (a.type === "close") { fillPoly(open); open = []; }
      else if (a.type === "cancel") open = [];
      else if (a.type === "stroke") drawStroke(a.pts, a.size);
    }
    openPath = open;
    syncMask(0, 0, W, H);
    render();
    drawOverlay();
    updateHistoryButtons();
  }

  // ---------- Cronologia ----------
  function pushAction(a) {
    history.length = histIndex;          // si perde il "futuro"
    history.push(a);
    histIndex++;

    if (a.type === "point") {
      openPath.push(a.p);
    } else if (a.type === "close") {
      const b = bounds(openPath, 2);
      fillPoly(openPath);
      openPath = [];
      syncMask(b.x, b.y, b.w, b.h);
      render(b.x, b.y, b.w, b.h);
    } else if (a.type === "cancel") {
      openPath = [];
    }
    drawOverlay();
    updateHistoryButtons();
  }

  function undo() {
    if (!hasImage || histIndex === 0) return;
    histIndex--;
    rebuildMask();
  }

  function redo() {
    if (!hasImage || histIndex >= history.length) return;
    histIndex++;
    rebuildMask();
  }

  function updateHistoryButtons() {
    undoBtn.disabled = !hasImage || histIndex === 0;
    redoBtn.disabled = !hasImage || histIndex >= history.length;
  }

  undoBtn.addEventListener("click", undo);
  redoBtn.addEventListener("click", redo);

  // ---------- Strumenti ----------
  function setTool(name) {
    activeTool = activeTool === name ? null : name; // si spegne ricliccando
    toolBtns.forEach((b) => {
      const on = b.dataset.tool === activeTool;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    body.classList.toggle("tool-brush", activeTool === "brush");
    viewer.dataset.tool = activeTool || "";
    drawOverlay();
  }

  toolBtns.forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool)));

  brushSlider.addEventListener("input", () => {
    sizePreviewUntil = performance.now() + 900;
    drawOverlay();
    setTimeout(drawOverlay, 950);
  });

  // ---------- Anteprima (tracciato, pennello) ----------
  function drawOverlay() {
    const vw = viewer.clientWidth;
    const vh = viewer.clientHeight;
    const dpr = window.devicePixelRatio || 1;

    if (overlay.width !== Math.round(vw * dpr) || overlay.height !== Math.round(vh * dpr)) {
      overlay.width = Math.round(vw * dpr);
      overlay.height = Math.round(vh * dpr);
    }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    octx.clearRect(0, 0, vw, vh);

    // tracciato vettoriale aperto
    if (hasImage && activeTool === "pen" && openPath.length) {
      const pts = openPath.map(toScreen);
      const trace = () => {
        octx.beginPath();
        pts.forEach((p, i) => (i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)));
        if (cursor && !panning && !gesture) octx.lineTo(cursor.x, cursor.y);
      };
      octx.lineJoin = "round";
      octx.lineCap = "round";
      trace();
      octx.lineWidth = 4; octx.strokeStyle = "rgba(0,0,0,.55)"; octx.stroke();
      trace();
      octx.lineWidth = 1.8; octx.strokeStyle = "#ff5b00"; octx.stroke();

      const closable = pts.length >= 3 && cursor && Math.hypot(cursor.x - pts[0].x, cursor.y - pts[0].y) < 12;
      pts.forEach((p, i) => {
        octx.beginPath();
        octx.arc(p.x, p.y, i === 0 && closable ? 7 : 4, 0, Math.PI * 2);
        octx.fillStyle = "#fff"; octx.fill();
        octx.lineWidth = 1.8; octx.strokeStyle = "#ff5b00"; octx.stroke();
      });
    }

    // dimensione del pennello: sul cursore e, mentre si muove lo slider, al centro
    if (activeTool === "brush") {
      const r = (brushSize() * scale()) / 2;
      const circle = (x, y) => {
        octx.beginPath();
        octx.arc(x, y, Math.max(r, 1), 0, Math.PI * 2);
        octx.fillStyle = "rgba(255,91,0,.28)"; octx.fill();
        octx.lineWidth = 3; octx.strokeStyle = "rgba(0,0,0,.55)"; octx.stroke();
        octx.lineWidth = 1.5; octx.strokeStyle = "#fff"; octx.stroke();
      };
      if (hasImage && cursor && !panning && !gesture && !spaceDown) circle(cursor.x, cursor.y);
      if (performance.now() < sizePreviewUntil) {
        const m = metrics();
        circle(m.cx, m.cy);
      }
    }
  }

  // ---------- Posizione e zoom della foto ----------
  function layout() {
    const m = metrics();
    if (hasImage) {
      const fit = Math.min(m.vw / W, m.vh / H);
      cssW = W * fit;
      cssH = H * fit;
      canvas.style.width = cssW + "px";
      canvas.style.height = cssH + "px";
      canvas.style.top = m.cy + "px";
    }
    applyTransform();
  }

  function applyTransform() {
    if (hasImage) {
      const m = metrics();
      // la foto non può uscire del tutto dall'area
      const maxX = (cssW * zoom) / 2 + m.vw / 2 - 80;
      const maxY = (cssH * zoom) / 2 + m.vh / 2 - 80;
      panX = clamp(panX, -maxX, maxX);
      panY = clamp(panY, -maxY, maxY);

      canvas.style.transform =
        `translate(-50%, -50%) translate(${panX}px, ${panY}px) scale(${zoom})`;
      canvas.classList.toggle("is-pixelated", (cssW / W) * zoom >= 2);
    }
    zoomInBtn.disabled  = zoom >= ZOOM_MAX - 1e-6;
    zoomOutBtn.disabled = zoom <= ZOOM_MIN + 1e-6;
    drawOverlay();
  }

  // Zoom tenendo fermo il punto (cx, cy), relativo al centro della vista
  function zoomAt(factor, cx = 0, cy = 0) {
    if (!hasImage) return;
    const next = clamp(zoom * factor, ZOOM_MIN, ZOOM_MAX);
    const r = next / zoom;
    panX = cx - (cx - panX) * r;
    panY = cy - (cy - panY) * r;
    zoom = next;
    applyTransform();
  }

  zoomInBtn.addEventListener("click",  () => zoomAt(ZOOM_STEP));
  zoomOutBtn.addEventListener("click", () => zoomAt(1 / ZOOM_STEP));

  // rotellina del mouse / pinch del trackpad
  viewer.addEventListener("wheel", (e) => {
    if (!hasImage) return;
    e.preventDefault();
    const r = viewer.getBoundingClientRect();
    const m = metrics();
    zoomAt(Math.exp(-e.deltaY * 0.0015),
           e.clientX - r.left - m.cx,
           e.clientY - r.top - m.cy);
  }, { passive: false });

  // ---------- Puntatori: disegno, spostamento, due dita ----------
  const onUI = (t) => t.closest(".close, .zoom, .history, .dl-mobile, .dropzone");

  viewer.addEventListener("pointerdown", (e) => {
    if (!hasImage || onUI(e.target)) return;
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;

    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    viewer.setPointerCapture(e.pointerId);

    // seconda dita: pizzico e spostamento, si annulla un'eventuale pennellata
    if (pointers.size === 2) {
      if (stroke) { stroke = null; rebuildMask(); }
      panning = null;
      penDown = null;
      gestureUsed = true;
      const [a, b] = [...pointers.values()];
      const r = viewer.getBoundingClientRect();
      const m = metrics();
      gesture = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        cx: (a.x + b.x) / 2 - r.left - m.cx,
        cy: (a.y + b.y) / 2 - r.top - m.cy,
        zoom, panX, panY,
      };
      return;
    }
    if (pointers.size > 2 || gestureUsed) return;

    const moveMode = !activeTool || spaceDown || e.button === 1;
    if (moveMode) {
      panning = { x: e.clientX, y: e.clientY, panX, panY };
      viewer.classList.add("is-panning");
    } else if (activeTool === "brush") {
      const p = toImage(e.clientX, e.clientY);
      const size = brushSize();
      stroke = { pts: [p], size };
      strokeSegment(p, null, size);
      const b = bounds([p], size / 2 + 2);
      syncMask(b.x, b.y, b.w, b.h);
      render(b.x, b.y, b.w, b.h);
    } else if (activeTool === "pen") {
      penDown = { x: e.clientX, y: e.clientY, moved: false };
    }
  });

  viewer.addEventListener("pointermove", (e) => {
    const r = viewer.getBoundingClientRect();
    if (e.pointerType === "mouse") {
      cursor = { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    if (!pointers.has(e.pointerId)) { drawOverlay(); return; }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (gesture && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const m = metrics();
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const cx = (a.x + b.x) / 2 - r.left - m.cx;
      const cy = (a.y + b.y) / 2 - r.top - m.cy;
      const next = clamp(gesture.zoom * (dist / gesture.dist), ZOOM_MIN, ZOOM_MAX);
      const k = next / gesture.zoom;
      panX = cx - (gesture.cx - gesture.panX) * k;
      panY = cy - (gesture.cy - gesture.panY) * k;
      zoom = next;
      applyTransform();
      return;
    }

    if (panning) {
      panX = panning.panX + (e.clientX - panning.x);
      panY = panning.panY + (e.clientY - panning.y);
      applyTransform();
    } else if (stroke) {
      const p = toImage(e.clientX, e.clientY);
      const last = stroke.pts[stroke.pts.length - 1];
      stroke.pts.push(p);
      strokeSegment(last, p, stroke.size);
      const b = bounds([last, p], stroke.size / 2 + 2);
      syncMask(b.x, b.y, b.w, b.h);
      render(b.x, b.y, b.w, b.h);
      drawOverlay();
    } else {
      if (penDown && Math.hypot(e.clientX - penDown.x, e.clientY - penDown.y) > 8) {
        penDown.moved = true;
      }
      drawOverlay();
    }
  });

  function endPointer(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);

    if (stroke && !cancelled) {
      pushAction({ type: "stroke", pts: stroke.pts, size: stroke.size });
    }
    stroke = null;

    if (penDown && !penDown.moved && !cancelled && !gestureUsed) {
      addPenPoint(toImage(penDown.x, penDown.y), { x: penDown.x, y: penDown.y });
    }
    penDown = null;

    panning = null;
    viewer.classList.remove("is-panning");
    if (pointers.size < 2) gesture = null;
    if (pointers.size === 0) gestureUsed = false;
    drawOverlay();
  }

  viewer.addEventListener("pointerup", (e) => endPointer(e, false));
  viewer.addEventListener("pointercancel", (e) => endPointer(e, true));
  viewer.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "mouse") { cursor = null; drawOverlay(); }
  });

  // doppio clic: torna alla vista iniziale (solo senza strumenti)
  viewer.addEventListener("dblclick", (e) => {
    if (!hasImage || activeTool || onUI(e.target)) return;
    zoom = 1; panX = 0; panY = 0;
    applyTransform();
  });

  // ---------- Vettori: punti a linee dritte ----------
  function addPenPoint(p, clientPos) {
    const r = viewer.getBoundingClientRect();
    const screen = { x: clientPos.x - r.left, y: clientPos.y - r.top };

    if (openPath.length) {
      const first = toScreen(openPath[0]);
      const last = toScreen(openPath[openPath.length - 1]);
      // clic sul primo punto (o di nuovo sull'ultimo) = chiude il tracciato
      if (openPath.length >= 3 &&
          (Math.hypot(screen.x - first.x, screen.y - first.y) < 12 ||
           Math.hypot(screen.x - last.x, screen.y - last.y) < 8)) {
        pushAction({ type: "close" });
        return;
      }
      if (Math.hypot(screen.x - last.x, screen.y - last.y) < 4) return;
    }
    pushAction({ type: "point", p });
  }

  function closePath() {
    if (openPath.length >= 3) pushAction({ type: "close" });
  }

  // ---------- Tastiera ----------
  window.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (mod && key === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (mod && key === "y") {
      e.preventDefault();
      redo();
    } else if (e.key === "Enter" && activeTool === "pen" && openPath.length >= 3) {
      e.preventDefault();
      closePath();
    } else if (e.key === "Escape") {
      if (openPath.length) pushAction({ type: "cancel" });
      else if (activeTool) setTool(activeTool);
    } else if (e.code === "Space" && hasImage) {
      e.preventDefault(); // niente scorrimento / clic sui pulsanti
      if (!spaceDown) {
        spaceDown = true;
        viewer.classList.add("is-space");
        drawOverlay();
      }
    }
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      if (hasImage) e.preventDefault();
      spaceDown = false;
      viewer.classList.remove("is-space");
      drawOverlay();
    }
  });

  window.addEventListener("blur", () => {
    spaceDown = false;
    viewer.classList.remove("is-space");
  });

  // ---------- Rimuovi foto ----------
  closeBtn.addEventListener("click", clearImage);

  // ---------- Selezione file ----------
  dropzone.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", () => {
    loadFile(fileInput.files[0]);
    fileInput.value = ""; // permette di ricaricare lo stesso file
  });

  // ---------- Drag & drop (su tutta l'Area foto) ----------
  ["dragenter", "dragover"].forEach((evt) =>
    viewer.addEventListener(evt, (e) => {
      e.preventDefault();
      viewer.classList.add("is-over");
    })
  );

  ["dragleave", "drop"].forEach((evt) =>
    viewer.addEventListener(evt, (e) => {
      e.preventDefault();
      viewer.classList.remove("is-over");
    })
  );

  viewer.addEventListener("drop", (e) => loadFile(e.dataTransfer.files[0]));

  ["dragover", "drop"].forEach((evt) =>
    window.addEventListener(evt, (e) => e.preventDefault())
  );

  // Incolla con Ctrl/Cmd + V
  window.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) =>
      i.type.startsWith("image/")
    );
    if (item) loadFile(item.getAsFile());
  });

  // ---------- Download ----------
  function download() {
    if (!luminance) return;
    render();
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${baseName}-soglia-${slider.value}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  }
  downloadBtn.addEventListener("click", download);
  downloadMob.addEventListener("click", download);

  // ---------- Pannello effetti su telefono ----------
  function setSheet(open, animate = true) {
    sidebar.classList.toggle("is-collapsed", !open);
    body.classList.toggle("sheet-collapsed", !open);
    handle.setAttribute("aria-expanded", String(open));
    sidebar.style.transform = "";
    sidebar.style.transition = "";
    if (animate) {
      viewer.classList.add("animate");
      setTimeout(() => viewer.classList.remove("animate"), 350);
    }
    layout();
  }

  let sheetDrag = null;
  handle.addEventListener("pointerdown", (e) => {
    sheetDrag = { y: e.clientY, moved: false };
    handle.setPointerCapture(e.pointerId);
  });

  handle.addEventListener("pointermove", (e) => {
    if (!sheetDrag) return;
    const dy = e.clientY - sheetDrag.y;
    if (Math.abs(dy) > 6) sheetDrag.moved = true;
    if (!sheetDrag.moved) return;
    const closedOffset = sidebar.offsetHeight - SHEET_PEEK;
    const open = !sidebar.classList.contains("is-collapsed");
    const base = open ? 0 : closedOffset;
    sidebar.style.transition = "none";
    sidebar.style.transform = `translateY(${clamp(base + dy, 0, closedOffset)}px)`;
  });

  handle.addEventListener("pointerup", (e) => {
    if (!sheetDrag) return;
    const dy = e.clientY - sheetDrag.y;
    const open = !sidebar.classList.contains("is-collapsed");
    if (!sheetDrag.moved) setSheet(!open);
    else setSheet(dy < 0 ? true : false);
    sheetDrag = null;
  });
  handle.addEventListener("pointercancel", () => { sheetDrag = null; setSheet(!sidebar.classList.contains("is-collapsed"), false); });

  // ---------- Adattamento alla finestra ----------
  new ResizeObserver(layout).observe(viewer);

  mobileMQ.addEventListener("change", () => {
    if (!isMobile()) setSheet(true, false);
    layout();
  });

  updateHistoryButtons();
})();
