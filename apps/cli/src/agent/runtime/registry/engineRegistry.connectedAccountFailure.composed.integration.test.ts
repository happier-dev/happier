import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';

import { findCatalogEntry } from '@/agent/catalog/registry';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';

import {
  createClaudeConnectedAccountNativeAuthCodec,
  createClaudeConnectedServiceRuntimeAuthAdapter,
} from '../../../../../../packages/plugins/claude/src/agent/auth/services/runtime/failure';
import { startModelSourcePoolAppSession } from './engineRegistry.modelSourcePool.test-support';

it('stores Claude’s applied pool member after an in-place credential switch', async () => {
  const serviceId = 'happier.agent.claude/claude-subscription';
  const groupId = 'subscription-pool';
  const codec = createClaudeConnectedAccountNativeAuthCodec();
  const prepare = (profileId: string, generation: number) => ({
    selection: { kind: 'group' as const, serviceId, groupId, activeProfileId: profileId, profileId, generation,
      credentialRevision: 'csr_abcdefghijklmnopqrstuv' },
    credential: buildConnectedServiceCredentialRecord({
      now: 1, serviceId: 'claude-subscription', profileId, kind: 'oauth',
      oauth: { accessToken: `token-${profileId}`, refreshToken: `refresh-${profileId}`, idToken: null,
        scope: 'user:inference user:profile user:sessions:claude_code', tokenType: 'Bearer',
        providerAccountId: `provider-${profileId}`, providerEmail: null },
    }),
  });
  const primary = prepare('primary', 1);
  let files = codec.materialize(primary).files;
  const session = await startModelSourcePoolAppSession({
    agent: 'claude', sessionId: 'claude-auth-switch', cwd: '/tmp/claude-auth-switch',
    model: { agentTargetKey: 'claude', providerConnectionId: null, modelId: 'default' },
    catalogEntry: findCatalogEntry('claude'),
    environment: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
      { ...primary.selection, fallbackProfileId: 'primary' },
    ]) },
    claudeNativeHome: {
      // The SDK process and native file I/O are the two fixture boundaries.
      readFiles: async ids => Object.fromEntries(ids.flatMap(id => files[id] ? [[id, files[id]]] : [])),
    },
    readFailureEvidence: async () => ({ denial: null }),
    notifyTurnLifecycle: vi.fn(async () => ({ ok: true })),
  });

  try {
    await session.prompt({ text: 'First request', localId: 'first-input' });
    await session.answerTurn();
    expect(session.countClaudeSpawns()).toBe(1);

    const backup = prepare('backup', 2);
    const applied = await createClaudeConnectedServiceRuntimeAuthAdapter().hotApply({
      target: { agentId: 'claude' }, selection: backup.selection,
      materializeNativeAuth: async () => {
        files = codec.materialize({ ...backup, files }).files;
        return codec.inspect({ ...backup, files });
      },
    });
    expect(applied).toMatchObject({ applied: true });
    await session.prompt({ text: 'Request after the switch', localId: 'second-input' });
    const issue = await session.refuse({ status: 401, body: 'Invalid credential', resetAtMs: null });
    expect(session.countClaudeSpawns()).toBe(1);
    expect(issue).toMatchObject({
      source: 'auth_error', failureCause: { failureReason: 'authentication_required', httpStatus: 401 },
      usageLimit: { connectedService: { serviceId, groupId, profileId: 'backup' } },
    });
  } finally {
    await session.dispose();
  }
});
