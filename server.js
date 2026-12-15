// Servidor local mínimo do Gravador Vertical. Só aceita conexões deste PC.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, exec } = require('child_process');

const PORT = 5199;
const HOST = '127.0.0.1';
const ROOT = __dirname;
const APP_URL = `http://${HOST}:${PORT}/`;
const OPEN = !process.argv.includes('--no-open');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const BLOCKED = new Set(['server.js']);
// Cabeçalhos de segurança: o app não pode ser aberto dentro de outro site nem ter o tipo dos arquivos adivinhado.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=()',
};

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, APP_URL).pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const file = path.normalize(path.join(ROOT, pathname));
  const type = TYPES[path.extname(file).toLowerCase()];
  // Nunca serve arquivos ou pastas ocultas (.git, .env, .claude...).
  const hidden = path.relative(ROOT, file).split(path.sep).some((part) => part.startsWith('.'));
  if (!file.startsWith(ROOT + path.sep) || hidden || !type || BLOCKED.has(path.basename(file))) {
    res.writeHead(404, SECURITY_HEADERS).end('Não encontrado');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end('Não encontrado');
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log('O Gravador Vertical já está rodando.');
    if (OPEN) openBrowser();
    setTimeout(() => process.exit(0), 1000);
  } else {
    console.error('Erro ao iniciar:', err.message);
    process.exit(1);
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  Gravador Vertical rodando em ' + APP_URL);
  console.log('  Pode minimizar esta janela. Feche-a para encerrar.');
  console.log('  Dica: instale o app pelo botão "Instalar app" e ele passa a abrir sem esta janela.');
  console.log('');
  if (OPEN) openBrowser();
});

// Abre no Chrome; se não houver, no Edge (que vem com o Windows).
function openBrowser() {
  const env = process.env;
  const candidates = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  const chrome = candidates.find((p) => fs.existsSync(p));
  if (chrome) {
    spawn(chrome, ['--new-window', APP_URL], { detached: true, stdio: 'ignore' }).unref();
  } else {
    exec(`start "" msedge "${APP_URL}"`);
  }
}
