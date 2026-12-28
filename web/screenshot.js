// Only the flattened JPEG leaves the editor. Never retain the original file or display stream.
const maxBytes = 240 * 1024;
const maxMarks = 50;
const formats = ['image/png', 'image/jpeg', 'image/webp'];

function element(tag, text, style) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (style) node.className = style;
  return node;
}

function button(text, action) {
  const node = element('button', text, 'secondary');
  node.type = 'button';
  node.onclick = action;
  return node;
}

function safeSize(w, h) {
  return w > 0 && h > 0 && w <= 10000 && h <= 10000 && w * h <= 20000000;
}

// Bound decoded pixels before asking the image decoder to allocate a raster.
function imageSize(bytes, type) {
  const view = new DataView(bytes);
  const u8 = (p) => view.getUint8(p);
  const text = (p, n) => String.fromCharCode(...new Uint8Array(bytes, p, n));
  if (
    type === 'image/png' &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 &&
    text(12, 4) === 'IHDR'
  ) {
    return safeSize(view.getUint32(16), view.getUint32(20));
  }
  if (type === 'image/jpeg' && view.getUint16(0) === 0xffd8) {
    let p = 2;
    while (p + 4 < bytes.byteLength && u8(p++) === 255) {
      while (u8(p) === 255) p++;
      const marker = u8(p++);
      const length = view.getUint16(p);
      if (length < 2 || p + length > bytes.byteLength || marker === 0xda || marker === 0xd9) break;
      if (marker >= 0xc0 && marker <= 0xc2)
        return length >= 8 && safeSize(view.getUint16(p + 5), view.getUint16(p + 3));
      p += length;
    }
  }
  if (
    type === 'image/webp' &&
    text(0, 4) === 'RIFF' &&
    text(8, 4) === 'WEBP' &&
    view.getUint32(4, true) + 8 === bytes.byteLength
  ) {
    const u24 = (i) => view.getUint16(i, true) + u8(i + 2) * 65536;
    for (let p = 12; p + 8 < bytes.byteLength;) {
      const tag = text(p, 4);
      const length = view.getUint32(p + 4, true);
      p += 8;
      if (length > bytes.byteLength - p) return false;
      if (tag === 'VP8X' && (length !== 10 || u8(p) & 2 || !safeSize(u24(p + 4) + 1, u24(p + 7) + 1)))
        return false;
      if (tag === 'VP8 ')
        return (
          length >= 10 && safeSize(view.getUint16(p + 6, true) & 16383, view.getUint16(p + 8, true) & 16383)
        );
      if (tag === 'VP8L') {
        const dims = view.getUint32(p + 1, true);
        return length >= 5 && u8(p) === 47 && safeSize((dims & 16383) + 1, ((dims >>> 14) & 16383) + 1);
      }
      p += length + (length % 2);
    }
  }
  return false;
}

function scale(source, w, h, longest) {
  const canvas = element('canvas');
  const ratio = Math.min(1, longest / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * ratio));
  canvas.height = Math.max(1, Math.round(h * ratio));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function fromFile(file, signal) {
  if (!formats.includes(file.type) || !file.size || file.size > 12 * 1024 * 1024) throw Error();
  const bytes = await file.arrayBuffer();
  if (signal.aborted || !imageSize(bytes, file.type)) throw Error();
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (signal.aborted || !safeSize(img.naturalWidth, img.naturalHeight)) throw Error();
    return scale(img, img.naturalWidth, img.naturalHeight, 1600);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fromTab(signal) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: false,
    video: { displaySurface: 'browser' },
    monitorTypeSurfaces: 'exclude',
    selfBrowserSurface: 'exclude',
  });
  const stop = () => stream.getTracks().forEach((track) => track.stop());
  const video = element('video');
  let timer;
  const cancel = () => {
    stop();
    video.srcObject = null;
  };
  try {
    signal.addEventListener('abort', cancel, { once: true });
    const surface = stream.getVideoTracks()[0]?.getSettings?.().displaySurface;
    if (signal.aborted || surface !== 'browser') throw Error();
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    await Promise.race([
      video.play(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error()), 8000);
      }),
    ]);
    if (signal.aborted || !video.videoWidth || !video.videoHeight || video.readyState < 2) throw Error();
    return scale(video, video.videoWidth, video.videoHeight, 1600);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

