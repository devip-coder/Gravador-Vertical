// Worker: recebe os quadros da tela, compõe em 9:16 e devolve como trilha de vídeo.
// Roda fora da página, então continua no ritmo certo mesmo com a janela do app em segundo plano.
//
// Caminho principal (WebGL2, na placa de vídeo):
//   1) amplia/encaixa com interpolação bicúbica Catmull-Rom (mais nítida que a do canvas 2D);
//   2) aplica nitidez adaptativa (estilo AMD CAS), mais forte quanto maior a ampliação.
// Se WebGL2 não estiver disponível, cai no canvas 2D simples.

const OW = 1080;
const OH = 1920;

// fundo desfocado: desenha pequeno, desfoca e amplia (barato e suave)
const small = new OffscreenCanvas(90, 160);
const sctx = small.getContext('2d', { alpha: false });

let config = { mode: 'frame', rect: { x: 0, y: 0, w: 0, h: 1 } };
let reader = null;
let writer = null;
let generation = 0;
let hasFrame = false;

const canvas = new OffscreenCanvas(OW, OH);
const gpu = createGpuRenderer(canvas);
const ctx2d = gpu ? null : canvas.getContext('2d', { alpha: false });

setInterval(() => postMessage({ type: 'tick' }), 100);
postMessage({ type: 'renderer', gpu: !!gpu });

onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'start') start(m);
  else if (m.type === 'stop') stop();
  else if (m.type === 'config') config = m.config;
  else if (m.type === 'snap') {
    if (!hasFrame) { postMessage({ type: 'snap', blob: null }); return; }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    postMessage({ type: 'snap', blob });
  }
};

function stop() {
  generation++;
  reader?.cancel().catch(() => {});
  writer?.abort().catch(() => {});
  reader = writer = null;
  hasFrame = false;
}

async function start({ readable, writable }) {
  stop();
  const my = generation;
  const r = (reader = readable.getReader());
  const w = (writer = writable.getWriter());
  try {
    while (my === generation) {
      const { value: frame, done } = await r.read();
      if (done) break;
      const timestamp = frame.timestamp;
      try {
        if (gpu) gpu.draw(frame, layoutFor(frame));
        else draw2d(frame, layoutFor(frame));
      } finally {
        frame.close();
      }
      if (my !== generation) break;
      hasFrame = true;
      const out = new VideoFrame(canvas, { timestamp });
      try {
        await w.write(out);
      } finally {
        out.close();
      }
    }
  } catch (err) {
    if (my === generation) postMessage({ type: 'error', message: String(err?.message || err) });
  }
}

// Calcula o recorte (modo moldura) ou o encaixe (modo desfoque) em coordenadas normalizadas.
function layoutFor(frame) {
  const W = frame.displayWidth;
  const H = frame.displayHeight;
  if (config.mode === 'frame') {
    let { x, y, w, h } = config.rect;
    if (!(w > 0) || !(h > 0)) {
      // sem moldura definida ainda: faixa 9:16 central com a altura toda
      h = Math.min(1, (W * 16) / (9 * H));
      w = (h * H * 9) / 16 / W;
      x = (1 - w) / 2;
      y = (1 - h) / 2;
    }
    return { mode: 0, W, H, crop: [x, y, w, h], scale: OH / (h * H) };
  }
  const fit = Math.min(OW / W, OH / H);
  const fw = (W * fit) / OW;
  const fh = (H * fit) / OH;
  return { mode: 1, W, H, fg: [(1 - fw) / 2, (1 - fh) / 2, fw, fh], scale: fit };
}

// ---------- Caminho 2D (reserva) ----------
function draw2d(frame, L) {
  const ctx = ctx2d;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const { W, H } = L;
  if (L.mode === 0) {
    const [x, y, w, h] = L.crop;
    ctx.drawImage(frame, x * W, y * H, w * W, h * H, 0, 0, OW, OH);
    return;
  }
  drawBlurredBackground(frame);
  ctx.drawImage(small, 0, 0, OW, OH);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
  ctx.fillRect(0, 0, OW, OH);
  const [fx, fy, fw, fh] = L.fg;
  ctx.drawImage(frame, fx * OW, fy * OH, fw * OW, fh * OH);
}

function drawBlurredBackground(frame) {
  const W = frame.displayWidth;
  const H = frame.displayHeight;
  const sw = small.width;
  const sh = small.height;
  const cover = Math.max(sw / W, sh / H) * 1.2; // 20% de sobra para as bordas do desfoque
  sctx.filter = 'blur(3px)';
  sctx.drawImage(frame, (sw - W * cover) / 2, (sh - H * cover) / 2, W * cover, H * cover);
}

