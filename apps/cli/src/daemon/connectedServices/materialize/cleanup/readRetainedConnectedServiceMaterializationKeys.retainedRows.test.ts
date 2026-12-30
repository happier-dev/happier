import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { readRetainedConnectedServiceMaterializationKeys } from './readRetainedConnectedServiceMaterializationKeys';

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

/**
 * The connected-service home retention read on a Machine paired again after two recovery-key replacements. Rows are
 * sealed by the real writers and served by the Account's Home over HTTP (list pages, read-batch, currentness, history).
 */
async function retentionOnReplacedAccount(dir: string) {
  const machine = await pairReplacedRecoveryMachine({ dir, homeId: 'srv_12345678901234567890123456789018',
    accountId: 'rotated-retention-owner', patchEnv: values => env.patch(values) });
  onTestFinished(async () => { await machine.home.close(); });
  const metadata = (homeKey: string) => ({ path: '/host/project', host: 'fixture-host', machineId: 'machine-1', flavor: 'codex',
    summary: { text: homeKey, updatedAt: 5 },
    connectedServiceMaterializationIdentityV1: { v: 1, id: homeKey, createdAt: 1_000 } });
  /** One retention read: the keys it retained and the history reads it made. */
  const read = async () => {
    const before = machine.home.state.historyReads;
    const keys = await readRetainedConnectedServiceMaterializationKeys({ credentials: machine.credentials,
      getAccountEncryptionCurrentness: machine.readCurrentness });
    return { keys: [...keys].sort(), historyReads: machine.home.state.historyReads - before };
  };
  return { machine, metadata, read };
}

describe('connected-service home retention on an Account whose recovery key was replaced', () => {
  it('retains the homes of Sessions written before the replacement with one history read', async () => {
    await withTempDir('rotated-retention-', async dir => {
      const { machine, metadata, read } = await retentionOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('current-home') });
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('retained-home') });
      await machine.store({ id: 'retained-archived', writer: 'retained', metadata: metadata('archived-home'), archivedAt: 7 });

      // Both buckets share the read's one lease.
      await expect(read()).resolves.toEqual({ keys: ['archived-home', 'current-home', 'retained-home'], historyReads: 1 });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });

  it('retains the owner home on a page hydrated with a direct share', async () => {
    await withTempDir('rotated-retention-', async dir => {
      const { machine, metadata, read } = await retentionOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('current-home') });
      await machine.store({ id: 'shared', writer: 'current', metadata: metadata('other-home') });
      const shared = machine.home.state.sessions.get('shared');
      if (!shared) throw new Error('Expected the shared Session fixture');
      const { ownerMetadata: _ownerMetadata, ...recipient } = shared;
      const response = V2SessionByIdResponseSchema.parse({ session: {
        ...recipient,
        share: { accessLevel: 'edit', canApprovePermissions: false },
        agentState: null,
        effectiveAccess: {
          v: 1,
          level: 'edit',
          sources: [{ kind: 'direct', shareId: 'share-1' }],
          capabilities: projectSessionAccessCapabilitiesV1({
            owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }],
          }),
        },
      } });
      machine.home.state.sessions.set('shared', response.session);

      // The Home serves compact rows first. The reader opens the owner row from read-batch on the same page.
      await expect(read()).resolves.toEqual({ keys: ['current-home'], historyReads: 0 });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });

  it('reads no history when current custody opens every row', async () => {
    await withTempDir('rotated-retention-', async dir => {
      const { machine, metadata, read } = await retentionOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('current-home') });

      expect(await read()).toEqual({ keys: ['current-home'], historyReads: 0 });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });
});
