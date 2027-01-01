import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import {
  bindExternalActionExecutionAuthorizationHttpPathV1,
  encodeExternalActionResolvedTargetV1,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
} from '@happier-dev/protocol/actions';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createReviewRecordPortV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import type { Fastify as AppFastify } from '@/app/api/types';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-workflow-review-purpose-', initAuth: true, initEncrypt: true,
    env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

const ROWS = '/v1/account/project-rows/list';
const SOURCE = { kinds: ['workspace-ref', 'project-organization'] };
type Grant = Parameters<typeof auth.createApiToken>[0]['grant'];

async function createRun(grant?: (machineId: string) => Grant, computer: 'own' | 'another person’s' | 'created for the Run' = 'own') {
  const onAnotherPersonsComputer = computer === 'another person’s';
  const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
  const owner = onAnotherPersonsComputer
    ? await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } }) : account;
  const createMachine = async () => {
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: owner.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
      ...(onAnotherPersonsComputer ? { active: true, operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } } } : {}),
    } });
    if (onAnotherPersonsComputer) await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
      machineId: machine.id, principal: { kind: 'account', accountId: account.id }, level: 'admin' }));
    return { machine, keys };
  };
  const own = await createMachine();
  const other = await createMachine();
  const token = grant ? await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
    label: plainPrivateLabel('Workflows'), grant: grant(own.machine.id) }) : null;
  const principal = token ? await auth.verifyPat(token.token) : null;
  if (principal && !principal.ok) throw new Error('Expected admitted API token');
  const homeId = await getOrCreateServerIdentityId();
  const requestEnvelopeDigest = 'a'.repeat(43);
  const controller = { machineId: other.machine.id, installationId: other.machine.installationId! };
  const provider = { pluginId: 'fixture.compute', localId: 'compute' };
  const managed = computer === 'created for the Run' ? await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
    controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
    admittedActionRequestId: crypto.randomUUID(), admittedInput: { continuation: { requestEnvelopeDigest } },
    launch: { provider, schemaVersion: 1, name: 'Cloud', choices: {} }, retention: { kind: 'until-delete' },
    resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'cloud-computer' } }, wakeOnAcceptedMessage: false,
    allocation: 'bound', enrolledMachineId: own.machine.id } }) : null;
  const mint = (actionId: string) => auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
    serverIdentityId: homeId,
    ...(principal ? { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }
      : { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }),
    ...(managed ? { managedContinuation: { managedId: managed.id, creationRequestId: managed.admittedActionRequestId,
      expectedIntentRevision: 0, controller, acquireRequestEnvelopeDigest: requestEnvelopeDigest } } : {}),
    actionId, machineId: own.machine.id, target: { kind: 'machine', machineId: own.machine.id },
    requestId: crypto.randomUUID(), requestEnvelopeDigest }, { input: {} });
  const root = await mint('workflow.run.start');
  const verify = async (method: string, path: string, body?: unknown,
    options: Readonly<{ effectActionId?: string; machineId?: string; signer?: typeof own; routeInput?: unknown }> = {}) => {
    const effectActionId = options.effectActionId ?? 'review.start';
    const target = { kind: 'machine' as const, machineId: options.machineId ?? own.machine.id };
    const signer = options.signer ?? own;
    return await verifyExternalActionDomainExecutionRequest({ authorizationToken: root.token, effectActionId,
      encodedTarget: encodeExternalActionResolvedTargetV1(target), method, path, body,
      ...(body === undefined ? {} : { routeInput: options.routeInput ?? body }),
      machineSignature: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId, target,
        installationId: signer.machine.installationId!, requestId: root.binding.requestId, method, path,
        ...(body === undefined ? {} : { body }), privateKey: signer.keys.secretKey }) });
  };
  return { account, own, other, token, root, mint, verify };
}

async function reviewRecord(accountId: string) {
  let record: Readonly<Record<string, unknown>> | undefined;
  const records = createReviewRecordPortV1({ read: async () => { throw new Error('unexpected read'); },
    create: async input => {
      record = { id: input.artifactId, kind: encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }),
        header: encodePlainArtifactStoredContent(input.header), body: encodePlainArtifactStoredContent({ body: input.body }),
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, reviewMetadata: input.reviewMetadata };
      return { ...input, revision: { headerVersion: 1, bodyVersion: 1 } };
    }, update: async () => { throw new Error('unexpected update'); } });
  await records.start({ reviewId: crypto.randomUUID(), title: 'Review', subjectKind: 'repository', sourceKind: 'direct',
    reviewerIds: ['claude'], startedAt: 1, requestedBy: { actorKind: 'person', accountId } });
  if (!record) throw new Error('Missing Review record');
  return record;
}

