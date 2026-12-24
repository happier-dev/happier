import tweetnacl from 'tweetnacl';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { encodeExternalActionResolvedTargetV1, signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-workflow-step-session-', initAuth: true, initEncrypt: true,
    env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

type Grant = Parameters<typeof auth.createApiToken>[0]['grant'];
type App = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];
const START = 'workflow.run.start';
const MESSAGES = (id: string) => `/v1/sessions/${id}/messages`;
const DETAIL = (id: string) => `/v2/sessions/${id}`;

const createAccount = () => db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
const createSession = async (accountId: string) => (await db.session.create({ data: { accountId, tag: crypto.randomUUID(),
  encryptionMode: 'plain', metadata: JSON.stringify({ t: 'plain', v: {} }), agentState: null } })).id;

async function createMachine(accountId: string) {
  const keys = tweetnacl.sign.keyPair();
  const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId, metadataVersion: 1,
    metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
    installationId: crypto.randomUUID(), installationPublicKey: new Uint8Array(keys.publicKey) } });
  return { id: machine.id, installationId: machine.installationId!, keys };
}

/** A Workflow started on the person's own computer: with a token, or by the person who signed in. */
async function startRun(app: App, account: Awaited<ReturnType<typeof createAccount>>, grant?: (machineId: string) => Grant) {
  const machine = await createMachine(account.id);
  const token = grant ? await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
    label: plainPrivateLabel('Workflows'), grant: grant(machine.id) }) : null;
  const principal = token ? await auth.verifyPat(token.token) : null;
  if (principal && !principal.ok) throw new Error('Expected admitted API token');
  const target = { kind: 'machine' as const, machineId: machine.id };
  const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
    serverIdentityId: await getOrCreateServerIdentityId(),
    ...(principal ? { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }
      : { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }),
    actionId: START, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input: {} });
  /** What the computer running the step asks Home. */
  return async (path: string, signer = machine, method: 'GET' | 'DELETE' = 'GET') => {
    const response = await app.inject({ method, url: path, headers: {
      [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token, [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: START,
      [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
      [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token, effectActionId: START,
        target, installationId: signer.installationId, requestId: root.binding.requestId, method, path, privateKey: signer.keys.secretKey }) } });
    return response.statusCode === 200 ? 'read' : 'refused';
  };
}

describe('a step of a signed Workflow Run that works on a Session', () => {
  it('reads that Session, whoever started the Run', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const account = await createAccount();
      const session = await createSession(account.id);
      const starts: Readonly<Record<string, ((machineId: string) => Grant) | undefined>> = { person: undefined, 'full token': () => API_TOKEN_FULL_GRANT_V1,
        'token for this Session and computer': machineId => ({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [session], machines: [machineId], environments: [] } }) };
      for (const [starter, grant] of Object.entries(starts)) {
        const read = await startRun(app, account, grant);
        expect.soft(await read(DETAIL(session)), starter).toBe('read');
        expect.soft(await read(`${DETAIL(session)}?accessProjectionVersion=1`), `${starter}, with access`).toBe('read');
        expect.soft(await read(MESSAGES(session)), `${starter}, conversation`).toBe('read');
      }
    }, { authentication: 'real' });
  });

  it('reads no Session outside the token and none of another person', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const [account, stranger] = [await createAccount(), await createAccount()];
      const [named, unnamed, foreign] = [await createSession(account.id), await createSession(account.id), await createSession(stranger.id)];
      const limited = await startRun(app, account, machineId => ({ ...API_TOKEN_FULL_GRANT_V1,
        targets: { sessions: [named], machines: [machineId], environments: [] } }));
      expect.soft(await limited(DETAIL(named))).toBe('read');
      for (const path of [DETAIL(unnamed), MESSAGES(unnamed), DETAIL(foreign), MESSAGES(foreign)]) {
        expect.soft(await limited(path), `limited token ${path}`).toBe('refused');
      }
      for (const grant of [undefined, () => API_TOKEN_FULL_GRANT_V1]) {
        const read = await startRun(app, account, grant);
        for (const path of [DETAIL(foreign), MESSAGES(foreign)]) expect.soft(await read(path), path).toBe('refused');
      }
    }, { authentication: 'real' });
  });

  it('opens the conversation only to a token that may read conversations, and changes nothing', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const account = await createAccount();
      const session = await createSession(account.id);
      const read = await startRun(app, account, () => ({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [START] } }));
      expect.soft(await read(DETAIL(session)), 'the Session a step works on').toBe('read');
      expect.soft(await read(MESSAGES(session)), 'its conversation').toBe('refused');
      const full = await startRun(app, account, () => API_TOKEN_FULL_GRANT_V1);
      expect.soft(await full(DETAIL(session), await createMachine(account.id)), 'another computer').toBe('refused');
      expect.soft(await full(DETAIL(session), undefined, 'DELETE'), 'delete').toBe('refused');
      expect(await db.session.count({ where: { id: session } })).toBe(1);
    }, { authentication: 'real' });
  });
});
