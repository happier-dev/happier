import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  stattedPaths: [] as string[],
  readdirUsedWithFileTypes: false,
  targetRoot: '',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      if (state.targetRoot && String(args[0]) === state.targetRoot) {
        const opts = args[1] as { withFileTypes?: boolean } | undefined;
        if (opts?.withFileTypes === true) state.readdirUsedWithFileTypes = true;
      }
      return await (actual.readdir as (...a: unknown[]) => Promise<unknown>)(...args);
    }),
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      const target = String(args[0]);
      if (state.targetRoot && target.startsWith(state.targetRoot)) {
        state.stattedPaths.push(target);
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((r) => setTimeout(r, 15));
        state.inFlight -= 1;
      }
      return await actual.stat(...args);
    }),
  };
});

import { withCodexNativeStartupLock } from './nativeStartupLock.js';

const roots: string[] = [];
afterEach(async () => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.stattedPaths.length = 0;
  state.readdirUsedWithFileTypes = false;
  state.targetRoot = '';
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Codex nativeStartupLock isWarm probe cost contract (W88-P6 W5)', () => {
  it.runIf(process.platform === 'linux')('uses dirent filtering and stats candidate sqlite files concurrently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-codex-warm-'));
    roots.push(root);
    state.targetRoot = root;

    await writeFile(join(root, '.happier-codex-native-startup.version'), '0.117.0\n');
    // 5 empty state_*.sqlite files, 1 non-empty, plus 2 directory decoys matching the name pattern
    for (let i = 1; i <= 5; i += 1) {
      await writeFile(join(root, `state_${i}.sqlite`), '');
    }
    await writeFile(join(root, 'state_6.sqlite'), 'sqlite-content');
    await mkdir(join(root, 'state_99.sqlite'));

    let admittedDirectly = false;
    await withCodexNativeStartupLock(
      async (_overrides, admit) => {
        await admit();
        admittedDirectly = true;
        return 'ok';
      },
      undefined,
      undefined,
      {
        processEnv: {},
        versionOutput: 'codex-cli 0.117.0',
        runtimeStore: {
          codexHome: root,
          sqliteHome: root,
          sqliteHomeOverride: undefined,
        } as never,
      },
    );

    expect(admittedDirectly).toBe(true);
    expect(state.readdirUsedWithFileTypes).toBe(true);
    expect(state.stattedPaths.some((p) => p.endsWith('state_99.sqlite'))).toBe(false);
    expect(state.maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
