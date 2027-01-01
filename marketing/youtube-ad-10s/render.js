'use strict';
/* Renders ad.html + soundtrack.js to an MP4.
     node marketing/youtube-ad-10s/render.js                 the full video
     node marketing/youtube-ad-10s/render.js --stills DIR 0 1.5 5   PNG stills
   Uses installed Chrome (or CHROME_PATH) and the project's ffmpeg-static. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const ffmpeg = process.env.FFMPEG_PATH || require('ffmpeg-static');
const { soundtrack } = require('./soundtrack');

const WORKERS = 4, FPS = 60, W = 1920, H = 1080;
const OUT = path.join(__dirname, 'getxmatch-youtube-ad-10s.mp4');
const CHROME = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

async function openPage(tmp, n = 0) {
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'chrome' + n)}`,
    '--no-first-run', '--hide-scrollbars', '--force-color-profile=srgb', '--mute-audio', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    chrome.stderr.on('data', (d) => { log += d; const m = log.match(/ws:\/\/\S+/); if (m) resolve(m[0]); });
    chrome.on('exit', () => reject(new Error('Chrome did not start: ' + log)));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data), w = waiting.get(m.id);
    if (w) { waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await page('Page.navigate', { url: pathToFileURL(path.join(__dirname, 'ad.html')).href + '#render' });
  for (;;) {
    const r = await page('Runtime.evaluate', { expression: 'typeof window.seek' });
    if (r.result.value === 'function') break;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  return {
    async shot(t) {
      const r = await page('Runtime.evaluate', { expression: `window.seek(${t})` });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception.description);
      const { data } = await page('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
      return Buffer.from(data, 'base64');
    },
    async close() {
      const gone = new Promise((ok) => chrome.on('exit', ok));
      await send('Browser.close').catch(() => {}); await gone;
    },
  };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'getxmatch-ad-'));
  const stills = process.argv[2] === '--stills';
  const pages = await Promise.all(Array.from({ length: stills ? 1 : WORKERS }, (_, n) => openPage(tmp, n)));
  const page = pages[0];
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--stills') {
      for (const t of args.slice(2)) fs.writeFileSync(path.join(args[1], `still-${Number(t).toFixed(2)}.png`), await page.shot(Number(t)));
      return;
    }
    const wav = path.join(tmp, 'music.wav');
    fs.writeFileSync(wav, soundtrack());
    const enc = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-', '-i', wav,
      '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '15', '-profile:v', 'high',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', '320k', '-t', '10', '-movflags', '+faststart', OUT],
    { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((resolve, reject) => enc.on('exit', (c) => (c ? reject(new Error('ffmpeg exited with ' + c)) : resolve())));
    for (let f = 0; f < FPS * 10; f += WORKERS) {
      const shots = await Promise.all(pages.map((p, n) => p.shot((f + n) / FPS)));
      for (const png of shots) if (!enc.stdin.write(png)) await new Promise((ok) => enc.stdin.once('drain', ok));
      if (f % 120 === 0) console.log(`frame ${f} / ${FPS * 10}`);
    }
    enc.stdin.end();
    await done;
    console.log('Wrote ' + OUT);
  } finally {
    await Promise.all(pages.map((p) => p.close()));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
