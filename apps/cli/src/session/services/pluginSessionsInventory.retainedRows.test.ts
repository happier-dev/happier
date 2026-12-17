import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import type { HostExternalSessionsAuthorService } from '@/session/external/privateContract';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { createPluginSessionsInventory } from './pluginSessionsInventory';

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

const unavailable = Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' });
const notUsed = async (): Promise<never> => { throw new Error('test_not_used'); };
const external = Object.freeze({
  capabilities: async () => Object.freeze({ list: unavailable, attach: unavailable, takeover: unavailable,
    transcript: unavailable, follow: unavailable }),
  list: async () => ({ items: [], nextCursor: null }),
  closeList: async () => {},
  attach: notUsed,
  readTranscript: notUsed,
  followTranscript: async () => unavailable,
  takeover: notUsed,
}) satisfies HostExternalSessionsAuthorService;

/**
 * A plugin's Session inventory on a Machine paired again after two recovery-key replacements. Rows are sealed by the
 * real writers and served by the Account's Home over HTTP (list page, read-batch, detail, currentness, history).
 */
async function inventoryOnReplacedAccount(dir: string) {
  const machine = await pairReplacedRecoveryMachine({ dir, homeId: 'srv_12345678901234567890123456789016',
    accountId: 'rotated-inventory-owner', patchEnv: values => env.patch(values) });
  onTestFinished(async () => { await machine.home.close(); });
  const sessions = createPluginSessionsInventory({
    credentials: machine.credentials,
    signal: new AbortController().signal,
    currentSessionId: null,
    sessionScopes: [{ access: ['read'] }],
    isCurrent: () => true,
    external,
    readAccountEncryptionCurrentness: machine.readCurrentness,
    executeMessageAction: notUsed,
    createHandleCapabilities: () => ({ listSystemRecords: notUsed, upsertSystemRecord: notUsed,
      readSystemRecord: notUsed, deleteSystemRecord: notUsed }),
  });
  const metadata = (title: string) => ({ path: '/host/project', host: 'fixture-host', machineId: 'machine-1',
    flavor: 'claude', summary: { text: title, updatedAt: 5 } });
  /** One inventory operation and the history reads it made. */
  const measure = async <T>(operation: () => Promise<T>) => {
    const before = machine.home.state.historyReads;
    const result = await operation();
    return { result, historyReads: machine.home.state.historyReads - before };
  };
  return { machine, sessions, metadata, measure };
}

describe('the plugin Session inventory on an Account whose recovery key was replaced', () => {
  it('opens retained rows with one history read per list or Session read', async () => {
    await withTempDir('rotated-inventory-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current title') });
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('Retained title') });

      const listed = await measure(() => sessions.list());
      expect(listed.historyReads).toBe(1);
      expect(listed.result.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'current', title: 'Current title', machineId: 'machine-1', hasAttestedContext: false }),
        expect.objectContaining({ id: 'retained', title: 'Retained title', machineId: 'machine-1', hasAttestedContext: false }),
      ]));

      // Each single Session read is its own operation with its own lease.
      const handle = await measure(() => sessions.get('retained'));
      expect(handle.historyReads).toBe(1);
      const summary = await measure(async () => await handle.result!.summary());
      expect(summary).toMatchObject({ historyReads: 1,
        result: { id: 'retained', title: 'Retained title', machineId: 'machine-1', hasAttestedContext: false } });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });

  it('reads no history for a page current custody opens', async () => {
    await withTempDir('rotated-inventory-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current title') });

      const listed = await measure(() => sessions.list());
      expect(listed).toMatchObject({ historyReads: 0,
        result: { items: [expect.objectContaining({ id: 'current', title: 'Current title', machineId: 'machine-1' })] } });
      const handle = await measure(() => sessions.get('current'));
      expect(handle.historyReads).toBe(0);
      expect(await measure(async () => await handle.result!.summary())).toMatchObject({ historyReads: 0,
        result: { id: 'current', title: 'Current title' } });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });
});
