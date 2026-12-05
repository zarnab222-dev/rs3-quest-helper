import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const modulePath = import.meta.url.startsWith('file:') ? fileURLToPath(import.meta.url) : null;
const defaultRoot = modulePath ? path.dirname(path.dirname(modulePath)) : process.cwd();

async function boot(root, tempRoot) {
  const { createServer } = await import(pathToFileURL(path.join(root, 'server/index.mjs')).href);
  const dataDir = await mkdtemp(path.join(tempRoot, 'quest-preflight-'));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  let server;
  try {
    server = createServer({ port: 0, dataDir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: controller.signal });
    const url = 'http://127.0.0.1:' + server.address().port;
    async function request(route, method = 'GET', value) {
      const response = await fetch(url + route, {
        method, body: JSON.stringify(value), signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }
      });
      if (!response.ok) throw Error(method + ' ' + route + ' returned ' + response.status);
      return response;
    }
    const health = await (await request('/api/health')).json();
    if (!health.ok || !health.companion) throw Error('companion health check failed');
    const state = { version: 2, notes: { preflight: 'roundtrip' } };
    await (await request('/api/state', 'PUT', state)).json();
    if (!isDeepStrictEqual(await (await request('/api/state')).json(), state)) throw Error('state roundtrip failed');

    const events = await request('/api/events');
    const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    await (await request('/api/hotkey', 'POST', { action: 'next' })).json();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw Error('event stream ended before hotkey');
      buffer += value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) {
        if (!/^event: hotkey\r?$/m.test(frame)) continue;
        const data = frame.match(/^data: (.+)$/m);
        if (data && JSON.parse(data[1]).action === 'next') return 'health, state roundtrip and hotkey broadcast passed';
      }
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
    try {
      if (server?.listening) {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  }
}

export async function runPreflight({ rootDir = defaultRoot, requireDist = false, tempRoot = tmpdir() } = {}) {
  const root = path.resolve(rootDir);
  const checks = [];
  async function check(id, severity, run) {
    try {
      checks.push({ id, severity, ok: true, detail: await run() });
    } catch (error) {
      checks.push({ id, severity, ok: false, detail: error.message });
    }
  }
  async function files(names) {
    const missing = [];
    for (const name of names) {
      const entry = await stat(path.join(root, name)).catch(error => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      if (!entry?.isFile()) missing.push(name);
    }
    if (missing.length) throw Error('missing ' + missing.join(', '));
    return names.length + ' files present';
  }
  await check('node-version', 'critical', () => {
    if (parseInt(process.versions.node, 10) < 20) throw Error('requires node 20 or newer, found ' + process.version);
    return 'node ' + process.version;
  });
  await check('alt1-manifest', 'critical', async () => {
    const manifest = JSON.parse(await readFile(path.join(root, 'appconfig.json'), 'utf8'));
    for (const key of ['appUrl', 'configUrl', 'iconUrl']) {
      if (typeof manifest?.[key] !== 'string' || !manifest[key].trim()) throw Error('missing ' + key);
    }
    const perms = Array.isArray(manifest.permissions) ? manifest.permissions : String(manifest.permissions).split(/\s*,\s*/);
    for (const perm of ['pixel', 'overlay']) if (!perms.includes(perm)) throw Error('missing permission ' + perm);
    return 'urls and permissions present';
  });
  await check('alt1-libs', 'critical', () => files(['a1lib', 'ocr', 'dialog', 'chatbox', 'font_digits'].map(n => 'libs/' + n + '.js')));
  await check('dist-build', requireDist ? 'critical' : 'warning', () => files(['dist/index.html', 'dist/appconfig.json', 'dist/libs/a1lib.js']));
  await check('companion-boot', 'critical', () => boot(root, tempRoot));
  await check('hotkey-script', 'critical', async () => {
    const file = path.join(root, 'server/hotkeys.ps1');
    const source = await readFile(file, 'utf8');
    if (!source.trim()) throw Error('empty hotkey script');
    if (process.platform !== 'win32') {
      if (!/\bparam\s*\(/i.test(source) || !source.includes('RegisterHotKey')) throw Error('hotkey script incomplete');
      return 'structure checked';
    }
    const command = '$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:QUEST_PREFLIGHT_SCRIPT,[ref]$null,[ref]$e); if ($e.Count) { Write-Output $e[0].Message; exit 1 }';
    try {
      await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
        { windowsHide: true, timeout: 10000, env: { ...process.env, QUEST_PREFLIGHT_SCRIPT: file } });
    } catch (error) { throw Error(error.stdout?.trim() || error.message); }
    return 'powershell syntax passed';
  });
  await check('tts-config', 'info', () => process.env.GEMINI_API_KEY ? 'gemini flash tts configured' : 'web speech api fallback');
  return { ok: checks.every(c => c.ok || c.severity !== 'critical'), checks };
}

function isEntryPoint() {
  try { return realpathSync(process.argv[1]) === realpathSync(modulePath); }
  catch { return false; }
}

if (isEntryPoint()) {
  const result = await runPreflight();
  for (const c of result.checks) {
    const status = c.severity === 'info' ? 'info' : c.ok ? 'pass' : c.severity === 'warning' ? 'warn' : 'fail';
    console.log(status.padEnd(6) + c.id.padEnd(17) + c.detail.replace(/\s+/g, ' '));
  }
  process.exitCode = result.ok ? 0 : 1;
}
