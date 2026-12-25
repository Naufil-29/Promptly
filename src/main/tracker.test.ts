import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectFromTitle } from './tracker.js';
import type { ProjectDir } from '../adapters/claude.js';

function project(name: string, lastActive = 1): ProjectDir {
  return { dir: `C:\\Users\\me\\.claude\\projects\\${name}`, name, lastActive };
}

const projects = [
  project('c--Users-me-Desktop-code-SearcheR'),
  project('c--Users-me-work-my-app', 5),
  project('c--Users-me-old-my-app', 2),
  project('c--Users-me-Desktop-code'),
];

test('VS Code title → project', () => {
  const found = projectFromTitle('main.ts - SearcheR - Visual Studio Code', projects);
  assert.equal(found?.name, 'c--Users-me-Desktop-code-SearcheR');
});

test('unsaved-changes marker is ignored', () => {
  const found = projectFromTitle('● main.ts - SearcheR - Visual Studio Code', projects);
  assert.equal(found?.name, 'c--Users-me-Desktop-code-SearcheR');
});

test('folder names with dashes work', () => {
  const found = projectFromTitle('index.ts - my-app - Cursor', projects);
  assert.ok(found?.name.endsWith('my-app'));
});

test('same name in two places → the most recently active one', () => {
  const found = projectFromTitle('index.ts - my-app - Visual Studio Code', projects);
  assert.equal(found?.name, 'c--Users-me-work-my-app');
});

test('a terminal showing a full path', () => {
  const found = projectFromTitle('C:\\Users\\me\\Desktop\\code\\SearcheR', projects);
  assert.equal(found?.name, 'c--Users-me-Desktop-code-SearcheR');
});

test('unrelated window → no project', () => {
  assert.equal(projectFromTitle('YouTube - Google Chrome', projects), null);
});
