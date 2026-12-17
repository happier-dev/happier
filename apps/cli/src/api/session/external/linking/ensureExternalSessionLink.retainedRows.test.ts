import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  resolveExternalSessionsSourceKey,
  resolveExternalSessionsSourceKeysForPersistedTagLookup,
  type ExternalSessionsSource,
} from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { ensureExternalSessionLink } from './ensureExternalSessionLink';
import { resolveExternalSessionTagLookupCandidates } from './externalSessionTagLookupCandidates';

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

const MACHINE_ID = 'machine-1';
const source = { kind: 'codexHome', home: 'user' } as const satisfies ExternalSessionsSource;

/** The Codex Agent as the link entry's callers resolve it: its link identity, current identity and declared source keys. */
const codexAgent: Parameters<typeof ensureExternalSessionLink>[1] = {
  resolveExternalSessionProviderOps: async () => ({
    resolveLinkIdentity: async ({ remoteSessionId, source: linked }) => ({ remoteSessionId, source: linked }),
  }),
  resolveCurrentAgent: async () => ({ identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, sourceKinds: ['codexHome'] }),
  resolveSourceKeyOwner: async (_agentId, candidate) => ({
    sourceKey: resolveExternalSessionsSourceKey(candidate),
    resolveSourceKey: resolveExternalSessionsSourceKey,
    resolvePersistedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup,
  }),
};

/** A Session already linked to one Codex conversation, with the link identity only in its encrypted metadata. */
function linkedConversation(remoteSessionId: string) {
  const tag = resolveExternalSessionTagLookupCandidates({ machineId: MACHINE_ID, agentId: 'codex', remoteSessionId, source,
    releasedPersistedSource: source, sourceKey: resolveExternalSessionsSourceKey(source),
    releasedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup(source) })[0].tag;
  const metadata = { tag, machineId: MACHINE_ID, flavor: 'codex', externalSessionV1: { v: 1, agentId: 'codex', machineId: MACHINE_ID,
    remoteSessionId, source, linkedAtMs: 123, linkData: { source }, qualifiedIdentity: { v: 1,
      agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, source: { kind: 'codexHome', contractVersion: 1 } } } };
  return { remoteSessionId, tag, metadata };
}

/**
 * Linking a Codex conversation again on a Machine paired after two recovery-key replacements, through the link entry. The
 * Home's tag index holds no row for the conversation (the row predates the identity index), so the link scans the
 * Account. Rows are sealed by the real writers and served by the Account's Home over HTTP; the Home commits creations.
 */
async function linkOnReplacedAccount(dir: string) {
  const machine = await pairReplacedRecoveryMachine({ dir, homeId: 'srv_12345678901234567890123456789017',
    accountId: 'rotated-link-owner', patchEnv: values => env.patch(values) });
  onTestFinished(async () => { await machine.home.close(); });
  machine.home.state.creation = 'commit';
  /** One link operation: its result and the history reads it made. */
  const link = async (remoteSessionId: string) => {
    const before = machine.home.state.historyReads;
    const result = await ensureExternalSessionLink({ credentials: machine.credentials, machineId: MACHINE_ID, agentId: 'codex',
      remoteSessionId, source, nowMs: () => 123 }, codexAgent);
    return { result, historyReads: machine.home.state.historyReads - before };
  };
  return { machine, link };
}

describe('linking an external session on an Account whose recovery key was replaced', () => {
  it('finds the Session written before the replacement with one history read instead of creating another', async () => {
    await withTempDir('rotated-link-', async dir => {
      const { machine, link } = await linkOnReplacedAccount(dir);
      const retained = linkedConversation('thread-retained');
      const current = linkedConversation('thread-current');
      await machine.store({ id: 'current', writer: 'current', metadata: current.metadata });
      await machine.store({ id: 'retained', writer: 'retained', metadata: retained.metadata });

      await expect(link(retained.remoteSessionId)).resolves.toEqual({
        result: { sessionId: 'retained', created: false, tag: retained.tag }, historyReads: 1 });
      expect(machine.home.state.createdSessions).toEqual([]);
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });

  it('reads no history when current custody opens every row', async () => {
    await withTempDir('rotated-link-', async dir => {
      const { machine, link } = await linkOnReplacedAccount(dir);
      const current = linkedConversation('thread-current');
      await machine.store({ id: 'current', writer: 'current', metadata: current.metadata });

      expect(await link(current.remoteSessionId)).toEqual({
        result: { sessionId: 'current', created: false, tag: current.tag }, historyReads: 0 });
      expect(machine.home.state.createdSessions).toEqual([]);
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });
});
