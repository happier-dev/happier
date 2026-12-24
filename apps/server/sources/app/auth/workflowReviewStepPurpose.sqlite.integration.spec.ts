import tweetnacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationHttpPathV1, encodeExternalActionResolvedTargetV1,
  signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createReviewRecordPortV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { auth } from '@/app/auth/auth';
import { verifyExternalActionDomainExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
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

async function createRun(grant?: (machineId: string) => Grant) {
  const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
  const createMachine = async () => {
    const keys = tweetnacl.sign.keyPair();
    const machine = await db.machine.create({ data: {
      id: crypto.randomUUID(), accountId: account.id,
      metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }), metadataVersion: 1,
      dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
      installationId: crypto.randomUUID(), installationPublicKey: new Uint8Array(keys.publicKey),
    } });
    return { machine, keys };
  };
  const own = await createMachine();
  const other = await createMachine();
  const token = grant ? await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
    label: plainPrivateLabel('Workflows'), grant: grant(own.machine.id) }) : null;
  const principal = token ? await auth.verifyPat(token.token) : null;
  if (principal && !principal.ok) throw new Error('Expected admitted API token');
  const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
    serverIdentityId: await getOrCreateServerIdentityId(),
    ...(principal ? { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }
      : { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }),
    actionId: 'workflow.run.start', machineId: own.machine.id, target: { kind: 'machine', machineId: own.machine.id },
    requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input: {} });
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
  return { account, other, verify };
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
