import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsStats = vi.hoisted(() => ({
  readFilePaths: [] as string[],
  chmodPaths: [] as string[],
  decodeCount: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (path: Parameters<typeof actual.readFile>[0], options?: Parameters<typeof actual.readFile>[1]) => {
      fsStats.readFilePaths.push(String(path));
      return actual.readFile(path, options as never);
    }),
    chmod: vi.fn(async (path: Parameters<typeof actual.chmod>[0], mode: Parameters<typeof actual.chmod>[1]) => {
      fsStats.chmodPaths.push(String(path));
      return actual.chmod(path, mode);
    }),
  };
});

vi.mock('@happier-dev/protocol/crypto/base64', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/crypto/base64')>();
  return {
    ...actual,
    decodeBase64: vi.fn((value: string, encoding?: Parameters<typeof actual.decodeBase64>[1]) => {
      fsStats.decodeCount += 1;
      return actual.decodeBase64(value, encoding);
    }),
  };
});

describe('W3B-03: publisherProof disk & private-key decode cost contract', () => {
  const previousHomeDir = process.env.HAPPIER_HOME_DIR;

  afterEach(() => {
    if (previousHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = previousHomeDir;
    fsStats.readFilePaths.length = 0;
    fsStats.chmodPaths.length = 0;
    fsStats.decodeCount = 0;
    vi.resetModules();
  });

  it('caches unchanged installation identity & machine registration across 20 signed requests and invalidates on update', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-w3b03-publisher-cost-'));
    process.env.HAPPIER_HOME_DIR = homeDir;

    try {
      vi.resetModules();
      const { configuration, reloadConfiguration } = await import('@/configuration');
      reloadConfiguration();
      const { ensureLocalMachineId } = await import('@/daemon/machineIdentity/machineRegistrationStore');
      const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
      const { createDefaultPluginInstallationPublisherHeader } = await import('./publisherProof');

      // Seed both files on disk once before starting measurement.
      const { machineId: initialMachineId } = await ensureLocalMachineId({ accountId: 'account-1' });
      const identity = await readOrCreateInstallationIdentity();

      fsStats.readFilePaths.length = 0;
      fsStats.chmodPaths.length = 0;
      fsStats.decodeCount = 0;

      const headers: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const header = await createDefaultPluginInstallationPublisherHeader({
          method: 'POST',
          path: '/v3/automations/runs/claim',
          body: { machineId: initialMachineId, seq: i },
        });
        expect(typeof header).toBe('string');
        headers.push(header!);
      }

      const relevantReads = fsStats.readFilePaths.filter(p =>
        p === configuration.installationIdentityFile || p.endsWith('machine-registration.json'));
      const identityChmods = fsStats.chmodPaths.filter(p => p === configuration.installationIdentityFile);

      // Cold warm-up read may inspect each file at most once; the remaining 19 calls must hit memory cache.
      expect(relevantReads.length).toBeLessThanOrEqual(2);
      expect(identityChmods.length).toBe(0);
      expect(fsStats.decodeCount).toBeLessThanOrEqual(1);

      const firstDecoded = JSON.parse(Buffer.from(headers[0]!, 'base64url').toString('utf8'));
      expect(firstDecoded.proof.machineId).toBe(initialMachineId);
      expect(firstDecoded.proof.installationId).toBe(identity.installationId);

      // Mutate registration -> cache must invalidate cleanly and reflect the new machineId.
      const { machineId: rotatedMachineId } = await ensureLocalMachineId({ accountId: 'account-1', forceNew: true });
      expect(rotatedMachineId).not.toBe(initialMachineId);

      const afterRotate = await createDefaultPluginInstallationPublisherHeader({
        method: 'POST',
        path: '/v3/automations/runs/claim',
        body: { machineId: rotatedMachineId },
      });
      const rotatedDecoded = JSON.parse(Buffer.from(afterRotate!, 'base64url').toString('utf8'));
      expect(rotatedDecoded.proof.machineId).toBe(rotatedMachineId);

      // Simulate external file overwrite on identity file -> stat change invalidates cache.
      const updatedIdentity = { ...identity, installationId: '00000000-0000-4000-8000-000000000099' };
      writeFileSync(configuration.installationIdentityFile, JSON.stringify(updatedIdentity, null, 2), { mode: 0o600 });
      const afterRewrite = await createDefaultPluginInstallationPublisherHeader({
        method: 'GET',
        path: '/v3/automations/worker/assignments',
        body: null,
      });
      const rewrittenDecoded = JSON.parse(Buffer.from(afterRewrite!, 'base64url').toString('utf8'));
      expect(rewrittenDecoded.proof.installationId).toBe(updatedIdentity.installationId);
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  });
});