function jpeg(canvas) {
  let raster = canvas;
  for (let pass = 0; pass < 5; pass++) {
    for (const quality of [0.88, 0.72, 0.55]) {
      const url = raster.toDataURL('image/jpeg', quality);
      if (!url.startsWith('data:image/jpeg;base64,')) throw Error();
      const value = url.slice(url.indexOf(',') + 1);
      if (value.length && value.length <= (maxBytes * 4) / 3) return value;
    }
    raster = scale(raster, raster.width, raster.height, Math.max(raster.width, raster.height) * 0.78);
  }
  throw Error();
}

function draw(ctx, { tool, from, to }, line) {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  if (tool === 'mask') {
    // Use whole pixels and a small opaque margin. No original layer is exported.
    ctx.fillStyle = '#111d29';
    ctx.fillRect(
      Math.floor(Math.min(from.x, to.x)) - 2,
      Math.floor(Math.min(from.y, to.y)) - 2,
      Math.ceil(Math.abs(dx)) + 5,
      Math.ceil(Math.abs(dy)) + 5,
    );
    return;
  }
  ctx.beginPath();
  if (tool === 'frame') ctx.rect(from.x, from.y, dx, dy);
  else {
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    const angle = Math.atan2(dy, dx),
      size = Math.min(line * 5, Math.hypot(dx, dy) * 0.5);
    for (const offset of [-0.55, 0.55]) {
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(to.x - size * Math.cos(angle + offset), to.y - size * Math.sin(angle + offset));
    }
  }
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = line * 1.7;
  ctx.stroke();
  ctx.strokeStyle = '#c7193b';
  ctx.lineWidth = line;
  ctx.stroke();
}

export function previewShot(base64) {
  const wrap = element('div', null, 'shot-view');
  const area = element('div', null, 'shot-pan');
  const image = element('img');
  image.alt = 'Captura adjunta al reporte';
  image.src = 'data:image/jpeg;base64,' + base64;
  image.draggable = false;
  area.append(image);
  area.tabIndex = 0;
  area.setAttribute('role', 'region');
  area.setAttribute('aria-label', 'Captura. Desplázate con las flechas para explorar la imagen ampliada.');
  const zoom = button('Ampliar captura', () => {
    const magnified = area.classList.toggle('shot-full');
    zoom.textContent = magnified ? 'Ajustar captura' : 'Ampliar captura';
    zoom.setAttribute('aria-pressed', String(magnified));
    area.scrollTop = area.scrollLeft = 0;
    if (magnified) area.focus({ preventScroll: true });
  });
  zoom.setAttribute('aria-pressed', 'false');
  wrap.append(area, zoom);
  return wrap;
}

