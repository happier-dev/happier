import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import tweetnacl from 'tweetnacl';
import { expect, onTestFinished, vi } from 'vitest';
import type { QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import * as installationStore from '@/daemon/identity/store';
import { machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { GITHUB_APP_CLONE_CREDENTIAL_PATH_V1 } from '@happier-dev/protocol/identity/githubApps';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { CurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { GIT_PLUGIN } from '../../../../../packages/plugins/scm-git/src/manifest';
import { PLUGIN_MANIFEST as GITHUB } from '../../../../../packages/plugins/scm-github/src/manifest';

/** What a Run opens its saved repository against: a private or public GitHub repository, people's own accounts, and Home. */
export const RUN_REPOSITORY = {
  machineId: 'machine-1', homeId: 'srv_home', installationId: 'installation-1', branch: 'feature/project-files',
  service: { pluginId: GITHUB.id, localId: 'github-account' },
  app: { installationId: 'app-installation', repositoryId: 77 }, appToken: 'app-installation-token',
  pluginIds: [GIT_PLUGIN.manifest.id, GITHUB.id],
  source: { provider: { id: `${GITHUB.id}/github`, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'octocat/selected' }, protocol: 'https' },
} as const;
const { machineId, homeId, installationId } = RUN_REPOSITORY;
const CLONE_URL = 'https://github.com/octocat/selected.git';
const FORGE_API = 'https://api.github.com';

/** A sign-in of this person as Home hands it to a computer that works for them. */
export const requesterToken = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 1,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;

/** GitHub on the network boundary; without `accepts` the repository is public. Its two branches hold different markers. */
export async function startRunRepositoryForge(accepts?: string, networkFetch = globalThis.fetch) {
  const fetchHome = globalThis.fetch;
  const forge = await startGitSmartHttpFixture({ branch: RUN_REPOSITORY.branch,
    ...(accepts ? { authorization: `Basic ${Buffer.from(`x-access-token:${accepts}`).toString('base64')}` } : {}),
    handleRequest: (request, response) => {
      if (!request.url?.startsWith('/api/')) return false;
      if (accepts && !request.headers.authorization) response.writeHead(404).end();
      else response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ full_name: 'octocat/selected',
        html_url: CLONE_URL.slice(0, -4), clone_url: CLONE_URL, visibility: accepts ? 'private' : 'public', default_branch: 'main' }));
      return true;
    } });
  onTestFinished(forge.close);
  vi.stubGlobal('fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource instanceof Request ? resource.url : resource);
    if (url.startsWith(`${CLONE_URL}/`)) return networkFetch(url.replace(CLONE_URL, forge.url), init);
    if (url.startsWith(`${FORGE_API}/`)) return networkFetch(new URL('/api' + url.slice(FORGE_API.length), forge.url), init);
    return fetchHome(resource, init);
  });
  return forge;
}

/** The real account owner of one person with several GitHub accounts; the first one is their default. */
export function createRunRepositoryAccounts(names: readonly string[], used: string[]) {
  const purpose = { consumer: { pluginId: GITHUB.id, localId: 'github' }, purpose: 'authentication' };
  const bindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: names.slice(0, 1).map(accountId => ({
    purpose, target: { kind: 'account', account: { service: RUN_REPOSITORY.service, accountId } } })) };
  return createConnectedAccountPurposeBindingOwner({
    store: { read: async () => bindings, update: async () => { throw new Error('A Run must not change defaults'); }, subscribe: () => ({ dispose() {} }) },
    selectTarget: async () => { throw new Error('A Run asks nobody for another account'); },
    resolveTarget: async target => target.kind === 'account' && names.includes(target.account.accountId)
      ? { displayName: target.account.accountId, account: target.account } : null,
    assertTargetAccountMaterializable: async () => undefined,
    materializeAccount: async ({ account }) => {
      used.push(account.accountId);
      return { kind: 'httpHeaders', headers: { authorization: `Bearer token-${account.accountId}` } };
    },
    projectTargetAccounts: async ({ target }) => ({ status: 'complete', accounts: target.kind === 'account' ? [{ account: target.account,
      displayName: target.account.accountId, state: 'connected', connectedAccountOrigins: ['https://github.com'],
      connectedAccountBases: ['https://github.com'] }] : [] }),
  });
}

