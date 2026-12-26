import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasLegacyHook, hasNode, installHook, isHookInstalled, uninstallHook } from '../../src/main/hook-installer.js';

const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'promptly-hook-'));

test('Node.js is detected (it runs these tests)', async () => {
  assert.equal(await hasNode(), true);
});

test('settings with an unexpected "hooks" format are refused and left untouched', async () => {
  const dir = temp();
  const source = path.join(dir, 'hook.cjs');
  fs.writeFileSync(source, '// hook');
  for (const original of ['{"hooks": []}', '{"hooks": {"UserPromptSubmit": "oops"}}', '{ broken json']) {
    const settingsPath = path.join(dir, 'settings.json');
    fs.writeFileSync(settingsPath, original);
    await assert.rejects(installHook(source, settingsPath, false));
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), original);
  }
  fs.rmSync(dir, { recursive: true });
});

test('install keeps other settings and hooks; uninstall removes only ours', async () => {
  const dir = temp();
  const source = path.join(dir, 'hook.cjs');
  fs.writeFileSync(source, '// hook');
  const settingsPath = path.join(dir, 'settings.json');
  const theirs = { type: 'command', command: 'echo mine' };
  fs.writeFileSync(settingsPath, JSON.stringify({ model: 'x', hooks: { UserPromptSubmit: [{ hooks: [theirs] }, null] } }));

  await installHook(source, settingsPath, false);
  assert.equal(await isHookInstalled(settingsPath), true);
  await installHook(source, settingsPath, false); // twice: still only one copy
  const installed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(installed.model, 'x');
  assert.equal(JSON.stringify(installed).split('claude-hook.cjs').length - 1, 2); // one per event

  await uninstallHook(settingsPath);
  const after = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(await isHookInstalled(settingsPath), false);
  assert.deepEqual(after.hooks.UserPromptSubmit[0].hooks, [theirs]);
  fs.rmSync(dir, { recursive: true });
});

test('a hook from the old name (SearcheR) is replaced by install and removed by uninstall', async () => {
  const dir = temp();
  const source = path.join(dir, 'hook.cjs');
  fs.writeFileSync(source, '// hook');
  const settingsPath = path.join(dir, 'settings.json');
  const old = { hooks: [{ type: 'command', command: 'node "C:/Users/me/.searcher/claude-hook.cjs"' }] };
  const write = (): void => fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { UserPromptSubmit: [old], SessionStart: [old] } }));

  write();
  assert.equal(await hasLegacyHook(settingsPath), true);
  assert.equal(await isHookInstalled(settingsPath), false); // the old one doesn't count as connected

  await installHook(source, settingsPath, false);
  const text = fs.readFileSync(settingsPath, 'utf8');
  assert.equal(await isHookInstalled(settingsPath), true);
  assert.equal(await hasLegacyHook(settingsPath), false);
  assert.ok(!text.includes('.searcher'));

  write();
  await uninstallHook(settingsPath);
  assert.equal(fs.readFileSync(settingsPath, 'utf8').trim(), '{}');
  fs.rmSync(dir, { recursive: true });
});
