// Gravador Vertical: captura a tela, compõe em 1080x1920 num worker e grava em MP4.

const OUT_W = 1080;
const OUT_H = 1920;
const COUNTDOWN_MS = 3000;
const STORE_KEY = 'gravador-vertical';
const APP_TITLE = 'Gravador Vertical';

const $ = (sel) => document.querySelector(sel);
const el = {
  workspace: $('#workspace'),
  stage: $('#stage'),
  stageHint: $('#stageHint'),
  empty: $('#emptyState'),
  pickBtn: $('#pickBtn'),
  changeBtn: $('#changeBtn'),
  screenWrap: $('#screenWrap'),
  screenVideo: $('#screenVideo'),
  frameBox: $('#frameBox'),
  frameSize: $('#frameSize'),
  resultBody: $('#resultBody'),
  phone: $('#phone'),
  outVideo: $('#outVideo'),
  countdown: $('#countdown'),
  recBadgeText: $('#recBadgeText'),
  flash: $('#flash'),
  modeBtns: document.querySelectorAll('[data-mode]'),
  fpsBtns: document.querySelectorAll('[data-fps]'),
  limit: $('#limitSelect'),
  micToggle: $('#micToggle'),
  micMeter: $('#micMeter'),
  sysToggle: $('#sysToggle'),
  timer: $('#timer'),
  snapBtn: $('#snapBtn'),
  pauseBtn: $('#pauseBtn'),
  pauseLabel: $('#pauseLabel'),
  pauseIcon: $('#pauseIcon'),
  recBtn: $('#recBtn'),
  recLabel: $('#recLabel'),
  toasts: $('#toasts'),
  installBtn: $('#installBtn'),
  unsupported: $('#unsupported'),
};

// ---------- Configurações salvas ----------
const defaults = { mode: 'frame', fps: 30, limit: 0, mic: true, sys: true, rect: { x: 0.34, y: 0, h: 1 } };
const settings = loadSettings();

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    return { ...defaults, ...saved, rect: { ...defaults.rect, ...(saved.rect || {}) } };
  } catch {
    return structuredClone(defaults);
  }
}
let saveTimer = 0;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(settings)), 200);
}

// ---------- Estado ----------
let displayStream = null;
let displayTrack = null;
let generator = null;
let srcW = 0;
let srcH = 0;

let audioCtx = null;
let audioDest = null;
let sysGain = null;
let sysSource = null;
let hasSysAudio = false;
let micStream = null;
let micSource = null;
let micGain = null;
let micAnalyser = null;

let recorder = null;
let chunks = [];
let recMime = '';
let recState = 'idle'; // idle | countdown | recording | paused | saving
let countdownStart = 0;
let recStartedAt = 0;
let pausedAt = 0;
let pausedTotal = 0;
let lastCountdownNum = 0;
let lastSaved = null;

const supported =
  'MediaStreamTrackProcessor' in window &&
  'MediaStreamTrackGenerator' in window &&
  'MediaRecorder' in window &&
  !!navigator.mediaDevices?.getDisplayMedia;

// O worker compõe os quadros e também serve de relógio: os timers da página
// ficam lentos quando você está em outro programa, os do worker não.
const worker = new Worker('compositor.js');
worker.onmessage = onWorkerMessage;

// ---------- Captura da tela ----------
async function pickScreen() {
  if (recState !== 'idle') return;
  ensureAudioCtx();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: settings.fps, max: settings.fps }, displaySurface: 'monitor' },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      monitorTypeSurfaces: 'include',
    });
  } catch (err) {
    if (err.name === 'NotAllowedError') toast('Compartilhamento cancelado.');
    else toast(`Não foi possível capturar a tela: ${err.message}`, 'error');
    return;
  }
  attachDisplayStream(stream);
  if (settings.mic && !micStream) enableMic();
}