/** Home's three answers a Run needs for an App: Account mode, admission of the clone, and the sealed credential. */
export async function startRunRepositoryHome(input: Readonly<{ mode: 'plain' | 'e2ee'; refuse?: string; contentKeyFingerprint?: string;
  /** Other Home routes a test needs. */
  answer?: (request: Readonly<{ method: string; path: string; body: unknown }>) => Promise<{ status: number; data: unknown } | undefined>;
}>) {
  const pair = tweetnacl.sign.keyPair();
  const destination = await machineSecretGrantTestKeys(pair.secretKey.subarray(0, 32));
  const kem = await loadXWingDraft11();
  const storedSeed = vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  onTestFinished(() => storedSeed.mockRestore());
  const installation: CurrentMachineInstallation = { machineId, identity: { version: 1, installationId, createdAt: 1,
    publicKey: Buffer.from(pair.publicKey).toString('base64url'), privateKey: Buffer.from(pair.secretKey).toString('base64url') } };
  const admitted = new Map<string, { accountId: string; selection: unknown }>();
  const issuedFor: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const answer = (status: number, value: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const path = new URL(request.url ?? '/', 'http://home.invalid').pathname;
    const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const bearer = request.headers.authorization?.slice('Bearer '.length) ?? '';
    if (request.method === 'GET' && path.startsWith('/v1/account/encryption/')) {
      return answer(200, { mode: input.mode, version: 1, signingKeyFingerprint: input.contentKeyFingerprint ? 'fixture-signing' : null, contentKeyFingerprint: input.contentKeyFingerprint ?? null, updatedAt: 0 });
    }
    if (path.endsWith('/projects.open/execution-authorization')) {
      const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const accountId = JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString('utf8')).sub as string;
      const { envelope } = mint;
      if (!envelope.requestId) throw new Error('Expected a request ID for repository admission');
      const selection = envelope.v === 2 ? envelope.gitHubAppCloneSelection
        : (envelope.input as { materialization: { gitHubApp?: unknown } }).materialization.gitHubApp;
      admitted.set(envelope.requestId, { accountId, selection });
      return answer(200, { v: 1, token: `proof-${accountId}`, binding: { serverIdentityId: homeId, accountId,
        authentication: { kind: 'terminal', tokenEpoch: 1 }, actionId: 'projects.open', requestId: envelope.requestId,
        target: envelope.target, machineId, custodianAccountId: 'custodian', installationId,
        accountEncryptionMode: input.mode, admittedMachineRole: 'use', gitHubAppCloneSelection: selection,
        ...(envelope.v === 2 ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } });
    }
    if (path === GITHUB_APP_CLONE_CREDENTIAL_PATH_V1) {
      const issue = body as { selection: unknown; requesterOperation: { authorizationToken: string; requestId: string } };
      const proof = admitted.get(issue.requesterOperation.requestId);
      expect(bearer).toBe('custodian-token');
      expect(issue.requesterOperation.authorizationToken).toBe(`proof-${proof?.accountId}`);
      expect(issue.selection).toEqual(proof?.selection);
      if (input.refuse) return answer(403, { ok: false, code: input.refuse });
      issuedFor.push(proof!.accountId);
      const sealed = sealXWingBoxV1({ plaintext: new TextEncoder().encode(JSON.stringify({ token: RUN_REPOSITORY.appToken,
        expiresAtMs: Date.now() + 60_000, githubInstallationId: '123', botLogin: 'fixture[bot]' })),
        recipientPublicKey: destination.xWingPublicKey, kem, randomBytes,
        purpose: 'team-credential', context: new TextEncoder().encode(GITHUB_APP_CLONE_CREDENTIAL_PATH_V1) });
      return answer(200, { ok: true, sealedCredential: Buffer.from(sealed).toString('base64') });
    }
    const other = await input.answer?.({ method: request.method ?? 'GET', path, body });
    if (other) return answer(other.status, other.data);
    return answer(404, { error: `unexpected ${request.method} ${path}` });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Home fixture has no address');
  return { url: `http://127.0.0.1:${address.port}`, issuedFor, installation };
}
