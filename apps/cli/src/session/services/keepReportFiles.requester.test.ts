import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createAccountEncryptionCurrentnessRequestFixture, createAccountSealCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, http) };
});

it.each([
  { mode: 'plain', custody: 'owner' },
  { mode: 'e2ee', custody: 'owner' },
  { mode: 'plain', custody: 'attribution', notKept: 'permission_denied' },
  { mode: 'e2ee', custody: 'attribution', notKept: 'permission_denied' },
  { mode: 'plain', custody: 'signed', notKept: 'requester_account_context_unavailable' },
  { mode: 'plain', custody: 'retained' },
  { mode: 'e2ee', custody: 'retained' },
] as const)('commits a $mode report with $custody requester authority', async ({ mode, custody, ...expected }) => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'report-requester-')));
  try {
    const machineId = 'installed-machine';
    const installationId = 'report-installation';
    const sessionId = 'worker-session';
    const custodian = 'installed-owner';
    const requester = custody === 'owner' ? custodian : 'other-person';
    const serverId = 'home';
    const serverIdentityId = 'srv_report_home';
    const serverHttpBaseUrl = 'https://report-home.test';
    const credentialsFor = (id: string, key: number) => ({
      token: `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`,
      encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(key) },
    });
    const ownerCredentials = credentialsFor(custodian, 17);
    const requesterCredentials = custody === 'owner' ? ownerCredentials : credentialsFor(requester, 29);
    const metadata = { machineId, path: workspace };
    const worker = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata) });
    await updateMachineRegistration(() => ({ machineId, accountId: custodian }));
    await writeFile(join(workspace, 'result.md'), '# Returned report\n');

    const root: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'signed-report-root', binding: {
      accountId: requester, authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: custodian,
      serverIdentityId, machineId, installationId, actionId: SESSION_UPDATE_POST_ACTION_ID_V1,
      requestId: 'report-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: mode,
      target: { kind: 'session', sessionId },
    } };
    const credentialsAt = (headers?: Record<string, string>) => {
      if (headers?.Authorization === `Bearer ${ownerCredentials.token}`) return ownerCredentials;
      expect(headers?.Authorization).toBe(`Bearer ${requesterCredentials.token}`);
      return requesterCredentials;
    };
    http.get.mockImplementation(async (url: string, config) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === `/v2/sessions/${sessionId}`) {
        if (custody === 'owner' || custody === 'attribution') expect(credentialsAt(config?.headers)).toBe(ownerCredentials);
        else expect(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
        return { status: 200, data: { session: worker } };
      }
      const credentials = credentialsAt(config?.headers);
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (pathname === '/v1/account/encryption/currentness') {
        return searchParams.get('recipient') === 'seal' || config?.params?.recipient === 'seal'
          ? { status: 200, data: await createAccountSealCurrentnessFixture(credentials, serverIdentityId) }
          : createAccountEncryptionCurrentnessRequestFixture(credentials)();
      }
      if (pathname.startsWith('/v1/artifacts/')) return { status: 404 };
      throw new Error(`Unexpected GET ${pathname}`);
    });
    const created = new Map<string, { token: string; dataEncryptionKey: string }>();
    http.post.mockClear().mockImplementation(async (url: string, body: { id: string; dataEncryptionKey: string }, config) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts');
      created.set(body.id, { token: credentialsAt(config?.headers).token, dataEncryptionKey: body.dataEncryptionKey });
      return { status: 200, data: { success: true, id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });

    const authorization = custody === 'retained' ? await projectRequesterAccountActionAuthorization({
      authorization: root, serverIdentityId, bootstrap: {
        credentials: requesterCredentials, serverHttpBaseUrl,
        attribution: { serverId, accountId: requester, machineId, installationId },
        isCurrent: async () => true,
      },
    }) : custody === 'signed' ? root : null;
    if (custody === 'signed' || custody === 'retained') expect(authorization).not.toBeNull();

    const committed: WorkerDeliverableReferenceV1[] = [];
    const executor = createActionExecutor(createCliActionDeps({
      credentials: ownerCredentials, token: ownerCredentials.token, sessionId, mode: 'plain', ctx: null,
      admittedAccountEncryptionMode: mode, serverId, serverIdentityId, serverHttpBaseUrl,
      externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
      externalActionMachineInstallationId: installationId,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
      getCurrentSessionMetadata: () => metadata,
      postSessionUpdate: async report => {
        committed.push(...report.deliverables ?? []);
        return { persisted: true, localId: 'report-1' };
      },
    }));
    const context = {
      surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      actionRequestAttributionV1: { requestRef: 'requester-input', requester: { serverId, accountId: requester },
        persona: { serverId, sessionId }, origin: null },
      ...(authorization ? { externalActionExecutionAuthorization: authorization, externalActionTarget: root.binding.target } : {}),
    } satisfies ActionExecutorContext;

    const file = { kind: 'workspace_file', sessionId, path: 'result.md' } as const;
    const result = await executor.execute(SESSION_UPDATE_POST_ACTION_ID_V1, {
      summary: 'Returned a report', deliverables: [file],
    }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { persisted: true, localId: 'report-1' } });
    if ('notKept' in expected) {
      expect(committed).toEqual([{ ...file, notKept: { code: expected.notKept } }]);
      expect(http.post).not.toHaveBeenCalled();
    } else {
      expect(committed).toEqual([expect.objectContaining({ kind: 'artifact', bodyVersion: 1, sourcePath: file.path })]);
      const [deliverable] = committed;
      if (deliverable?.kind !== 'artifact') throw new Error('Expected an Artifact deliverable');
      expect([...created.keys()]).toEqual([deliverable.artifactId]);
      const artifact = created.get(deliverable.artifactId);
      expect(artifact?.token).toBe(requesterCredentials.token);
      expect(artifact?.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER).toBe(mode === 'plain');
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