function attachDisplayStream(stream) {
  if (recState !== 'idle') return;
  releaseDisplay();
  displayStream = stream;
  displayTrack = stream.getVideoTracks()[0];
  displayTrack.addEventListener('ended', onDisplayEnded);

  el.screenVideo.srcObject = new MediaStream([displayTrack]);
  el.screenVideo.play().catch(() => {});

  const processor = new MediaStreamTrackProcessor({ track: displayTrack });
  generator = new MediaStreamTrackGenerator({ kind: 'video' });
  worker.postMessage(
    { type: 'start', readable: processor.readable, writable: generator.writable, width: OUT_W, height: OUT_H },
    [processor.readable, generator.writable],
  );
  sendConfig();

  el.outVideo.srcObject = new MediaStream([generator]);
  el.outVideo.play().catch(() => {});

  setupSystemAudio(stream.getAudioTracks()[0]);
  if (settings.sys && !hasSysAudio) {
    toast('O som do PC não veio junto. Clique em “Trocar tela”, escolha Tela inteira e marque “Compartilhar áudio do sistema”.', 'warn', 7000);
  }
  updateUI();
}

function releaseDisplay() {
  worker.postMessage({ type: 'stop' });
  if (displayTrack) displayTrack.removeEventListener('ended', onDisplayEnded);
  displayStream?.getTracks().forEach((t) => t.stop());
  generator?.stop();
  displayStream = null;
  displayTrack = null;
  generator = null;
  el.screenVideo.srcObject = null;
  el.outVideo.srcObject = null;
  srcW = srcH = 0;
  setupSystemAudio(null);
}

function onDisplayEnded() {
  if (recState === 'countdown') recState = 'idle';
  if (recState === 'recording' || recState === 'paused') stopRecording('Compartilhamento encerrado');
  releaseDisplay();
  updateUI();
}

// ---------- Áudio ----------
function ensureAudioCtx() {
  if (!audioCtx) {
    audioCtx = new AudioContext({ sampleRate: 48000 });
    audioDest = audioCtx.createMediaStreamDestination();
    sysGain = audioCtx.createGain();
    sysGain.connect(audioDest);
    micGain = audioCtx.createGain();
    micGain.connect(audioDest);
    micAnalyser = audioCtx.createAnalyser();
    micAnalyser.fftSize = 512;
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
}

function setupSystemAudio(track) {
  sysSource?.disconnect();
  sysSource = null;
  hasSysAudio = !!track;
  if (!track || !audioCtx) return;
  sysSource = audioCtx.createMediaStreamSource(new MediaStream([track]));
  sysSource.connect(sysGain);
  sysGain.gain.value = settings.sys ? 1 : 0;
}

async function enableMic() {
  ensureAudioCtx();
  micGain.gain.value = 1;
  if (micStream) return;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    settings.mic = false;
    saveSettings();
    updateUI();
    toast('Microfone bloqueado ou não encontrado.', 'error');
    return;
  }
  if (!settings.mic) { releaseMic(); return; } // desligado enquanto pedia permissão
  micSource = audioCtx.createMediaStreamSource(micStream);
  micSource.connect(micGain);
  micSource.connect(micAnalyser);
  requestAnimationFrame(drawMeter);
}

function releaseMic() {
  micSource?.disconnect();
  micSource = null;
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
  el.micMeter.style.width = '0';
}

const meterBuf = new Float32Array(512);
function drawMeter() {
  if (!micSource) return;
  micAnalyser.getFloatTimeDomainData(meterBuf);
  let sum = 0;
  for (const v of meterBuf) sum += v * v;
  const level = Math.min(1, Math.sqrt(sum / meterBuf.length) * 5);
  el.micMeter.style.width = `${settings.mic ? level * 100 : 0}%`;
  requestAnimationFrame(drawMeter);
}

