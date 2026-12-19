(() => {
  "use strict";

  // ---------- Elementi ----------
  const viewer     = document.getElementById("viewer");
  const canvas     = document.getElementById("preview");
  const ctx        = canvas.getContext("2d", { willReadFrequently: true });
  const dropzone   = document.getElementById("dropzone");
  const fileInput  = document.getElementById("file-input");
  const closeBtn   = document.getElementById("close-button");
  const zoomInBtn  = document.getElementById("zoom-in");
  const zoomOutBtn = document.getElementById("zoom-out");
  const downloadBtn = document.getElementById("download-button");

  const slider    = document.getElementById("threshold");
  const sliderOut = document.getElementById("threshold-value");

  // ---------- Colori della mappa gradiente (fissi) ----------
  const DARK  = [0x33, 0x33, 0x33]; // #333333
  const LIGHT = [0xff, 0xff, 0xff]; // #FFFFFF

  // Lato massimo dell'immagine di lavoro (per mantenere lo slider fluido)
  const MAX_SIDE = 2400;

  // Zoom
  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 8;
  const ZOOM_STEP = 1.25;

  // ---------- Stato ----------
  let luminance = null;   // luminanza di ogni pixel, calcolata una volta
  let output = null;      // ImageData da disegnare
  let baseName = "immagine";
  let rafId = 0;

  let hasImage = false;
  let zoom = 1, panX = 0, panY = 0;
  let cssW = 0, cssH = 0; // dimensione "adattata" della foto nell'area

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  // ---------- Caricamento immagine ----------
  function loadFile(file) {
    if (!file || !file.type.startsWith("image/")) return;

    baseName = file.name.replace(/\.[^.]+$/, "") || "immagine";
    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      canvas.width = w;
      canvas.height = h;

      // sfondo bianco per i PNG con trasparenza
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const data = ctx.getImageData(0, 0, w, h);
      const px = data.data;

      // Luminanza percettiva (Rec. 601, come Photoshop)
      luminance = new Uint8ClampedArray(w * h);
      for (let i = 0, p = 0; i < px.length; i += 4, p++) {
        luminance[p] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      }

      output = data;
      hasImage = true;
      viewer.classList.add("has-image");
      downloadBtn.disabled = false;

      zoom = 1; panX = 0; panY = 0;
      layout();
      render();
      URL.revokeObjectURL(url);
    };

    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  // ---------- Rimozione immagine ----------
  function clearImage() {
    hasImage = false;
    luminance = null;
    output = null;
    zoom = 1; panX = 0; panY = 0;

    canvas.width = 0;
    canvas.height = 0;
    canvas.style.cssText = "";
    viewer.classList.remove("has-image", "is-panning");
    downloadBtn.disabled = true;
  }

  // ---------- Effetto: soglia + mappa gradiente ----------
  function render() {
    if (!luminance || !output) return;

    const threshold = Number(slider.value);
    const px = output.data;

    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      // Soglia: chiaro se la luminanza >= livello, altrimenti scuro.
      // La mappa gradiente trasforma nero -> #333333 e bianco -> #FFFFFF.
      const c = luminance[p] >= threshold ? LIGHT : DARK;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
    ctx.putImageData(output, 0, 0);
  }

  function scheduleRender() {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(render);
  }

  slider.addEventListener("input", () => {
    sliderOut.textContent = slider.value;
    scheduleRender();
  });

  // ---------- Posizione e zoom della foto ----------
  // La foto, a zoom 1, occupa tutta l'Area foto (senza deformarsi).
  function layout() {
    if (!hasImage) return;
    const W = viewer.clientWidth;
    const H = viewer.clientHeight;
    const fit = Math.min(W / canvas.width, H / canvas.height);
    cssW = canvas.width * fit;
    cssH = canvas.height * fit;
    canvas.style.width = cssW + "px";
    canvas.style.height = cssH + "px";
    applyTransform();
  }

  function applyTransform() {
    const W = viewer.clientWidth;
    const H = viewer.clientHeight;

    // la foto non può uscire del tutto dall'area
    const maxX = (cssW * zoom) / 2 + W / 2 - 80;
    const maxY = (cssH * zoom) / 2 + H / 2 - 80;
    panX = clamp(panX, -maxX, maxX);
    panY = clamp(panY, -maxY, maxY);

    canvas.style.transform =
      `translate(-50%, -50%) translate(${panX}px, ${panY}px) scale(${zoom})`;

    // pixel nitidi quando l'immagine è molto ingrandita
    const onScreenScale = (cssW / canvas.width) * zoom;
    canvas.classList.toggle("is-pixelated", onScreenScale >= 2);

    zoomInBtn.disabled  = zoom >= ZOOM_MAX - 1e-6;
    zoomOutBtn.disabled = zoom <= ZOOM_MIN + 1e-6;
  }

  // Zoom mantenendo fermo il punto (cx, cy), relativo al centro dell'area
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
    const rect = viewer.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    zoomAt(Math.exp(-e.deltaY * 0.0015), cx, cy);
  }, { passive: false });

  // trascina per spostare la foto
  let drag = null;
  viewer.addEventListener("pointerdown", (e) => {
    if (!hasImage || e.button !== 0) return;
    if (e.target.closest(".close, .zoom")) return;
    drag = { x: e.clientX, y: e.clientY, panX, panY };
    viewer.setPointerCapture(e.pointerId);
    viewer.classList.add("is-panning");
  });
  viewer.addEventListener("pointermove", (e) => {
    if (!drag) return;
    panX = drag.panX + (e.clientX - drag.x);
    panY = drag.panY + (e.clientY - drag.y);
    applyTransform();
  });
  const endDrag = () => {
    drag = null;
    viewer.classList.remove("is-panning");
  };
  viewer.addEventListener("pointerup", endDrag);
  viewer.addEventListener("pointercancel", endDrag);

  // doppio clic: torna alla vista iniziale
  viewer.addEventListener("dblclick", (e) => {
    if (!hasImage || e.target.closest(".close, .zoom")) return;
    zoom = 1; panX = 0; panY = 0;
    applyTransform();
  });

  // adatta la foto quando cambia la finestra
  new ResizeObserver(layout).observe(viewer);

  // ---------- X: rimuove la foto ----------
  closeBtn.addEventListener("click", clearImage);

  // ---------- Selezione file ----------
  // un clic sull'area di caricamento (o sul +) apre Esplora risorse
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

  // evita che il browser apra l'immagine se viene rilasciata fuori dall'area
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
  downloadBtn.addEventListener("click", () => {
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
  });
})();