// ---------- Caminho WebGL2 ----------
function createGpuRenderer(target) {
  let gl;
  try {
    gl = target.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  const VS = `#version 300 es
    out vec2 vUv;
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      vUv = p;
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;

  // Passo 1: compõe o quadro de saída (recorte ou encaixe + fundo) com Catmull-Rom.
  const FS_COMPOSE = `#version 300 es
    precision highp float;
    in vec2 vUv;
    out vec4 o;
    uniform sampler2D uSrc;
    uniform sampler2D uBg;
    uniform vec2 uSrcSize;
    uniform int uMode;
    uniform vec4 uCrop;
    uniform vec4 uFg;

    vec3 catmullRom(vec2 uv) {
      vec2 pos = uv * uSrcSize;
      vec2 t1 = floor(pos - 0.5) + 0.5;
      vec2 f = pos - t1;
      vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
      vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
      vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
      vec2 w3 = f * f * (-0.5 + 0.5 * f);
      vec2 w12 = w1 + w2;
      vec2 t0 = (t1 - 1.0) / uSrcSize;
      vec2 t3 = (t1 + 2.0) / uSrcSize;
      vec2 t12 = (t1 + w2 / w12) / uSrcSize;
      vec3 c = vec3(0.0);
      c += texture(uSrc, vec2(t0.x,  t0.y)).rgb  * w0.x  * w0.y;
      c += texture(uSrc, vec2(t12.x, t0.y)).rgb  * w12.x * w0.y;
      c += texture(uSrc, vec2(t3.x,  t0.y)).rgb  * w3.x  * w0.y;
      c += texture(uSrc, vec2(t0.x,  t12.y)).rgb * w0.x  * w12.y;
      c += texture(uSrc, vec2(t12.x, t12.y)).rgb * w12.x * w12.y;
      c += texture(uSrc, vec2(t3.x,  t12.y)).rgb * w3.x  * w12.y;
      c += texture(uSrc, vec2(t0.x,  t3.y)).rgb  * w0.x  * w3.y;
      c += texture(uSrc, vec2(t12.x, t3.y)).rgb  * w12.x * w3.y;
      c += texture(uSrc, vec2(t3.x,  t3.y)).rgb  * w3.x  * w3.y;
      return c;
    }

    void main() {
      vec2 p = vec2(vUv.x, 1.0 - vUv.y); // origem no topo, como a imagem
      vec3 c;
      if (uMode == 0) {
        c = catmullRom(uCrop.xy + p * uCrop.zw);
      } else {
        vec2 q = (p - uFg.xy) / uFg.zw;
        if (q.x >= 0.0 && q.y >= 0.0 && q.x <= 1.0 && q.y <= 1.0) c = catmullRom(q);
        else c = texture(uBg, p).rgb * 0.7;
      }
      o = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`;

  // Passo 2: nitidez adaptativa (realça bordas sem estourar áreas já contrastadas).
  const FS_SHARPEN = `#version 300 es
    precision highp float;
    in vec2 vUv;
    out vec4 o;
    uniform sampler2D uTex;
    uniform vec2 uTexel;
    uniform float uAmount;
    uniform float uSharp;
    void main() {
      vec3 e = texture(uTex, vUv).rgb;
      if (uAmount <= 0.0) { o = vec4(e, 1.0); return; }
      vec3 b = texture(uTex, vUv + vec2(0.0, uTexel.y)).rgb;
      vec3 h = texture(uTex, vUv - vec2(0.0, uTexel.y)).rgb;
      vec3 d = texture(uTex, vUv - vec2(uTexel.x, 0.0)).rgb;
      vec3 f = texture(uTex, vUv + vec2(uTexel.x, 0.0)).rgb;
      vec3 mn = min(min(min(b, d), min(e, f)), h);
      vec3 mx = max(max(max(b, d), max(e, f)), h);
      vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
      vec3 w = amp * (-1.0 / mix(8.0, 5.0, uSharp));
      vec3 s = ((b + d + f + h) * w + e) / (1.0 + 4.0 * w);
      o = vec4(mix(e, clamp(s, 0.0, 1.0), uAmount), 1.0);
    }`;

  function program(fsSrc) {
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fsSrc]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const u = new Proxy({}, { get: (c, name) => c[name] ?? (c[name] = gl.getUniformLocation(prog, name)) });
    return { prog, u };
  }

  function texture() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  let compose, sharpen;
  try {
    compose = program(FS_COMPOSE);
    sharpen = program(FS_SHARPEN);
  } catch (err) {
    postMessage({ type: 'error', message: `WebGL: ${err.message}` });
    return null;
  }

  const srcTex = texture();
  const bgTex = texture();
  const midTex = texture();
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, OW, OH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, midTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.bindVertexArray(gl.createVertexArray());
  gl.viewport(0, 0, OW, OH);

  return {
    draw(frame, L) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      if (L.mode === 1) {
        drawBlurredBackground(frame);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, bgTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, small);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.useProgram(compose.prog);
      gl.uniform1i(compose.u.uSrc, 0);
      gl.uniform1i(compose.u.uBg, 1);
      gl.uniform2f(compose.u.uSrcSize, L.W, L.H);
      gl.uniform1i(compose.u.uMode, L.mode);
      if (L.mode === 0) gl.uniform4f(compose.u.uCrop, ...L.crop);
      else gl.uniform4f(compose.u.uFg, ...L.fg);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // nitidez proporcional à ampliação: nada em 1x, máxima a partir de 2,5x
      const amount = Math.max(0, Math.min(1, (L.scale - 1) / 1.5));
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(sharpen.prog);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, midTex);
      gl.uniform1i(sharpen.u.uTex, 2);
      gl.uniform2f(sharpen.u.uTexel, 1 / OW, 1 / OH);
      gl.uniform1f(sharpen.u.uAmount, amount);
      gl.uniform1f(sharpen.u.uSharp, 0.6);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