export function createScreenshot(root) {
  let loading, original, encoded, anchor, cursor, pointer;
  let tool = 'arrow';
  const marks = [];
  root.classList.add('shot-editor');
  const title = element('strong', 'Captura de pantalla (opcional)');
  const intro = element(
    'p',
    'Adjunta o pega una imagen PNG, JPEG o WebP de hasta 12 MB. Evita datos personales, códigos y contraseñas.',
  );
  const status = element('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = element('div', null, 'shot-row');
  let file;
  const attach = button('Adjuntar imagen', () => file.click());
  actions.append(attach);
  if (navigator.mediaDevices?.getDisplayMedia) {
    actions.append(
      button('Capturar pestaña', () =>
        load(fromTab, 'No se pudo tomar la captura. Selecciona una pestaña o adjunta una imagen.'),
      ),
    );
    intro.textContent += ' Para capturar, elige solo la pestaña del sitio.';
  }
  const editor = element('div', null, 'shot-tools');
  const tools = element('div', null, 'shot-row');
  tools.setAttribute('role', 'group');
  tools.setAttribute('aria-label', 'Herramientas de anotación');
  const labels = { arrow: 'Flecha', frame: 'Rectángulo', mask: 'Ocultar datos' };
  const work = element('div', null, 'shot-board');
  const canvas = element('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute(
    'aria-label',
    'Anotar captura. Usa las flechas para moverte, Intro para marcar el inicio y el final, y Escape para cancelar.',
  );
  const ctx = canvas.getContext('2d');
  const line = () => Math.max(2, Math.max(canvas.width, canvas.height) / 240);
  const change = () => {
    encoded = undefined;
  };
  const tips = element(
    'p',
    'Arrastra o toca dos puntos. Con teclado usa las flechas e Intro para marcar cada extremo. Escape cancela.',
  );
  const maskTip = element('p', 'Cubre por completo los datos privados. Revisa la imagen antes de enviarla.');
  const edits = element('div', null, 'shot-row');
  const undo = button('Deshacer', () => {
    if (anchor) cancelMark();
    else {
      marks.pop();
      change();
      paint();
      announce();
    }
  });
  const remove = button('Quitar captura', () => {
    reset();
    status.textContent = 'Se quitó la captura.';
    attach.focus();
  });
  const controls = new Map();
  for (const [name, label] of Object.entries(labels)) {
    const option = button(label, () => choose(name));
    tools.append(option);
    controls.set(name, option);
  }
  work.append(canvas);
  editor.append(tools, tips, work, maskTip);
  edits.append(undo, remove);
  root.replaceChildren(title, intro, actions, editor, status, edits);

  function sync() {
    actions.hidden = intro.hidden = !!original || !!loading;
    editor.hidden = !original;
    edits.hidden = !original && !loading;
    undo.hidden = !!loading;
    undo.disabled = !marks.length && !anchor;
    undo.textContent = anchor ? 'Cancelar marca' : 'Deshacer';
    remove.textContent = loading ? 'Cancelar captura' : 'Quitar captura';
    maskTip.hidden = tool !== 'mask';
    for (const [name, button] of controls) button.setAttribute('aria-pressed', String(name === tool));
  }

  function announce() {
    sync();
    if (!original) return;
    status.textContent = anchor
      ? 'Marca el otro extremo o cancela la marca.'
      : (marks.length === 1 ? '1 marca' : marks.length + ' marcas') +
        ' · La captura se adjuntará al confirmar el reporte.';
  }

  function paint(keyboard = false) {
    if (!original) return;
    ctx.drawImage(original, 0, 0);
    for (const mark of marks) draw(ctx, mark, line());
    if (anchor) {
      draw(ctx, { tool, from: anchor, to: cursor }, line());
    }
    if (anchor || keyboard) {
      ctx.beginPath();
      ctx.arc(cursor.x, cursor.y, line() * 1.5, 0, 2 * Math.PI);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.strokeStyle = '#00645a';
      ctx.lineWidth = line() * 0.8;
      ctx.stroke();
    }
  }

  function reset() {
    loading?.abort();
    loading = original = encoded = anchor = cursor = pointer = undefined;
    marks.length = 0;
    tool = 'arrow';
    // A native picker can outlive a session. Detach it from any future report.
    if (file) {
      file.onchange = null;
      file.remove();
    }
    file = element('input');
    file.type = 'file';
    file.accept = formats.join(',');
    file.hidden = true;
    file.onchange = () => {
      fileSelected(file.files[0]);
      file.value = '';
    };
    actions.prepend(file);
    canvas.width = canvas.height = 1;
    status.textContent = '';
    sync();
  }

  async function load(source, error) {
    if (loading || original || !root.getClientRects().length) return;
    const task = (loading = new AbortController());
    status.textContent = 'Preparando la captura…';
    sync();
    try {
      const bitmap = await source(task.signal);
      if (task.signal.aborted || !root.isConnected) return;
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      original = bitmap;
      cursor = { x: canvas.width / 2, y: canvas.height / 2 };
      paint();
      announce();
    } catch {
      if (!task.signal.aborted) status.textContent = error;
    } finally {
      if (task === loading) {
        loading = undefined;
        sync();
        if (original) controls.get(tool).focus({ preventScroll: true });
      }
    }
  }

  function fileSelected(input) {
    if (!input) return;
    load(
      (signal) => fromFile(input, signal),
      'No se pudo abrir la imagen. Usa PNG, JPEG o WebP de hasta 12 MB y 20 megapíxeles.',
    );
  }
  const scope = root.closest('form') || root;
  scope.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || (!loading && !anchor)) return;
    event.preventDefault();
    if (loading) remove.click();
    else cancelMark();
  });
  scope.addEventListener('paste', (event) => {
    if (loading || original || !root.getClientRects().length) return;
    const image = Array.from(event.clipboardData?.files || []).find((f) => f.type.startsWith('image/'));
    if (!image) return;
    event.preventDefault();
    fileSelected(image);
  });

  function choose(name) {
    tool = name;
    cancelMark();
  }
  function cancelMark() {
    anchor = pointer = undefined;
    announce();
    paint();
  }
  function begin(point) {
    if (marks.length >= maxMarks) {
      status.textContent = 'Límite de 50 marcas. Deshaz una para añadir otra.';
      return;
    }
    anchor = cursor = point;
    paint();
    announce();
  }
  function finish(point) {
    if (!anchor) return;
    cursor = point;
    const dx = Math.abs(cursor.x - anchor.x),
      dy = Math.abs(cursor.y - anchor.y);
    if ((tool === 'arrow' ? Math.hypot(dx, dy) : Math.min(dx, dy)) < 1) {
      paint();
      announce();
      return;
    }
    marks.push({ tool, from: anchor, to: cursor });
    change();
    cancelMark();
  }
  const clamp = (n, max) => Math.max(0, Math.min(n, max));
  function point(event) {
    const box = canvas.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - box.left) * canvas.width) / box.width, canvas.width),
      y: clamp(((event.clientY - box.top) * canvas.height) / box.height, canvas.height),
    };
  }
  canvas.onpointerdown = (event) => {
    if (!original || event.button !== 0 || !event.isPrimary || pointer !== undefined) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    if (!anchor) begin(point(event));
    if (!anchor) return;
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
  };
  canvas.onpointermove = (event) => {
    if (pointer !== event.pointerId) return;
    cursor = point(event);
    paint();
  };
  canvas.onpointerup = (event) => {
    if (pointer !== event.pointerId) return;
    pointer = undefined;
    finish(point(event));
  };
  canvas.onpointercancel = canvas.onlostpointercapture = (event) => {
    if (pointer === event.pointerId) cancelMark();
  };
  canvas.onfocus = () => paint(true);
  canvas.onblur = () => paint();
  canvas.onkeydown = (event) => {
    if (!original || pointer !== undefined) return;
    const step = event.shiftKey ? 1 : Math.max(1, Math.round(Math.max(canvas.width, canvas.height) / 40));
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (Object.hasOwn(moves, event.key)) {
      const [dx, dy] = moves[event.key];
      cursor = { x: clamp(cursor.x + dx, canvas.width), y: clamp(cursor.y + dy, canvas.height) };
      paint(true);
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (!event.repeat) anchor ? finish(cursor) : begin(cursor);
    } else return;
    event.preventDefault();
  };

  const busy = () => !!loading || !!anchor;
  function read() {
    if (busy()) throw Error('Espera a que termine la captura o completa la marca.');
    if (!original) return null;
    if (!encoded) {
      try {
        paint();
        encoded = jpeg(canvas);
      } catch {
        throw Error('No se pudo reducir la captura. Quítala o prueba con una imagen más pequeña.');
      }
    }
    return encoded;
  }
  reset();
  return { read, reset, busy };
}
