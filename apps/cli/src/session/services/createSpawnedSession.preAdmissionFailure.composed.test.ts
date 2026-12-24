import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionTurnMutationV1Schema, type SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { SPAWN_SESSION_ERROR_CODES, SPAWN_SESSION_ERROR_DETAIL_KINDS, type ConnectedServiceUxDiagnosticSpawnErrorDetail } from '@happier-dev/protocol/spawnSession';

import { reloadConfiguration } from '@/configuration';
import { createAccountEncryptionCurrentnessFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createSpawnedSession } from './createSpawnedSession';

afterEach(() => { vi.unstubAllEnvs(); reloadConfiguration(); resetServerFeaturesClientForTests(); });

describe('committed Session pre-admission failure', () => {
  it.each(['pool', 'diagnostic', 'quota', 'signed-out Crew member', 'signed-out Crew member born on its Machine', 'signed-out start'] as const)('persists the %s refusal as a readable startup issue', async variant => {
    const home = await mkdtemp(join(tmpdir(), 'happier-pre-admission-refusal-'));
    const sessionId = 'c1234567890123456789012345';
    const credentials = { token: 'fixture-token', encryption: null } as const;
    const currentness = createAccountEncryptionCurrentnessFixture();
    const fields = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
      storedContentMode: 'plain', metadata: { path: home, host: 'fixture-host', flavor: 'codex' }, agentState: null });
    const row = createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(sessionId),
      encryptionMode: 'plain', share: null, active: false, archivedAt: null,
      metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
      ownerMetadata: fields.ownerMetadata, dataEncryptionKey: null });
    const mutations: SessionTurnMutationV1[] = [];
    const unknownRequests: string[] = [];
    const waitingInputs: unknown[] = [];
    let archived = false;
    const http = createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json');
      const path = request.url?.split('?')[0] ?? '';
      const send = (value: unknown) => response.end(JSON.stringify(value));
      if (path === '/v1/features') return send({ features: {}, capabilities: { encryption: {
        storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain',
      } } });
      if (path === '/v1/account/profile') return send({ id: 'fixture-account' });
      if (path === '/v1/account/encryption/currentness') return send(currentness);
      if (path.startsWith('/v1/access-keys/')) return send({ accessKey: 'fixture-existing-binding' });
      if (path === '/v2/sessions/lookup-by-tags') return send({ sessions: [] });
      if (path === '/v1/sessions' && request.method === 'POST') return send({ session: row, created: true });
      if (path === `/v1/sessions/${sessionId}/turns/mutations`) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const mutation = SessionTurnMutationV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        mutations.push(mutation);
        return send({ ok: true, receipt: { v: mutation.v, sessionId, mutationId: mutation.mutationId,
          action: mutation.action, ...('turnId' in mutation ? { turnId: mutation.turnId } : {}),
          observedAt: mutation.observedAt, appliedAt: mutation.observedAt, decision: 'applied' } });
      }
      if (path === `/v2/sessions/${sessionId}`) return send({ session: row });
      if (path === `/v2/sessions/${sessionId}/pending` && request.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const pending = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        waitingInputs.push(pending);
        return send({ didWrite: true, pendingVersion: 1, pendingCount: 1, item: { localId: pending.localId, status: 'queued' } });
      }
      if (path.endsWith('/archive')) { archived = true; return send({ archivedAt: 1 }); }
      unknownRequests.push(`${request.method} ${path}`);
      response.statusCode = 404;
      return send({ error: 'not_found' });
    });
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture HTTP endpoint');
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_SERVER_URL', `http://127.0.0.1:${address.port}`);
    reloadConfiguration();
    resetServerFeaturesClientForTests();
    const bornOnMachine = variant === 'signed-out Crew member born on its Machine';
    const crewMember = bornOnMachine || variant === 'signed-out Crew member';
    const signedOut = crewMember || variant === 'signed-out start';
    const code = signedOut ? SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT : variant === 'quota' ? 'usage_limit' : variant === 'pool' ? 'no_eligible_member' : 'no_eligible_group_member';
    try {
      await expect(createSpawnedSession({ credentials, directory: home, machineId: 'fixture-machine',
        accountEncryptionCurrentness: currentness, accountSettings: {},
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'refused' }),
        ...(bornOnMachine ? {} : { beforeLaunch: async () => {} }),
        initialInput: { text: 'First task' },
        buildInitialInputHandoff: () => ({ inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli') }),
        ...(crewMember ? { initialSessionRolesV1: { overrides: {}, sessionRoles: {}, notes: '',
          startedCrewRow: { rowId: 'writer', title: 'Writer', job: 'Write' } } } : {}),
        directTransport: {
          spawn: async () => signedOut ? { type: 'error', errorCode: code, errorMessage: 'PRIVATE_ADAPTER_PROSE', agentId: 'codex',
            ...(bornOnMachine ? { sessionId } : {}) } : ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'PRIVATE_ADAPTER_PROSE', errorDetail: variant === 'quota'
              ? { kind: 'launch_error', code, message: 'PRIVATE_ADAPTER_PROSE',
                failureCause: { code: 'usage_limit', phase: 'client_start', failureReason: 'usage_limit' },
                connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [{ profileId: 'primary', reason: 'quota_exhausted' }] } }
              : variant === 'pool'
              ? { kind: 'launch_error', code, message: 'PRIVATE_ADAPTER_PROSE',
                connectedAccountPool: { serviceId: 'openai-codex', excluded: [] } }
              : { kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_UX_DIAGNOSTIC, uxDiagnostic: {
                code: 'no_eligible_group_member', failurePhase: 'materialization', source: 'spawn_resume', retryable: false, suggestedActions: [],
              } } satisfies ConnectedServiceUxDiagnosticSpawnErrorDetail }),
          resolveSpawnSessionByNonce: async () => { throw new Error('A definite refusal is already settled'); },
        },
      })).rejects.toMatchObject({ code });
      expect(unknownRequests).toEqual([]);
      // Its first message waits with it.
      expect(waitingInputs).toHaveLength(crewMember ? 1 : 0);
      // The Machine that committed the row also settles its refused turn.
      if (bornOnMachine) return;
      // No input was accepted, so the host owns this turn.
      expect(mutations).toContainEqual(expect.objectContaining({ action: 'begin', initiator: 'host' }));
      const failed = mutations.find(mutation => mutation.action === 'fail');
      expect(failed).toMatchObject({ action: 'fail', issue: signedOut ? { code: 'provider_endpoint_auth_required', agentId: 'codex' } : { code } });
      // A Crew member waits on its row until its Agent is signed in.
      expect(archived).toBe(variant !== 'signed-out Crew member');
      if (!failed || failed.action !== 'fail') throw new Error('Missing persisted failure');
      if (variant !== 'quota' && !signedOut) expect(readSessionStartupFailurePreview(failed.issue.code)).not.toBeNull();
      expect(failed.issue.failureCause?.phase).toBe(signedOut ? 'authentication' : 'client_start');
      expect(JSON.stringify(mutations)).not.toContain('PRIVATE_ADAPTER_PROSE');
    } finally {
      await new Promise<void>((resolve, reject) => http.close(error => error ? reject(error) : resolve()));
      await rm(home, { recursive: true, force: true });
    }
  });
});
