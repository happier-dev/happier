import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ensureLocalFirstPartyComponentCommand } from '../systemTasks/executors/happierJsonExecutor.js';
import { desktopInstallationsShareInstallHome, readDesktopInstallations } from './desktopInstallations.js';

describe('Desktop installation home identity', () => {
  it('groups Windows install homes across case and separator spelling while keeping sibling homes distinct', () => {
    const first = { happyHomeDir: 'C:\\Users\\Alice\\one', firstPartyInstallHome: 'C:\\Users\\Alice\\Programs\\' };
    expect(desktopInstallationsShareInstallHome(first, {
      happyHomeDir: 'C:/Users/Alice/two', firstPartyInstallHome: 'c:/users/alice/Programs',
    })).toBe(true);
    expect(desktopInstallationsShareInstallHome(first, {
      happyHomeDir: 'C:/Users/Alice/two', firstPartyInstallHome: 'c:/users/alice/Programs2',
    })).toBe(false);
  });
});

it('records the alpha Desktop CLI home alongside a stable installation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'happier-alpha-desktop-installations-'));
  const stable = join(home, '.happier');
  const alpha = join(home, '.happier-alpha');
  const context = { bundleId: 'dev.happier.app.alpha', stateDir: join(home, 'desktop-state') };
  try {
    await mkdir(stable);
    await writeFile(join(stable, 'stable-fixture'), 'stable');
    const processEnv = {
      HOME: home,
      USERPROFILE: home,
      HAPPIER_DESKTOP_BUNDLE_ID: context.bundleId,
      HAPPIER_DESKTOP_STATE_DIR: context.stateDir,
      HAPPIER_BOOTSTRAP_CLI_PATH: process.execPath,
    };
    const cliPath = await ensureLocalFirstPartyComponentCommand({
      componentId: 'happier-cli', processEnv, releaseRing: 'alpha',
    });
    await expect(readDesktopInstallations(context)).resolves.toEqual([
      { happyHomeDir: alpha, firstPartyInstallHome: alpha, cliPath },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
