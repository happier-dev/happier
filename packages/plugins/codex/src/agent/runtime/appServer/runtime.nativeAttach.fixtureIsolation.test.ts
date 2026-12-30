import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Exercise the import order used by suites that load the native runtime first.
import './native.js';
import { withCodexNativeAttachFixture } from './runtime.nativeAttach.test-support.js';

it('acquires the native startup lock in the fixture directory', async () => {
  const launchesWithPrivateLock: boolean[] = [];
  let fixtureDirectory: string;
  await withCodexNativeAttachFixture(async ({ directory, openConfiguredSession, requests }) => {
    fixtureDirectory = directory;
    await openConfiguredSession();
    expect(requests.some(({ method }) => method === 'thread/start')).toBe(true);
  }, {
    observer: {
      recordAppServerRequest() {},
      recordLaunch() {
        launchesWithPrivateLock.push(existsSync(join(fixtureDirectory, '.happier-codex-native-startup.lock')));
      },
    },
  });
  expect(launchesWithPrivateLock).toContain(true);
});

it('keeps the host temporary directory usable when fixtures finish out of order', async () => {
  const firstEntered = Promise.withResolvers<void>();
  const finishFirst = Promise.withResolvers<void>();
  const secondEntered = Promise.withResolvers<void>();
  const finishSecond = Promise.withResolvers<void>();
  const first = withCodexNativeAttachFixture(async () => {
    firstEntered.resolve();
    await finishFirst.promise;
  });
  let second: Promise<void> | undefined;
  try {
    await Promise.race([firstEntered.promise, first]);
    second = withCodexNativeAttachFixture(async () => {
      secondEntered.resolve();
      await finishSecond.promise;
    });
    await Promise.race([secondEntered.promise, second]);
    finishFirst.resolve();
    await first;
  } finally {
    finishFirst.resolve();
    finishSecond.resolve();
    await Promise.all([first, second]);
  }
  const nextDirectory = await mkdtemp(join(tmpdir(), 'codex-fixture-next-'));
  await rm(nextDirectory, { recursive: true, force: true });
});
