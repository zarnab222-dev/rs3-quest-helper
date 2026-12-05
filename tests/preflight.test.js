// @vitest-environment node
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runPreflight } from '../server/preflight.mjs';

const rootDir = process.cwd();
const exec = promisify(execFile);
let scratch;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(rootDir, '.doctor-test-'));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

it('checks the real repo and removes the temporary companion state', async () => {
  const result = await runPreflight({ rootDir, tempRoot: scratch });
  expect(result.ok, JSON.stringify(result.checks)).toBe(true);
  expect(result.checks.map(c => c.id)).toEqual([
    'node-version', 'alt1-manifest', 'alt1-libs', 'dist-build', 'companion-boot', 'hotkey-script', 'tts-config'
  ]);
  expect(result.checks.find(c => c.id === 'companion-boot')).toMatchObject({ ok: true });
  expect(result.checks.find(c => c.id === 'tts-config')).toMatchObject({ ok: true, severity: 'info' });
  expect(await readdir(scratch)).toEqual([]);
}, 20000);

it('reports broken installations and promotes a missing required build to critical', async () => {
  for (const requireDist of [false, true]) {
    const { ok, checks } = await runPreflight({ rootDir: scratch, tempRoot: scratch, requireDist });
    expect(ok).toBe(false);
    for (const id of ['alt1-manifest', 'alt1-libs']) {
      expect(checks.find(c => c.id === id)).toMatchObject({ ok: false, severity: 'critical' });
    }
    expect(checks.find(c => c.id === 'dist-build')).toMatchObject({ ok: false, severity: requireDist ? 'critical' : 'warning' });
    expect(checks.find(c => c.id === 'tts-config').ok).toBe(true);
  }
  expect(await readdir(scratch)).toEqual([]);
});

it('exits naturally after the CLI probe and leaves its temp directory empty', async () => {
  const { stdout } = await exec(process.execPath, ['server/preflight.mjs'], {
    cwd: rootDir, env: { ...process.env, TMP: scratch, TEMP: scratch, TMPDIR: scratch },
    timeout: 15000, windowsHide: true
  });
  expect(stdout).toMatch(/^pass\s+companion-boot/m);
  expect(await readdir(scratch)).toEqual([]);
}, 20000);