const storeArtifact = async (accountId: string, kindHint: string) => (await db.artifact.create({ data: {
  id: crypto.randomUUID(), accountId, kind: encodeArtifactKindV1({ kind: 'other', kindHint }),
  header: Buffer.from('{}'), headerVersion: 1, body: Buffer.from('{}'), bodyVersion: 1,
  dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'), seq: 0 } })).id;

function recordUpdate({ kind, header, body, reviewMetadata }: Readonly<Record<string, unknown>>, id: string) {
  const update = { kind, header, body, reviewMetadata, expectedHeaderVersion: 1, expectedBodyVersion: 1 };
  return { path: `/v1/artifacts/${id}`, update, options: { routeInput: { id, ...update } } };
}

describe('a detached Review step of a signed Workflow Run', () => {
  it('resolves its Project and keeps its Review record as the person who signed', async () => {
    const { account, verify } = await createRun();
    expect.soft(await verify('POST', ROWS, SOURCE)).toMatchObject({ principal: { accountId: account.id } });
    expect.soft(await verify('POST', '/v1/artifacts', await reviewRecord(account.id))).not.toBeNull();
    const stored = await storeArtifact(account.id, REVIEW_ARTIFACT_KIND_V1);
    expect.soft(await verify('GET', `/v1/artifacts/${stored}`)).not.toBeNull();
    const { path, update, options } = recordUpdate(await reviewRecord(account.id), stored);
    expect.soft(await verify('POST', path, update, options), 'update').not.toBeNull();
  });

  it('starts no Review and reaches no other computer, Project fact or document', async () => {
    const { account, other, verify } = await createRun();
    const start = { target: { kind: 'detached' }, cwd: '/another/project' };
    expect.soft(await verify('POST', '/v1/actions/review.start', start), 'direct start').toBeNull();
    expect.soft(await verify('POST', bindExternalActionExecutionAuthorizationHttpPathV1('review.start'), start), 'new signed start').toBeNull();
    expect.soft(await verify('POST', ROWS, SOURCE, { machineId: other.machine.id }), 'other target').toBeNull();
    expect.soft(await verify('POST', ROWS, SOURCE, { signer: other }), 'other signer').toBeNull();
    for (const body of [{}, { kinds: ['relationship-graph'] }, { ...SOURCE, includeAuthoringSession: true }]) {
      expect.soft(await verify('POST', ROWS, body), JSON.stringify(body)).toBeNull();
    }
    expect.soft(await verify('POST', '/v1/account/project-rows/mutate', { mutations: [] }), 'rows write').toBeNull();
    const document = await storeArtifact(account.id, 'prompt_doc.v2');
    expect.soft(await verify('GET', `/v1/artifacts/${document}`), 'other document').toBeNull();
    // The route lets an update change a document's kind, so naming it a Review must not open it.
    const { path, update, options } = recordUpdate(await reviewRecord(account.id), document);
    expect.soft(await verify('POST', path, update, options), 'other document as a Review').toBeNull();
    expect.soft(await verify('POST', '/v1/artifacts', { ...await reviewRecord(account.id),
      kind: encodeArtifactKindV1({ kind: 'other', kindHint: 'prompt_doc.v2' }) }), 'other document write').toBeNull();
    // The Run's own effect keeps its storage purposes only.
    expect.soft(await verify('POST', ROWS, SOURCE, { effectActionId: 'workflow.run.start' }), 'Run effect').toBeNull();
  });

  it('keeps an access token within the Actions and targets it names', async () => {
    const full = await createRun(() => API_TOKEN_FULL_GRANT_V1);
    expect.soft(await full.verify('POST', ROWS, SOURCE), 'full token').not.toBeNull();
    const noReview = await createRun(() => ({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start'] } }));
    expect.soft(await noReview.verify('POST', ROWS, SOURCE), 'without Reviews').toBeNull();
    const scoped = await createRun(machineId => ({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: [machineId], environments: [] } }));
    expect.soft(await scoped.verify('POST', ROWS, SOURCE), 'one computer').toBeNull();
  });
});

describe('the repair search after a red suite that a token started', () => {
  const SEARCH = 'workflow.run.locator_repair.search';
  const STORAGE = '/v3/automations/runs/workflow-storage';

  it('reads Runs with a full token, and does nothing else', async () => {
    const { other, own, verify } = await createRun(() => API_TOKEN_FULL_GRANT_V1);
    const read = { operation: 'get', publisherMachineId: own.machine.id, runId: crypto.randomUUID() };
    const search = { effectActionId: SEARCH };
    expect.soft(await verify('POST', STORAGE, read, search), 'Run').not.toBeNull();
    expect.soft(await verify('POST', STORAGE, { ...read, operation: 'invocations.list' }, search), 'steps').not.toBeNull();
    expect.soft(await verify('GET', '/v1/account/encryption/currentness', undefined, search), 'Account mode').not.toBeNull();
    for (const operation of ['run-key.commit', 'admit', 'cancel', 'resume', 'delete', 'initialize']) {
      expect.soft(await verify('POST', STORAGE, { ...read, operation }, search), operation).toBeNull();
    }
    expect.soft(await verify('POST', STORAGE, read, { ...search, signer: other }), 'other signer').toBeNull();
    expect.soft(await verify('POST', STORAGE, { ...read, publisherMachineId: other.machine.id }, search), 'other computer').toBeNull();
    expect.soft(await verify('POST', ROWS, SOURCE, search), 'Project facts').toBeNull();
    expect.soft(await verify('POST', STORAGE, read, { effectActionId: 'workflow.run.locator_repair.accept' }), 'accepting a repair').toBeNull();
  });

  it('stays closed to a token without the search, to a signed person and on another person’s computer', async () => {
    const limited = await createRun(() => ({ ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['workflow.run.start', 'workflow.run.get', 'workflow.run.invocations.list'] } }));
    const person = await createRun();
    const foreign = await createRun(() => API_TOKEN_FULL_GRANT_V1, 'another person’s');
    for (const [name, run] of Object.entries({ limited, person, foreign })) {
      const read = { operation: 'get', publisherMachineId: run.own.machine.id, runId: crypto.randomUUID() };
      expect.soft(await run.verify('POST', STORAGE, read, { effectActionId: 'workflow.run.start' }), `${name} own Run`).not.toBeNull();
      expect.soft(await run.verify('POST', STORAGE, read, { effectActionId: SEARCH }), name).toBeNull();
    }
  });

  it.each(['revoked', 'expired', 'reduced'] as const)('ends when the token is %s', async change => {
    const { account, own, token, verify } = await createRun(() => API_TOKEN_FULL_GRANT_V1);
    if (!token) throw new Error('Expected an API token');
    const search = () => verify('POST', STORAGE, { operation: 'get', publisherMachineId: own.machine.id, runId: crypto.randomUUID() },
      { effectActionId: SEARCH });
    expect(await search()).not.toBeNull();
    const row = { accountId: account.id, tokenId: token.tokenId };
    if (change === 'revoked') await auth.revokeApiToken(row);
    else if (change === 'reduced') await auth.updateApiToken({ ...row, grant: { ...API_TOKEN_FULL_GRANT_V1,
      actions: { families: [], ids: ['workflow.run.start', SEARCH] } } });
    else await db.accountApiToken.update({ where: { id: token.tokenId }, data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await search()).toBeNull();
  });

  // Such a Run follows the admitted creation instead of the token, so a withdrawn token could go on searching.
  it('stays closed on a computer created for the Run', async () => {
    const { own, verify } = await createRun(() => API_TOKEN_FULL_GRANT_V1, 'created for the Run');
    const read = { operation: 'get', publisherMachineId: own.machine.id, runId: crypto.randomUUID() };
    expect(await verify('POST', STORAGE, read, { effectActionId: 'workflow.run.start' }), 'own Run').not.toBeNull();
    expect(await verify('POST', STORAGE, read, { effectActionId: SEARCH }), 'search').toBeNull();
  });

  it('reads exactly the Runs that the same token reads directly', async () => {
    const { account, own, root, mint } = await createRun(() => API_TOKEN_FULL_GRANT_V1);
    const direct = await mint('workflow.run.get');
    const stranger = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const endedRun = async (accountId: string) => {
      const runId = crypto.randomUUID();
      const { acceptedEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({ mode: 'plain', accountId, runId,
        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
          definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } }] },
          context: { source: { kind: 'inline' }, inputs: {}, machineId: own.machine.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: own.machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } }) });
      await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId, originKind: 'direct', causeKind: null,
        state: 'failed', scheduledAt: new Date(), dueAt: new Date(), workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
        workflowCustodyState: 'settled', assignments: { create: { machineId: own.machine.id, priority: 0 } } } });
      return runId;
    };
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as AppFastify;
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerWorkflowRunStorageRoutes(app);
    try {
      const read = async (authorization: typeof root, effectActionId: string, runId: string) => {
        const { target, requestId } = authorization.binding;
        const body = { operation: 'get', publisherMachineId: own.machine.id, runId };
        const answer = await app.inject({ method: 'POST', url: STORAGE, payload: body, headers: {
          [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
          [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
          [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
          [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
            effectActionId, target, installationId: own.machine.installationId!, requestId, method: 'POST', path: STORAGE, body,
            privateKey: own.keys.secretKey }) } });
        return { status: answer.statusCode, body: answer.json() };
      };
      const another = await endedRun(account.id);
      const opened = await read(direct, 'workflow.run.get', another);
      expect(opened).toMatchObject({ status: 200, body: { run: { id: another, state: 'failed' } } });
      expect(await read(root, SEARCH, another)).toEqual(opened);
      const foreign = await endedRun(stranger.id);
      const refused = await read(direct, 'workflow.run.get', foreign);
      expect(refused.status).not.toBe(200);
      expect(refused.body).not.toHaveProperty('run');
      expect(await read(root, SEARCH, foreign)).toEqual(refused);
    } finally { await app.close(); }
  });
});
