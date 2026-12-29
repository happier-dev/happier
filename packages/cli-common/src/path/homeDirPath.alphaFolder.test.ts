import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { readHappierHomeDirOverride } from './homeDirPath.js';

let home: string;
let folder: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-alpha-folder-'));
  folder = join(home, 'my-happier');
  mkdirSync(folder);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const read = (ring: 'alpha' | 'stable') => readHappierHomeDirOverride({ HOME: home, USERPROFILE: home, HAPPIER_HOME_DIR: folder }, ring);

// 0.2's installer writes a folder of the person's own choice into the shell for every program started there.
it('keeps the alpha out of a data folder 0.2 is signed in from', () => {
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({ schemaVersion: 6, machineIdByServerId: { cloud: 'machine-1' } }, null, 2));
  expect(read('alpha')).toBe('');
  expect(read('stable')).toBe(folder);
});

it.each(['cli', 'cli-preview', 'cli-dev'])('keeps the alpha out of a folder another channel is installed in (%s)', (root) => {
  mkdirSync(join(folder, root, 'current'), { recursive: true });
  expect(read('alpha')).toBe('');
});

it('uses a chosen folder that is new, empty or already the alpha\'s own', () => {
  expect(read('alpha')).toBe(folder);
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({ schemaVersion: 6, activeServerId: 'home' }));
  mkdirSync(join(folder, 'cli-alpha', 'current'), { recursive: true });
  expect(read('alpha')).toBe(folder);
  rmSync(folder, { recursive: true });
  expect(read('alpha')).toBe(folder);
});