function toggleMic() {
  settings.mic = !settings.mic;
  saveSettings();
  if (settings.mic) enableMic();
  else {
    if (micGain) micGain.gain.value = 0;
    if (recState === 'idle') releaseMic();
  }
  updateUI();
}

function toggleSys() {
  settings.sys = !settings.sys;
  saveSettings();
  if (sysGain) sysGain.gain.value = settings.sys ? 1 : 0;
  if (settings.sys && displayStream && !hasSysAudio) {
    toast('Esta captura não tem som do PC. Use “Trocar tela” e marque “Compartilhar áudio do sistema”.', 'warn', 6000);
  }
  updateUI();
}

// ---------- Gravação ----------
function pickMime() {
  const candidates = [
    'video/mp4;codecs=avc1.64002A,mp4a.40.2',
    'video/mp4;codecs=avc1.640028,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function startCountdown() {
  if (!displayStream || recState !== 'idle') return;
  ensureAudioCtx();
  recState = 'countdown';
  countdownStart = performance.now();
  lastCountdownNum = 0;
  updateUI();
  onTick();
}

function beginRecording() {
  const stream = new MediaStream([generator, ...audioDest.stream.getAudioTracks()]);
  recMime = pickMime();
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: recMime,
      videoBitsPerSecond: settings.fps === 60 ? 16_000_000 : 12_000_000,
      audioBitsPerSecond: 192_000,
    });
  } catch (err) {
    recState = 'idle';
    updateUI();
    toast(`Não foi possível iniciar a gravação: ${err.message}`, 'error');
    return;
  }
  chunks = [];
  const rec = recorder;
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => saveRecording(rec);
  rec.onerror = (e) => toast(`Erro na gravação: ${e.error?.message || 'desconhecido'}`, 'error');
  rec.start(1000);
  recState = 'recording';
  recStartedAt = performance.now();
  pausedTotal = 0;
  updateUI();
  onTick();
}

function togglePause() {
  if (recState === 'recording') {
    recorder.pause();
    pausedAt = performance.now();
    recState = 'paused';
  } else if (recState === 'paused') {
    pausedTotal += performance.now() - pausedAt;
    recorder.resume();
    recState = 'recording';
  }
  updateUI();
  onTick();
}

let stopMessage = '';
function stopRecording(message = '') {
  if (recState === 'countdown') {
    recState = 'idle';
    updateUI();
    return;
  }
  if (recState !== 'recording' && recState !== 'paused') return;
  if (recState === 'paused') pausedTotal += performance.now() - pausedAt;
  stopMessage = message;
  lastDuration = performance.now() - recStartedAt - pausedTotal;
  recState = 'saving';
  recorder.stop();
  updateUI();
}

let lastDuration = 0;
function saveRecording(rec) {
  const type = (rec.mimeType || recMime || 'video/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  const blob = new Blob(chunks, { type });
  chunks = [];
  recorder = null;
  const name = `vertical_${stamp()}.${ext}`;
  download(blob, name);
  lastSaved = { name, size: blob.size, type };
  const mb = (blob.size / 1048576).toFixed(1);
  const prefix = stopMessage ? `${stopMessage}. ` : '';
  toast(`${prefix}Vídeo salvo em Downloads: ${name} (${fmt(lastDuration)}, ${mb} MB)`, 'ok', 5000);
  stopMessage = '';
  recState = 'idle';
  if (!settings.mic) releaseMic();
  updateUI();
}

function elapsed() {
  if (recState === 'recording') return performance.now() - recStartedAt - pausedTotal;
  if (recState === 'paused') return pausedAt - recStartedAt - pausedTotal;
  return 0;
}

function onTick() {
  if (recState === 'countdown') {
    const left = COUNTDOWN_MS - (performance.now() - countdownStart);
    if (left <= 0) { beginRecording(); return; }
    const n = Math.ceil(left / 1000);
    if (n !== lastCountdownNum) {
      lastCountdownNum = n;
      el.countdown.textContent = n;
      el.countdown.classList.remove('pop');
      void el.countdown.offsetWidth;
      el.countdown.classList.add('pop');
      document.title = `Gravando em ${n}… · ${APP_TITLE}`;
    }
    return;
  }
  if (recState === 'recording' || recState === 'paused') {
    const ms = elapsed();
    const limitMs = settings.limit * 1000;
    if (limitMs && ms >= limitMs) {
      stopRecording(`Limite de ${fmt(limitMs)} atingido`);
      return;
    }
    renderTimer(ms);
    document.title = `${recState === 'paused' ? '❚❚' : '●'} ${fmt(ms)} · ${APP_TITLE}`;
  }
}

function renderTimer(ms) {
  const text = settings.limit ? `${fmt(ms)} / ${fmt(settings.limit * 1000)}` : fmt(ms);
  if (el.timer.textContent !== text) el.timer.textContent = text;
}

// ---------- Print ----------
function snap() {
  if (!displayStream) return;
  worker.postMessage({ type: 'snap' });
}

// ---------- Worker ----------
function onWorkerMessage(e) {
  const m = e.data;
  if (m.type === 'tick') onTick();
  else if (m.type === 'snap') {
    if (!m.blob) { toast('Ainda não há imagem para o print.', 'warn'); return; }
    const name = `print_${stamp()}.png`;
    download(m.blob, name);
    lastSaved = { name, size: m.blob.size, type: 'image/png' };
    el.flash.classList.remove('on');
    void el.flash.offsetWidth;
    el.flash.classList.add('on');
    toast(`Print salvo em Downloads: ${name}`, 'ok');
  } else if (m.type === 'error') {
    toast(`Erro no processamento do vídeo: ${m.message}`, 'error');
  }
}

function sendConfig() {
  const r = settings.rect;
  worker.postMessage({
    type: 'config',
    config: { mode: settings.mode, rect: { x: r.x, y: r.y, w: rectW(r.h), h: r.h } },
  });
}

// ---------- Moldura 9:16 ----------
// O retângulo fica salvo em coordenadas normalizadas (0 a 1) da tela capturada.
// k converte largura normalizada em altura normalizada mantendo 9:16 em pixels.
const kRatio = () => (srcW * 16) / (9 * srcH);
const rectW = (h) => (srcW ? h / kRatio() : 0);
const maxH = () => Math.min(1, kRatio());
const minH = () => Math.min(0.12, maxH());

function clampRect() {
  if (!srcW) return;
  const r = settings.rect;
  r.h = Math.max(minH(), Math.min(maxH(), r.h || 1));
  const w = rectW(r.h);
  r.x = Math.max(0, Math.min(1 - w, r.x));
  r.y = Math.max(0, Math.min(1 - r.h, r.y));
}

function renderFrameBox() {
  if (!srcW) return;
  const r = settings.rect;
  const w = rectW(r.h);
  Object.assign(el.frameBox.style, {
    left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${w * 100}%`, height: `${r.h * 100}%`,
  });
  const zoom = OUT_H / (r.h * srcH);
  el.frameSize.textContent = `${Math.round(w * srcW)} × ${Math.round(r.h * srcH)}` +
    (zoom > 1.05 ? ` · ampliado ${zoom.toFixed(1).replace('.', ',')}×` : '');
  el.frameSize.title = zoom > 1.6
    ? 'Quanto mais ampliado, menos nítido. A moldura maior possível dá o vídeo mais nítido.'
    : '';
}

function rectChanged() {
  clampRect();
  renderFrameBox();
  sendConfig();
  saveSettings();
}

function centerRect() {
  const h = maxH();
  settings.rect = { h, x: (1 - rectW(h)) / 2, y: (1 - h) / 2 };
  rectChanged();
}

let drag = null;
el.frameBox.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  el.frameBox.setPointerCapture(e.pointerId);
  const box = el.screenWrap.getBoundingClientRect();
  const r = settings.rect;
  const w = rectW(r.h);
  const corner = e.target.dataset.corner || null;
  drag = { corner, box, startX: e.clientX, startY: e.clientY, x: r.x, y: r.y, h: r.h };
  if (corner) {
    // canto oposto fica parado
    drag.ax = corner.includes('e') ? r.x : r.x + w;
    drag.ay = corner.includes('s') ? r.y : r.y + r.h;
    drag.sx = corner.includes('e') ? 1 : -1;
    drag.sy = corner.includes('s') ? 1 : -1;
  }
});

el.frameBox.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const r = settings.rect;
  if (!drag.corner) {
    r.x = drag.x + (e.clientX - drag.startX) / drag.box.width;
    r.y = drag.y + (e.clientY - drag.startY) / drag.box.height;
  } else {
    const k = kRatio();
    const px = (e.clientX - drag.box.left) / drag.box.width;
    const py = (e.clientY - drag.box.top) / drag.box.height;
    const roomV = drag.sy > 0 ? 1 - drag.ay : drag.ay;
    const roomW = drag.sx > 0 ? 1 - drag.ax : drag.ax;
    let h = Math.max(drag.sy * (py - drag.ay), drag.sx * (px - drag.ax) * k);
    h = Math.max(minH(), Math.min(h, roomV, roomW * k, maxH()));
    const w = h / k;
    r.h = h;
    r.x = drag.sx > 0 ? drag.ax : drag.ax - w;
    r.y = drag.sy > 0 ? drag.ay : drag.ay - h;
  }
  rectChanged();
});

const endDrag = () => { drag = null; };
el.frameBox.addEventListener('pointerup', endDrag);
el.frameBox.addEventListener('pointercancel', endDrag);
el.frameBox.addEventListener('dblclick', centerRect);

el.screenWrap.addEventListener('wheel', (e) => {
  if (settings.mode !== 'frame' || !srcW) return;
  e.preventDefault();
  const r = settings.rect;
  const cx = r.x + rectW(r.h) / 2;
  const cy = r.y + r.h / 2;
  r.h = Math.max(minH(), Math.min(maxH(), r.h * (e.deltaY < 0 ? 1.06 : 1 / 1.06)));
  r.x = cx - rectW(r.h) / 2;
  r.y = cy - r.h / 2;
  rectChanged();
}, { passive: false });

// ---------- Layout ----------
function layout() {
  // prévia da tela: encaixa mantendo a proporção da captura
  const W = el.screenVideo.videoWidth;
  const H = el.screenVideo.videoHeight;
  if (W && H) {
    const first = !srcW;
    srcW = W;
    srcH = H;
    const box = el.stage.getBoundingClientRect();
    const s = Math.min((box.width - 24) / W, (box.height - 24) / H);
    el.screenWrap.style.width = `${Math.floor(W * s)}px`;
    el.screenWrap.style.height = `${Math.floor(H * s)}px`;
    if (first && !localStorage.getItem(STORE_KEY)) centerRect();
    else rectChanged();
  }
  // celular 9:16 ocupa a altura disponível
  const h = el.resultBody.getBoundingClientRect().height;
  el.phone.style.height = `${h}px`;
  el.phone.style.width = `${Math.round((h * 9) / 16)}px`;
}

new ResizeObserver(layout).observe(el.workspace);
el.screenVideo.addEventListener('loadedmetadata', layout);
el.screenVideo.addEventListener('resize', layout);

// ---------- Interface ----------
function updateUI() {
  const idle = recState === 'idle';
  const active = recState === 'recording' || recState === 'paused';
  document.body.dataset.state = recState;
  document.body.dataset.mode = settings.mode;

  el.empty.hidden = !!displayStream;
  el.screenWrap.hidden = !displayStream;
  el.changeBtn.hidden = !displayStream || !idle;
  el.stageHint.textContent = !displayStream
    ? ''
    : settings.mode === 'frame'
      ? 'Arraste a moldura · cantos ou roda do mouse para o tamanho · duplo clique centraliza'
      : 'A tela inteira vai no meio do vídeo, com o fundo desfocado';

  el.modeBtns.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === settings.mode));
    b.disabled = !idle;
  });
  el.fpsBtns.forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.fps) === settings.fps));
    b.disabled = !idle;
  });
  el.limit.value = String(settings.limit);
  el.limit.disabled = !idle;

  el.micToggle.setAttribute('aria-pressed', String(settings.mic));
  el.sysToggle.setAttribute('aria-pressed', String(settings.sys));
  const sysMissing = settings.sys && displayStream && !hasSysAudio;
  el.sysToggle.classList.toggle('warn', !!sysMissing);
  el.sysToggle.title = sysMissing ? 'Esta captura não tem som do PC' : '';

  el.snapBtn.disabled = !displayStream;
  el.pauseBtn.disabled = !active;
  el.pauseLabel.textContent = recState === 'paused' ? 'Continuar' : 'Pausar';
  el.pauseIcon.innerHTML = recState === 'paused' ? '<path d="M8 5l11 7-11 7z"/>' : '<path d="M8 5v14M16 5v14"/>';
  el.recBtn.disabled = !displayStream || recState === 'saving';
  el.recLabel.textContent = idle ? 'Gravar' : recState === 'countdown' ? 'Cancelar' : 'Parar';
  el.recBadgeText.textContent = recState === 'paused' ? 'PAUSADO' : 'REC';

  if (idle) {
    renderTimer(0);
    document.title = APP_TITLE;
  }
}

function onRecButton() {
  if (recState === 'idle') startCountdown();
  else stopRecording();
}

el.pickBtn.addEventListener('click', pickScreen);
el.changeBtn.addEventListener('click', pickScreen);
el.recBtn.addEventListener('click', onRecButton);
el.pauseBtn.addEventListener('click', togglePause);
el.snapBtn.addEventListener('click', snap);
el.micToggle.addEventListener('click', toggleMic);
el.sysToggle.addEventListener('click', toggleSys);

el.modeBtns.forEach((b) => b.addEventListener('click', () => {
  settings.mode = b.dataset.mode;
  saveSettings();
  sendConfig();
  updateUI();
}));

el.fpsBtns.forEach((b) => b.addEventListener('click', () => {
  settings.fps = Number(b.dataset.fps);
  saveSettings();
  displayTrack?.applyConstraints({ frameRate: { ideal: settings.fps, max: settings.fps } }).catch(() => {});
  updateUI();
}));

el.limit.addEventListener('change', () => {
  settings.limit = Number(el.limit.value);
  saveSettings();
  updateUI();
});

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.target.closest('select, input, textarea')) return;
  const key = e.key.toLowerCase();
  if (key === 'r' && !el.recBtn.disabled) onRecButton();
  else if (key === 'p' && !el.pauseBtn.disabled) togglePause();
  else if (key === 's' && !el.snapBtn.disabled) snap();
  else return;
  e.preventDefault();
});

window.addEventListener('beforeunload', (e) => {
  if (recState === 'recording' || recState === 'paused') e.preventDefault();
});

// ---------- Utilidades ----------
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function toast(text, kind = '', ms = 3500) {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  el.toasts.append(t);
  while (el.toasts.children.length > 3) el.toasts.firstChild.remove();
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ---------- Instalar como app ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  el.installBtn.hidden = false;
});
el.installBtn.addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  el.installBtn.hidden = true;
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- Início ----------
if (!supported) el.unsupported.hidden = false;
updateUI();
layout();

// Usado só para testes automáticos (permite injetar uma tela simulada).
window.gravadorDebug = {
  attachDisplayStream,
  get state() { return recState; },
  get lastSaved() { return lastSaved; },
};
