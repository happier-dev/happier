import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import tweetnacl from "tweetnacl";

const githubMocks = vi.hoisted(() => ({
    app: vi.fn(),
    appRequest: vi.fn(),
    installationOctokit: vi.fn(),
    installationRequest: vi.fn(),
}));

// A mock implemented with an arrow can't be constructed, so the constructors are plain functions around it.
vi.mock("octokit", () => {
    const Octokit = function (...args: unknown[]) { return githubMocks.installationOctokit(...args); };
    return {
        App: function (...args: unknown[]) { return githubMocks.app(...args); },
        Octokit: Object.assign(Octokit, { defaults: () => Octokit }),
    };
});

import Fastify from "fastify";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, GitHubAppCloneCredentialResponseV1Schema, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1, GitHubChannelRepositoryCredentialResponseV1Schema, ManagedGitHubAppsListOutputV1Schema } from "@happier-dev/protocol/identity/githubApps";
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { CONVERSATION_CORE_PLUGIN_ID_V1, CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV3 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createPluginAvailabilityOperations } from '@/app/plugins/availability/operations';
import { registerTeamCredentialProviderBrokerRoutes } from '@/app/teams/credentials/providerBrokerRoutes';
import { issueGitHubRepositoryCredentialToInstallation } from './githubRepositoryCredentialDelivery';
import { registerGitHubAppCloneCredentialRoute } from './githubAppCloneCredentialRoute';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createSignedPluginInstallationPublisherHeader, createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { createProjectSourceInTx, updateProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { resolveMachineAdmission } from '@/app/machines/machineAccess';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { registerGitHubAppCloneSourcesRoute, registerManagedGitHubAppRoutes } from "./githubManagedAppRoutes";
import * as githubAppCrypto from "./githubManagedApp";
import * as outboundIdentityFetch from "@/app/net/outboundIdentityFetch";
import { completeGitHubAppManifestSetup } from "./githubManagedAppManifest";

import { resolveHomeGovernanceAuthority } from "@/app/home/governance/homeCapabilities";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { resolveManagedIdentityNetworkPolicyInTx } from "@/app/auth/providers/managed/managedIdentityNetworkPolicy";
import { readIdentityProviderInstanceInTx } from "@/app/auth/providers/managed/identityProviderInstanceLifecycle";
import {
    listHomeManagedIdentityProviders,
    replaceHomeManagedIdentityProviderSecret,
    setHomeManagedIdentityProviderEnabled,
    updateHomeManagedIdentityProvider,
    validateHomeManagedIdentityProvider,
} from "@/app/home/governance/homeManagedIdentityProviders";
import { createTeamIdentityConnectionForActor } from "@/app/teams/identity/teamIdentityConnectionAdministration";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    createGitHubAppRegistration,
    createHomeGitHubAppRegistration,
    listGitHubAppRegistrations,
    issueGitHubChannelRepositoryCredential,
    issueGitHubAppCloneCredential,
    listGitHubAppCloneSources,
    removeHomeGitHubAppInstallation,
    readGitHubAppRegistrationRuntime,
    updateGitHubAppRegistration,
    updateHomeGitHubAppRegistration,
    verifyGitHubAppInstallationWithAdministratorProfile,
    verifyHomeGitHubAppInstallation,
} from "./githubManagedAppLifecycle";
import { isManagedGitHubIdentityProviderAvailableForConnectionInTx } from "./githubManagedIdentityProvider";
import { beginManagedGitHubDirectoryRead } from "./githubManagedDirectory";
import { TEAM_CHANGE_ENTITY_ID } from "@/app/teams/teamChanges";
import { hashPasswordMaterial } from "@/app/auth/password/passwordMaterialVerifier";
import { listHomeAdministrationEventsInTx } from "@/app/home/audit/homeAdministrationEvents";

const ACCEPTED_EMAIL_PASSWORD = { kind: "home_method" as const, methodId: "email_password" };
const EMAIL_PASSWORD_EVIDENCE = [ACCEPTED_EMAIL_PASSWORD];
const HOME_OFFERS_EMAIL_PASSWORD = {
    HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: "1",
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
};

const PRESENT_USER = { authenticationAuthority: "present_user" as const, authenticationEvidence: [] };

let harness: LightSqliteHarness;
let sequence = 0;

async function createAccount(homeRole: "owner" | "admin" | "member" = "owner"): Promise<string> {
    sequence += 1;
    const account = await db.account.create({
        data: { publicKey: `managed-github-${sequence}`, homeRole, status: "active" },
        select: { id: true },
    });
    await db.accountIdentity.create({
        data: {
            accountId: account.id,
            provider: "github",
            providerUserId: String(500 + sequence),
            providerLogin: `github-admin-${sequence}`,
            profile: { id: 500 + sequence, login: `github-admin-${sequence}` },
        },
    });
    return account.id;
}

/** The Account that `createAccount` just made: its linked GitHub user is `500 + n`. */
async function linkedGitHubUserId(accountId: string): Promise<number> {
    return Number((await db.accountIdentity.findFirstOrThrow({ where: { accountId, provider: 'github' } })).providerUserId);
}

/** GitHub as the App sees it: what the installation covers and which GitHub user may read what. */
function serveGitHubRepositories(input: Readonly<{
    repositories: readonly Readonly<{ id: number; full_name: string; default_branch: string; private: boolean }>[];
    readers: Readonly<Record<string, readonly number[]>>;
    /** The account that now holds a login, where it isn't the one that was asked for. */
    answeredUserId?: number;
    onRepositoryPage?: (page: number) => void;
}>): string[] {
    const calls: string[] = [];
    const missing = () => Object.assign(new Error('Not Found'), { status: 404 });
    githubMocks.appRequest.mockImplementation(async (_route: string, request: { repository_ids?: number[] }) => {
        if (request.repository_ids && !input.repositories.some(row => row.id === request.repository_ids![0])) {
            throw Object.assign(new Error('Validation failed'), { status: 422 });
        }
        return { data: { token: `covers:${request.repository_ids?.[0] ?? 'all'}`,
            expires_at: new Date(Date.now() + 3_590_000).toISOString() } };
    });
    githubMocks.installationOctokit.mockImplementation(function (options: { auth: string }) {
        const covered = options.auth.slice('covers:'.length);
        return { request: async (route: string, request: Record<string, unknown>) => {
            calls.push(route);
            if (route === 'GET /installation/repositories') {
                const rows = input.repositories.filter(row => covered === 'all' || row.id === Number(covered));
                const size = Number(request.per_page);
                const page = Number(request.page);
                input.onRepositoryPage?.(page);
                return { data: { repositories: rows.slice((page - 1) * size, page * size) } };
            }
            if (route === 'GET /user/{account_id}') return { data: { id: request.account_id, login: `login-${request.account_id}` } };
            if (route === 'GET /repos/{owner}/{repo}/collaborators/{username}/permission') {
                const id = Number(String(request.username).slice('login-'.length));
                const reads = input.readers[`${request.owner}/${request.repo}`]?.includes(id) === true;
                return { data: { permission: reads ? 'read' : 'none', user: { id: input.answeredUserId ?? id } } };
            }
            throw missing();
        } };
    });
    return calls;
}

async function createVerifiedInstallation(input: Readonly<{ ownerTeamId: string | null; createdByAccountId: string }>) {
    const registrationId = randomUUID();
    const secrets = { v: 1 as const, privateKey: 'fixture-repository-rule-key' };
    await db.gitHubAppRegistration.create({ data: {
        id: registrationId, ...input, state: 'verified',
        githubHost: 'https://github.com', githubAppId: 7914n, githubClientId: 'Iv1.rule', githubAppSlug: 'rule',
        config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
        encryptedSecrets: githubAppCrypto.encryptGitHubAppRegistrationSecretsV1({ registrationId, secrets }),
    } });
    return db.gitHubAppInstallation.create({ data: {
        registrationId, githubInstallationId: 7915n, githubOrganizationId: 7916n,
        githubOrganizationLogin: 'Acme', repositorySelection: 'selected', state: 'verified',
    } });
}

const PRIVATE_REPOSITORY = { id: 99, full_name: 'Acme/secret', default_branch: 'main', private: true };
const PUBLIC_REPOSITORY = { id: 98, full_name: 'Acme/open', default_branch: 'main', private: false };

it('opens an exact private repository through a current Project share and its linked setter', async () => {
    const setter = await createAccount('owner');
    const { accountId: requester } = await createRotatedE2eeAccount();
    const installation = await createVerifiedInstallation({ ownerTeamId: null, createdByAccountId: setter });
    const setterGitHub = await linkedGitHubUserId(setter);
    const serverId = await getOrCreateServerIdentityId();
    await makeShareEligibleForTest(setter, requester);
    const audience = [{ principal: { kind: 'account', accountId: requester }, level: 'view' }];
    const repository = (baseUrl: string) => ({
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl },
        repository: { nameWithOwner: 'acme/SECRET' }, protocol: 'https',
    });
    const share = (baseUrl: string) => inTx(tx => createProjectSourceInTx(tx, setter, {
        name: 'Shared code', serverId, requestKey: randomUUID(), audience, repository: repository(baseUrl),
    }, PRESENT_USER));
    const setReaders = (readers: readonly number[]) => serveGitHubRepositories({
        repositories: [PRIVATE_REPOSITORY], readers: { 'Acme/secret': readers },
    });
    const signal = new AbortController().signal;
    const directory = (search = 'Acme/secret') => listGitHubAppCloneSources({
        requesterAccountId: requester, authentication: PRESENT_USER, signal,
        input: { kind: 'repositories', installationId: installation.id, search },
    });
    const token = () => issueGitHubAppCloneCredential({
        requesterAccountId: requester, machineId: 'controller', installationId: installation.id,
        repositoryId: PRIVATE_REPOSITORY.id, signal,
    });
    const expectRefused = async () => {
        await expect(directory()).resolves.toMatchObject({ kind: 'repositories', repositories: [] });
        await expect(token()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    };

    setReaders([setterGitHub]);
    const guest = await createAccount('member');
    const session = await db.session.create({ data: {
        accountId: setter, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain',
    } });
    await db.sessionGrant.create({ data: {
        sessionId: session.id, principalKind: 'account', accountId: guest, createdByAccountId: setter, accessLevel: 'view',
    } });
    expect(await share('https://github.enterprise.example')).toMatchObject({ ok: true });
    await expectRefused();
    const shared = await share('https://github.com/');
    if (!shared.ok) throw new Error(shared.error);
    await expect(directory('Acme/sec')).resolves.toMatchObject({ kind: 'repositories', repositories: [] });
    await expect(directory()).resolves.toMatchObject({ kind: 'repositories', repositories: [{ nameWithOwner: 'Acme/secret' }] });
    await expect(token()).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });

    await expect(listGitHubAppCloneSources({
        requesterAccountId: guest, authentication: PRESENT_USER, signal,
        input: { kind: 'repositories', installationId: installation.id, search: 'Acme/secret' },
    })).resolves.toMatchObject({ kind: 'repositories', repositories: [] });
    await expect(issueGitHubAppCloneCredential({
        requesterAccountId: guest, machineId: 'controller', installationId: installation.id,
        repositoryId: PRIVATE_REPOSITORY.id, signal,
    })).resolves.toEqual({ ok: false, code: 'github_account_access_required' });

    setReaders([]);
    await expectRefused();
    setReaders([setterGitHub]);
    await db.accountIdentity.deleteMany({ where: { accountId: setter, provider: 'github' } });
    await expectRefused();

    await db.accountIdentity.create({ data: { accountId: setter, provider: 'github', providerUserId: String(setterGitHub),
        providerLogin: 'relinked-setter', profile: { id: setterGitHub, login: 'relinked-setter' } } });
    expect(await inTx(tx => updateProjectSourceInTx(tx, setter, {
        sourceId: shared.source.id, serverId, expectedRevision: shared.source.revision, patch: { audience: [] },
    }, PRESENT_USER))).toMatchObject({ ok: true });
    await expectRefused();
});

it('uses the manager who selected the current repository and clears attribution when it is removed', async () => {
    const creator = await createAccount('owner');
    const manager = await createAccount('member');
    const requester = await createAccount('member');
    const installation = await createVerifiedInstallation({ ownerTeamId: null, createdByAccountId: creator });
    const team = await db.team.create({ data: { name: 'Repository selection',
        memberships: { create: [{ accountId: creator, role: 'owner' }, { accountId: manager, role: 'admin' },
            { accountId: requester, role: 'member' }] } } });
    const repository = (nameWithOwner: string) => ({
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner }, protocol: 'https',
    });
    const serverId = await getOrCreateServerIdentityId();
    const created = await inTx(tx => createProjectSourceInTx(tx, creator, {
        serverId, requestKey: randomUUID(), name: 'Replaced code',
        owner: { kind: 'team', teamId: team.id }, repository: repository('Acme/previous'),
    }, PRESENT_USER));
    if (!created.ok) throw new Error(created.error);
    const update = (expectedRevision: number, patch: unknown) => inTx(tx => updateProjectSourceInTx(tx, manager, {
        serverId, sourceId: created.source.id, expectedRevision, patch,
    }, PRESENT_USER));
    const replaced = await update(created.source.revision, { repository: repository('Acme/secret') });
    if (!replaced.ok) throw new Error(replaced.error);
    const token = () => issueGitHubAppCloneCredential({
        requesterAccountId: requester, machineId: 'controller', installationId: installation.id,
        repositoryId: PRIVATE_REPOSITORY.id, signal: new AbortController().signal,
    });
    const setReaders = async (accountId: string) => serveGitHubRepositories({
        repositories: [PRIVATE_REPOSITORY], readers: { 'Acme/secret': [await linkedGitHubUserId(accountId)] },
    });
    await setReaders(creator);
    await expect(token()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    await setReaders(manager);
    await expect(token()).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });

    const renamed = await update(replaced.source.revision, { name: 'Renamed' });
    if (!renamed.ok) throw new Error(renamed.error);
    await expect(token()).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });
    const cleared = await update(renamed.source.revision, { repository: null });
    if (!cleared.ok) throw new Error(cleared.error);
    await expect(token()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });

    expect(await update(cleared.source.revision, { repository: repository('Acme/secret') })).toMatchObject({ ok: true });
    await expect(token()).resolves.toMatchObject({ ok: true });
    await db.account.delete({ where: { id: manager } });
    await expect(db.projectSource.findUniqueOrThrow({ where: { id: created.source.id } }))
        .resolves.toMatchObject({ repositorySetByAccountId: null, deletedAt: null });
    await expect(token()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
});

it.each(['home', 'team'] as const)('opens a private repository of a %s App only to people whose own GitHub account reads it', async owner => {
    const administrator = await createAccount(owner === 'home' ? 'owner' : 'member');
    const reader = await createAccount('member');
    const stranger = await createAccount('member');
    const unlinked = await createAccount('member');
    await db.accountIdentity.deleteMany({ where: { accountId: unlinked } });
    const team = await db.team.create({ data: { name: 'Repository rule Team' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: administrator, role: 'owner' },
        ...[reader, stranger, unlinked].map(accountId => ({ teamId: team.id, accountId, role: 'member' as const })),
    ] });
    const installation = await createVerifiedInstallation({
        ownerTeamId: owner === 'team' ? team.id : null, createdByAccountId: administrator });
    const issue = (requesterAccountId: string, repositoryId = 99) => issueGitHubAppCloneCredential({
        requesterAccountId, machineId: 'controller', installationId: installation.id,
        repositoryId, signal: new AbortController().signal,
    });
    const list = async (requesterAccountId: string, search?: string) => {
        const listed = await listGitHubAppCloneSources({ requesterAccountId, authentication: PRESENT_USER,
            input: { kind: 'repositories', installationId: installation.id, ...(search ? { search } : {}) },
            signal: new AbortController().signal });
        return 'repositories' in listed && listed.repositories ? listed.repositories.map(row => row.nameWithOwner) : listed;
    };
    const calls = serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY, PUBLIC_REPOSITORY],
        readers: { 'Acme/secret': [await linkedGitHubUserId(reader)] } });

    for (const accountId of [stranger, unlinked]) {
        await expect(issue(accountId)).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
        await expect(issue(accountId, 98)).resolves.toMatchObject({ ok: true });
        await expect(list(accountId)).resolves.toEqual(['Acme/open']);
        await expect(list(accountId, 'secre')).resolves.toEqual([]);
        await expect(list(accountId, 'Acme/secret')).resolves.toEqual([]);
    }
    await expect(issue(reader)).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });
    await expect(list(reader, 'acme/SECRET')).resolves.toEqual(['Acme/secret']);
    // Listing never asks GitHub about one repository after the other.
    calls.length = 0;
    await expect(list(reader)).resolves.toEqual(['Acme/open']);
    expect(calls).toEqual(['GET /installation/repositories']);

    // Whoever manages the App sees what it covers; its token still follows their own GitHub access.
    await expect(list(administrator)).resolves.toEqual(['Acme/secret', 'Acme/open']);
    await expect(issue(administrator)).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    const events = await db.homeAdministrationEvent.findMany({ where: { targetId: installation.registrationId } });
    expect(events.map(event => event.actorAccountId).sort()).toEqual([stranger, unlinked, reader].sort());
});

it('stops reading GitHub when a filtered page and its next match are known', async () => {
    const administrator = await createAccount('owner');
    const member = await createAccount('member');
    const installation = await createVerifiedInstallation({ ownerTeamId: null, createdByAccountId: administrator });
    const publicRows = Array.from({ length: 205 }, (_, i) => ({
        id: i + 1, full_name: `Acme/match-${i + 1}`, default_branch: 'main', private: false,
    }));
    const inaccessible = { ...PRIVATE_REPOSITORY, id: 1000, full_name: 'Acme/match-private' };
    const gap = { ...PUBLIC_REPOSITORY, id: 1001, full_name: 'Acme/other' };
    const pages: number[] = [];
    let lastAvailablePage = 2;
    serveGitHubRepositories({
        repositories: [...publicRows.slice(0, 100), inaccessible, gap, ...publicRows.slice(100)],
        readers: {},
        onRepositoryPage: page => {
            pages.push(page);
            if (page > lastAvailablePage) throw new Error('Upstream page unavailable');
        },
    });
    const list = (accountId: string, page: number, search: string) => listGitHubAppCloneSources({
        requesterAccountId: accountId, authentication: PRESENT_USER,
        input: { kind: 'repositories', installationId: installation.id, page, search },
        signal: new AbortController().signal,
    });
    const names = (from: number, to: number) => publicRows.slice(from, to).map(row => expect.objectContaining({ id: row.id }));
    const first = await list(member, 1, 'match');
    expect(first).toMatchObject({ kind: 'repositories', repositories: names(0, 100), nextPage: 2 });
    expect(pages).toEqual([1, 2]);

    lastAvailablePage = 3;
    pages.length = 0;
    await expect(list(member, 2, 'match')).resolves.toMatchObject({
        kind: 'repositories', repositories: names(100, 200), nextPage: 3,
    });
    expect(pages).toEqual([1, 2, 3]);

    pages.length = 0;
    await expect(list(member, 3, 'match')).resolves.toMatchObject({
        kind: 'repositories', repositories: names(200, 205), nextPage: null,
    });
    expect(pages).toEqual([1, 2, 3]);
    await expect(list(administrator, 2, 'match')).resolves.toMatchObject({
        kind: 'repositories', repositories: [expect.objectContaining({ id: inaccessible.id }), ...names(100, 199)],
        nextPage: 3,
    });
});

it('gives a chat the key of one repository when its owner manages the App or reads the repository', async () => {
    const administrator = await createAccount('member');
    const reader = await createAccount('member');
    const stranger = await createAccount('member');
    const team = await db.team.create({ data: { name: 'Chat rule' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: administrator, role: 'admin' },
        { teamId: team.id, accountId: reader, role: 'member' },
        { teamId: team.id, accountId: stranger, role: 'member' },
    ] });
    const installation = await createVerifiedInstallation({ ownerTeamId: team.id, createdByAccountId: administrator });
    serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY, PUBLIC_REPOSITORY],
        readers: { 'Acme/secret': [await linkedGitHubUserId(reader)] } });
    const issue = (requesterAccountId: string, repositoryId = 99) => issueGitHubChannelRepositoryCredential({
        requesterAccountId, machineId: `computer-of-${requesterAccountId}`, installationId: installation.id, repositoryId,
        signal: new AbortController().signal });

    await expect(issue(stranger)).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    await expect(issue(reader)).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });
    // The administrator's chat goes on without a GitHub account that reads the repository.
    await expect(issue(administrator)).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });
    await expect(issue(administrator, 97)).resolves.toEqual({ ok: false, code: 'github_repository_unavailable' });
    // A chat somebody leaves behind follows their role at the next key.
    await db.teamMembership.updateMany({ where: { teamId: team.id, accountId: administrator }, data: { role: 'member' } });
    await expect(issue(administrator)).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
});

it('compares the GitHub account id, not its name, and keeps an unanswered question apart from a no', async () => {
    const administrator = await createAccount('owner');
    const reader = await createAccount('member');
    const installation = await createVerifiedInstallation({ ownerTeamId: null, createdByAccountId: administrator });
    const readers = { 'Acme/secret': [await linkedGitHubUserId(reader)] };
    const issue = () => issueGitHubAppCloneCredential({ requesterAccountId: reader, machineId: 'controller',
        installationId: installation.id, repositoryId: 99, signal: new AbortController().signal });
    const lookUp = () => listGitHubAppCloneSources({ requesterAccountId: reader, authentication: PRESENT_USER,
        input: { kind: 'repositories', installationId: installation.id, search: 'Acme/secret' },
        signal: new AbortController().signal });

    serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY], readers, answeredUserId: 1 });
    await expect(issue()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    await expect(lookUp()).resolves.toMatchObject({ repositories: [] });

    serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY], readers });
    const answered = githubMocks.installationOctokit.getMockImplementation()!;
    githubMocks.installationOctokit.mockImplementation(function (options: { auth: string }) {
        const client = answered(options);
        return { request: async (route: string, request: Record<string, unknown>) => {
            if (route.endsWith('/permission')) throw Object.assign(new Error('Unavailable'), { status: 502 });
            return client.request(route, request);
        } };
    });
    await expect(issue()).resolves.toEqual({ ok: false, code: 'github_credential_unavailable' });
    await expect(lookUp()).resolves.toEqual({ ok: false, code: 'github_credential_unavailable' });

    // An identity linked from another GitHub host carries that host's ids, not github.com's.
    serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY], readers });
    vi.stubEnv('GITHUB_API_USER_URL', 'https://github.enterprise.example/api/v3/user');
    try {
        await expect(issue()).resolves.toEqual({ ok: false, code: 'github_account_access_required' });
    } finally { vi.unstubAllEnvs(); }
});

it('accepts the GitHub account linked by signing in with a managed App', async () => {
    const administrator = await createAccount('owner');
    const reader = await createAccount('member');
    const installation = await createVerifiedInstallation({ ownerTeamId: null, createdByAccountId: administrator });
    const provider = await db.identityProviderInstance.create({ data: { ownerTeamId: null, kind: 'github_app_identity',
        displayName: 'Acme GitHub', config: { v: 1, kind: 'github_app_identity' }, githubAppInstallationId: installation.id } });
    await db.accountIdentity.deleteMany({ where: { accountId: reader } });
    await db.accountIdentity.create({ data: { accountId: reader, provider: provider.id, providerUserId: '8801',
        providerLogin: 'reader', profile: { id: 8801, login: 'reader' } } });
    serveGitHubRepositories({ repositories: [PRIVATE_REPOSITORY], readers: { 'Acme/secret': [8801] } });
    await expect(issueGitHubAppCloneCredential({ requesterAccountId: reader, machineId: 'controller',
        installationId: installation.id, repositoryId: 99, signal: new AbortController().signal }))
        .resolves.toMatchObject({ ok: true });
});

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-managed-github-app-",
        initAuth: true,
        initEncrypt: true,
        initFiles: false,
    });
});

it("issues only to seated requesters of the Team App and audits the exact repository", async () => {
    const installer = await createAccount("member");
    const requester = await createAccount("member");
    const guest = await createAccount("member");
    const foreign = await createAccount("member");
    const team = await db.team.create({ data: { name: "Channels App Team" } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: installer, role: "admin" },
        { teamId: team.id, accountId: requester, role: "member" },
        { teamId: team.id, accountId: guest, role: "guest" },
    ] });
    const registrationId = "channels-app-test-registration";
    const secrets = { v: 1 as const, privateKey: "fixture-channels-private-key" };
    await db.gitHubAppRegistration.create({ data: {
        id: registrationId, ownerTeamId: team.id, createdByAccountId: installer, state: "verified",
        githubHost: "https://github.com", githubAppId: 844n, githubClientId: "Iv1.channels", githubAppSlug: "channels-team",
        config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
        encryptedSecrets: githubAppCrypto.encryptGitHubAppRegistrationSecretsV1({ registrationId, secrets }),
    } });
    const installation = await db.gitHubAppInstallation.create({ data: {
        registrationId, githubInstallationId: 845n, githubOrganizationId: 846n,
        githubOrganizationLogin: "Acme", repositorySelection: "selected", state: "verified",
    } });
    const issuer = (requesterAccountId: string, repositoryId = 99n) => issueGitHubChannelRepositoryCredential({
        requesterAccountId, machineId: "channel-owner-daemon", installationId: installation.id,
        repositoryId, signal: new AbortController().signal,
    });
    await expect(listGitHubAppCloneSources({ requesterAccountId: foreign, input: { kind: 'installations' },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toEqual({ kind: 'installations', installations: [] });
    await expect(listGitHubAppCloneSources({ requesterAccountId: foreign, input: { kind: 'repositories', installationId: installation.id },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toMatchObject({ ok: false, code: 'github_installation_unavailable' });
    await expect(listGitHubAppCloneSources({ requesterAccountId: requester, input: { kind: 'installations' },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'installations', installations: [{ id: installation.id,
            owner: { kind: 'team', teamId: team.id }, githubOrganizationLogin: 'Acme' }] });
    const directoryApp = Fastify();
    enableSchemaValidation(directoryApp);
    const directoryRoutes = directoryApp as unknown as AppFastify;
    enableAuthentication(directoryRoutes);
    registerGitHubAppCloneSourcesRoute(directoryRoutes);
    try {
        const requesterToken = await auth.createToken(requester, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const foreignToken = await auth.createToken(foreign, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const url = '/v1/identity/github-apps/clone-sources/list';
        const listed = await directoryApp.inject({ method: 'POST', url, payload: { kind: 'installations' },
            headers: { authorization: `Bearer ${requesterToken}` } });
        expect(listed.statusCode).toBe(200);
        expect(listed.json()).toMatchObject({ kind: 'installations', installations: [{ id: installation.id }] });
        const denied = await directoryApp.inject({ method: 'POST', url,
            payload: { kind: 'repositories', installationId: installation.id },
            headers: { authorization: `Bearer ${foreignToken}` } });
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ error: 'github_installation_unavailable' });
        serveGitHubRepositories({ repositories: [
            { id: 99, full_name: 'Acme/repository', default_branch: 'main', private: false },
            ...Array.from({ length: 100 }, (_, index) => ({
                id: 200 + index, full_name: `Acme/other-${index}`, default_branch: 'main', private: true })),
            { id: 501, full_name: 'Acme/target', default_branch: 'develop', private: false },
        ], readers: {} });
        const repositories = await directoryApp.inject({ method: 'POST', url,
            payload: { kind: 'repositories', installationId: installation.id },
            headers: { authorization: `Bearer ${requesterToken}` } });
        expect(repositories.statusCode, repositories.body).toBe(200);
        expect(repositories.json()).toEqual({ kind: 'repositories', repositories: [
            { id: 99, nameWithOwner: 'Acme/repository', defaultBranch: 'main', private: false },
            { id: 501, nameWithOwner: 'Acme/target', defaultBranch: 'develop', private: false },
        ], nextPage: null });
        expect(repositories.body).not.toContain('covers:');
        const searched = await directoryApp.inject({ method: 'POST', url,
            payload: { kind: 'repositories', installationId: installation.id, search: 'TARGET' },
            headers: { authorization: `Bearer ${requesterToken}` } });
        expect(searched.statusCode, searched.body).toBe(200);
        expect(searched.json()).toEqual({ kind: 'repositories', repositories: [{ id: 501,
            nameWithOwner: 'Acme/target', defaultBranch: 'develop', private: false }], nextPage: null });
        // The administrator pages through everything the App covers.
        const administratorToken = await auth.createToken(installer, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const all = await directoryApp.inject({ method: 'POST', url,
            payload: { kind: 'repositories', installationId: installation.id },
            headers: { authorization: `Bearer ${administratorToken}` } });
        expect(all.json().repositories).toHaveLength(100);
        expect(all.json().nextPage).toBe(2);
        githubMocks.appRequest.mockReset();
    } finally {
        await directoryApp.close();
    }
    const before = githubMocks.appRequest.mock.calls.length;
    await expect(issuer(guest)).resolves.toEqual({ ok: false, code: "team_seat_required" });
    await expect(issuer(foreign)).resolves.toEqual({ ok: false, code: "github_installation_unavailable" });
    await db.gitHubAppInstallation.update({ where: { id: installation.id }, data: { suspendedAt: new Date() } });
    await expect(issuer(requester)).resolves.toEqual({ ok: false, code: "github_installation_suspended" });
    await db.gitHubAppInstallation.update({ where: { id: installation.id }, data: { suspendedAt: null } });
    expect(githubMocks.appRequest).toHaveBeenCalledTimes(before);

    serveGitHubRepositories({ repositories: [{ id: 99, full_name: 'Acme/repository', default_branch: 'main', private: false }], readers: {} });
    githubMocks.appRequest.mockRejectedValueOnce(Object.assign(new Error("Validation failed"), { status: 422 }));
    await expect(issuer(requester, 100n)).resolves.toEqual({ ok: false, code: "github_repository_unavailable" });
    const expiresAt = new Date(Date.now() + 3_590_000).toISOString();
    githubMocks.appRequest.mockResolvedValueOnce({ data: { token: "covers:99", expires_at: expiresAt } });
    await expect(issuer(requester)).resolves.toMatchObject({ ok: true, credential: {
        token: "covers:99", expiresAtMs: Date.parse(expiresAt),
        githubInstallationId: "845", botLogin: "channels-team[bot]",
    } });
    expect(githubMocks.appRequest).toHaveBeenLastCalledWith("POST /app/installations/{installation_id}/access_tokens",
        expect.objectContaining({ installation_id: 845, repository_ids: [99] }));
    const events = await db.homeAdministrationEvent.findMany({ where: { targetId: registrationId } });
    expect(events).toMatchObject([{ actorAccountId: requester, action: "github_app.installation.token_issue",
        summary: { installationId: installation.id, teamId: team.id, repositoryId: "99", machineId: "channel-owner-daemon" } }]);
    expect(JSON.stringify(events)).not.toContain("covers:99");
});

it('allows an active Home requester to clone with its Home App and denies an inactive requester', async () => {
    const installer = await createAccount('owner');
    const requester = await createAccount('member');
    const inactive = await createAccount('member');
    await db.account.update({ where: { id: inactive }, data: { status: 'suspended' } });
    const registrationId = randomUUID();
    const secrets = { v: 1 as const, privateKey: 'fixture-home-clone-key' };
    await db.gitHubAppRegistration.create({ data: {
        id: registrationId, ownerTeamId: null, createdByAccountId: installer, state: 'verified',
        githubHost: 'https://github.com', githubAppId: 914n, githubClientId: 'Iv1.clone', githubAppSlug: 'home-clone',
        config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
        encryptedSecrets: githubAppCrypto.encryptGitHubAppRegistrationSecretsV1({ registrationId, secrets }),
    } });
    const installation = await db.gitHubAppInstallation.create({ data: {
        registrationId, githubInstallationId: 915n, githubOrganizationId: 916n,
        githubOrganizationLogin: 'Home', repositorySelection: 'selected', state: 'verified',
    } });
    const issue = (requesterAccountId: string) => issueGitHubAppCloneCredential({
        requesterAccountId, machineId: 'controller', installationId: installation.id,
        repositoryId: 99n, signal: new AbortController().signal,
    });
    await expect(listGitHubAppCloneSources({ requesterAccountId: inactive, input: { kind: 'installations' },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toEqual({ kind: 'installations', installations: [] });
    await expect(listGitHubAppCloneSources({ requesterAccountId: requester, input: { kind: 'installations' },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toMatchObject({ kind: 'installations', installations: [{ id: installation.id,
            owner: { kind: 'home' }, githubOrganizationLogin: 'Home' }] });
    await expect(issue(inactive)).resolves.toEqual({ ok: false, code: 'github_installation_unavailable' });
    serveGitHubRepositories({ repositories: [], readers: {} });
    await expect(issue(requester)).resolves.toEqual({ ok: false, code: 'github_repository_unavailable' });
    serveGitHubRepositories({ repositories: [{ id: 99, full_name: 'Home/repository', default_branch: 'main', private: true }],
        readers: { 'Home/repository': [await linkedGitHubUserId(requester)] } });
    await expect(issue(requester)).resolves.toMatchObject({ ok: true, credential: { token: 'covers:99' } });
    const [, minted] = githubMocks.appRequest.mock.lastCall!;
    expect(minted).toMatchObject({ repository_ids: [99], permissions: { contents: 'read' } });
    // A key from the Home's own App belongs to no Team and still shows in the Home's activity.
    const audit = await inTx(tx => listHomeAdministrationEventsInTx(tx, { targetId: registrationId }));
    expect(audit).toMatchObject({ result: { items: [{ action: 'github_app.installation.token_issue',
        summary: { installationId: installation.id, repositoryId: '99', machineId: 'controller' } }] } });
});

it('lists a verified Home installation from public metadata without opening its private key', async () => {
    const installer = await createAccount('owner');
    const requester = await createAccount('member');
    const registrationId = randomUUID();
    const secrets = { v: 1 as const, privateKey: 'fixture-home-directory-key' };
    await db.gitHubAppRegistration.create({ data: {
        id: registrationId, ownerTeamId: null, createdByAccountId: installer, state: 'verified',
        githubHost: 'https://github.com', githubAppId: 9914n, githubClientId: 'Iv1.directory', githubAppSlug: 'home-directory',
        config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
        encryptedSecrets: new Uint8Array([1, 2, 3]),
    } });
    const installation = await db.gitHubAppInstallation.create({ data: {
        registrationId, githubInstallationId: 9915n, githubOrganizationId: 9916n,
        githubOrganizationLogin: 'Home Directory', repositorySelection: 'selected', state: 'verified',
    } });
    await expect(listGitHubAppCloneSources({ requesterAccountId: requester, input: { kind: 'installations' },
        authentication: PRESENT_USER, signal: new AbortController().signal })).resolves.toEqual({ kind: 'installations', installations: [{
        id: installation.id, owner: { kind: 'home' }, githubOrganizationLogin: 'Home Directory', githubAppSlug: 'home-directory',
    }] });
});

it('hands a Team repository credential only to the proved daemon for the admitted requester', async () => {
    const installer = await createAccount('member');
    const publicKey = Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex');
    const requester = (await db.account.create({ data: { publicKey, encryptionMode: 'plain' } })).id;
    const foreign = (await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } })).id;
    const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Channels App broker Team' } });
    await db.teamMembership.createMany({ data: [
        { teamId: team.id, accountId: installer, role: 'admin' },
        { teamId: team.id, accountId: requester, role: 'member' },
    ] });
    const registrationId = randomUUID();
    const secrets = { v: 1 as const, privateKey: 'fixture-channels-broker-private-key' };
    await db.gitHubAppRegistration.create({ data: {
        id: registrationId, ownerTeamId: team.id, createdByAccountId: installer, state: 'verified',
        githubHost: 'https://github.com', githubAppId: 1844n, githubClientId: 'Iv1.channels-broker', githubAppSlug: 'channels-broker',
        config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
        encryptedSecrets: githubAppCrypto.encryptGitHubAppRegistrationSecretsV1({ registrationId, secrets }),
    } });
    const installation = await db.gitHubAppInstallation.create({ data: {
        registrationId, githubInstallationId: 1845n, githubOrganizationId: 1846n,
        githubOrganizationLogin: 'Acme', repositorySelection: 'selected', state: 'verified',
    } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    const keyPair = installationKeyPairFixture();
    await createTrustedMachineInstallation({ accountId: custodian.id, machineId, installationId, keyPair });
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    await db.machine.update({ where: { id: machineId }, data: {
        installationXWingPublicKey: Uint8Array.from(recipient.publicKey),
        metadata: encodePlainMachineStoredContent({ host: 'channels', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/custodian', happyHomeDir: '/home/custodian/.happier' }),
        daemonState: encodePlainMachineStoredContent({ status: 'running' }),
        dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
    } });
    const serverIdentityId = await getOrCreateServerIdentityId();
    const pluginId = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId;
    const materializationId = randomUUID();
    const availability = createPluginAvailabilityOperations();
    await availability.claimCollectionWriters({ accountId: custodian.id, input: { manifest: {
        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'GitHub fixture',
        engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './dist/index.js' },
        contributes: {},
    } } });
    await availability.reportMaterializations({ accountId: custodian.id, publisherMachineId: machineId, input: {
        expectedRevision: null, snapshot: { serverIdentityId, machineId, materializations: [{ serverIdentityId,
            machineId, pluginId, materializationId, version: '1.0.0', sourceClass: 'bundledFirstParty',
            portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: Date.now() }] },
    } });
    const admittedOperation = async (accountId: string, operation: 'channel' | 'worktree' | 'clone' = 'channel',
        operationHomeId = serverIdentityId) => {
        const grant = await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
            machineId, principal: { kind: 'account', accountId }, level: 'admin' }));
        expect(grant.kind).toBe('saved');
        const admission = await resolveMachineAdmission({ actorAccountId: accountId, machineId, requiredRole: 'use' });
        if (admission.kind !== 'admitted') throw new Error(admission.code);
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { tokenEpoch: true } });
        const requestId = randomUUID();
        const target = { kind: 'machine' as const, machineId };
        const action = { pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, localId: CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate };
        const input: JsonValue = operation === 'channel' ? { action, input: {} } : operation === 'clone' ? {
            serverId: operationHomeId, machineId,
            source: { kind: 'repository', selector: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'Acme/repository' }, protocol: 'https' } },
            materialization: { kind: 'clone', destinationParentPath: '/workspaces', destinationDirectoryName: 'repository',
                authentication: 'connected_account', gitHubApp: { installationId: installation.id, repositoryId: 99 } },
        } : {};
        const authorization = await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: operationHomeId, accountId, authentication: { kind: 'account', tokenEpoch: account.tokenEpoch,
                ...(operation === 'clone' ? { evidence: [{ kind: 'home_method', methodId: 'key_challenge' }] } : {}) },
            machineId, admittedMachineRole: admission.role, requestId, target,
            actionId: operation === 'channel' ? ACTION_INVOKE_ACTION_ID_V1 : operation === 'clone' ? 'projects.open' : 'scm.worktree.remove',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
            ...(operation === 'clone' ? { gitHubAppCloneSelection: { installationId: installation.id, repositoryId: 99 } } : {}),
        }, { input });
        return { authorizationToken: authorization.token, requestId };
    };
    const app = Fastify();
    enableSchemaValidation(app);
    const typed = app as unknown as AppFastify;
    enableAuthentication(typed);
    const path = GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1;
    const env = { HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_PLUGINS_GITHUB_CHANNELS_APP__ENABLED: '1' };
    registerTeamCredentialProviderBrokerRoutes(typed, typed, env);
    registerGitHubAppCloneCredentialRoute(typed);
    try {
        const token = await auth.createToken(custodian.id, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const issue = async (requesterOperation: Awaited<ReturnType<typeof admittedOperation>>, signingKey = keyPair) => {
            const body = { selection: { installationId: installation.id, repositoryId: 99 },
                materialization: { machineId, pluginId, materializationId }, requesterOperation };
            return await app.inject({ method: 'POST', url: path, payload: body, headers: {
                authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair: signingKey, machineId, installationId, path, body,
                }),
            } });
        };
        const authorized = await admittedOperation(requester);
        const unrelated = await issue(await admittedOperation(requester, 'worktree'));
        expect(unrelated.json()).toMatchObject({ ok: false, code: 'publisher_unavailable' });
        const refused = await issue(await admittedOperation(foreign));
        expect(refused.json()).toMatchObject({ ok: false, code: 'github_installation_unavailable' });
        const wrongDaemon = await issue(authorized, installationKeyPairFixture());
        expect(wrongDaemon.json()).toMatchObject({ ok: false, code: 'publisher_unavailable' });
        const readers = { 'Acme/repository': [8801] };
        serveGitHubRepositories({ repositories: [{ id: 99, full_name: 'Acme/repository', default_branch: 'main', private: true }], readers });
        const unread = await issue(authorized);
        expect(unread.statusCode).toBe(403);
        expect(unread.json()).toEqual({ ok: false, code: 'github_account_access_required' });
        await db.accountIdentity.create({ data: { accountId: requester, provider: 'github', providerUserId: '8801',
            providerLogin: 'requester', profile: { id: 8801, login: 'requester' } } });
        const issued = await issue(authorized);
        expect(issued.statusCode, issued.body).toBe(200);
        expect(issued.headers['cache-control']).toBe('no-store');
        expect(issued.body).not.toContain('covers:99');
        const result = GitHubChannelRepositoryCredentialResponseV1Schema.parse(issued.json());
        if (!result.ok) throw new Error(result.code);

        serveGitHubRepositories({ repositories: [{ id: 99, full_name: 'Acme/repository', default_branch: 'main', private: true }],
            readers: { 'Acme/repository': [8802] } });
        const cloneBody = { selection: { installationId: installation.id, repositoryId: 99 },
            controllerMachineId: machineId, targetMachineId: machineId, requesterOperation: await admittedOperation(requester, 'clone') };
        const unprovedClone = await app.inject({ method: 'POST', url: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
            payload: cloneBody, headers: { authorization: `Bearer ${token}` } });
        expect(unprovedClone.json()).toMatchObject({ ok: false, code: 'requester_unavailable' });
        const requestClone = (body = cloneBody) => app.inject({ method: 'POST', url: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
            payload: body, headers: { authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId, installationId, path: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, body,
                }) } });
        const withoutAccess = await requestClone();
        expect(withoutAccess.statusCode).toBe(403);
        expect(withoutAccess.json()).toEqual({ ok: false, code: 'github_account_access_required' });
        await db.accountIdentity.updateMany({ where: { accountId: installer, provider: 'github' }, data: { providerUserId: '8802' } });
        const sharedProject = await inTx(tx => createProjectSourceInTx(tx, installer, {
            serverId: serverIdentityId, requestKey: randomUUID(), name: 'Team repository for clone',
            owner: { kind: 'team', teamId: team.id },
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'Acme/repository' }, protocol: 'https' },
        }, PRESENT_USER));
        expect(sharedProject).toMatchObject({ ok: true });
        vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1');
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        const otherHomeBody = { ...cloneBody, requesterOperation: await admittedOperation(requester, 'clone', 'srv_otherCloneFixture') };
        const otherHomeClone = await app.inject({ method: 'POST', url: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
            payload: otherHomeBody, headers: { authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId, installationId, path: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, body: otherHomeBody,
                }) } });
        expect(otherHomeClone.json()).toMatchObject({ ok: false, code: 'requester_unavailable' });
        const clone = await requestClone();
        expect(clone.statusCode, clone.body).toBe(200);
        const otherRegistrationId = randomUUID();
        await db.gitHubAppRegistration.create({ data: {
            id: otherRegistrationId, ownerTeamId: team.id, createdByAccountId: installer, state: 'verified',
            githubHost: 'https://github.com', githubAppId: 1944n, githubClientId: 'Iv1.other-app', githubAppSlug: 'other-app',
            config: githubAppCrypto.createGitHubAppRegistrationConfigV1(secrets),
            encryptedSecrets: githubAppCrypto.encryptGitHubAppRegistrationSecretsV1({
                registrationId: otherRegistrationId, secrets,
            }),
        } });
        const otherInstallation = await db.gitHubAppInstallation.create({ data: {
            registrationId: otherRegistrationId, githubInstallationId: 1945n, githubOrganizationId: 1846n,
            githubOrganizationLogin: 'Acme', repositorySelection: 'selected', state: 'verified',
        } });
        const substitutions = [
            { body: { ...cloneBody, selection: { ...cloneBody.selection, installationId: otherInstallation.id } },
                code: 'requester_unavailable' },
            { body: { ...cloneBody, selection: { ...cloneBody.selection, repositoryId: 100 } },
                code: 'requester_unavailable' },
            { body: { ...cloneBody, targetMachineId: randomUUID() }, code: 'target_unavailable' },
        ];
        for (const { body, code } of substitutions) {
            githubMocks.appRequest.mockClear();
            const refusedClone = await requestClone(body);
            expect(refusedClone.statusCode).toBe(403);
            expect(refusedClone.json()).toEqual({ ok: false, code });
            expect(githubMocks.appRequest).not.toHaveBeenCalled();
        }
        expect(clone.body).not.toContain('covers:99');
        const cloneResult = GitHubAppCloneCredentialResponseV1Schema.parse(clone.json());
        if (!cloneResult.ok) throw new Error(cloneResult.code);
        const open = async (sealed: string, route: string) => {
            const opened = await openXWingBoxV1WithPortableKem({
                envelope: Buffer.from(sealed, 'base64'), recipient, purpose: 'team-credential', context: new TextEncoder().encode(route),
            });
            if (!opened) throw new Error(`Missing installation-sealed credential for ${route}`);
            return JSON.parse(new TextDecoder().decode(opened));
        };
        await expect(open(cloneResult.sealedCredential, GITHUB_APP_CLONE_CREDENTIAL_PATH_V1)).resolves.toMatchObject({ token: 'covers:99' });
        await expect(open(result.sealedCredential, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1)).resolves.toMatchObject({ token: 'covers:99',
            githubInstallationId: '1845', botLogin: 'channels-broker[bot]' });
        const recoverySecret = randomBytes(32);
        const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)))
            .toString('base64url');
        const receiver = await createXWingDraft11Recipient(randomBytes(32));
        const target = { v: 1 as const, homeId: serverIdentityId, accountId: requester, machineId: randomUUID(),
            installationId: randomUUID(), installationMlDsa65Pk: Buffer.from(installationKeyPairFixture().publicKey).toString('base64url'),
            installationXWingPk: Buffer.from(receiver.publicKey).toString('base64url') };
        const targetBinding = await signMachineInstallationBindingV1({ payload: target, recoverySecret, accountMlDsa65Pk, randomBytes });
        const controllerBinding = await signMachineInstallationBindingV1({
            payload: { ...target, machineId, installationId, installationMlDsa65Pk: Buffer.from(keyPair.publicKey).toString('base64url'),
                installationXWingPk: Buffer.from(recipient.publicKey).toString('base64url') },
            recoverySecret, accountMlDsa65Pk, randomBytes,
        });
        if (!targetBinding || !controllerBinding) throw new Error('Failed to sign recipient fixture');
        const restrictedBinding = signMachineInstallationBindingV3({ payload: target, approver: controllerBinding,
            approverInstallationSecretKey: keyPair.secretKey, signMessage: signMachineInstallationMessage });
        const deliver = (purpose: 'clone' | 'channels', binding: unknown) =>
            issueGitHubRepositoryCredentialToInstallation({
                purpose,
                recipient: { expected: target, accountMlDsa65Pk, binding },
                issue: (machineId, credentialPurpose) => {
                    const input = {
                        requesterAccountId: requester, machineId, installationId: installation.id, repositoryId: 99,
                        signal: new AbortController().signal,
                    };
                    return credentialPurpose === 'clone' ? issueGitHubAppCloneCredential({
                        ...input, authentication: {
                            authenticationAuthority: 'present_user',
                            authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
                        },
                    }) : issueGitHubChannelRepositoryCredential(input);
                },
            });
        serveGitHubRepositories({ repositories: [{ id: 99, full_name: 'Acme/repository', default_branch: 'main', private: true }],
            readers: { 'Acme/repository': [8801] } });
        const cloneContext = new TextEncoder().encode(GITHUB_APP_CLONE_CREDENTIAL_PATH_V1);
        const channelContext = new TextEncoder().encode(GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1);
        for (const [purpose, context, otherContext] of [
            ['clone', cloneContext, channelContext],
            ['channels', channelContext, cloneContext],
        ] as const) {
            for (const binding of [targetBinding, restrictedBinding]) {
                const delivered = await deliver(purpose, binding);
                if (!delivered.ok) throw new Error(delivered.code);
                expect(JSON.stringify(delivered)).not.toContain('covers:99');
                const envelope = Buffer.from(delivered.sealedCredential, 'base64');
                const opened = await openXWingBoxV1WithPortableKem({ envelope, recipient: receiver, purpose: 'team-credential', context });
                if (!opened) throw new Error('The verified installation could not open the credential');
                expect(JSON.parse(new TextDecoder().decode(opened))).toMatchObject({ token: 'covers:99' });
                await expect(openXWingBoxV1WithPortableKem({ envelope, recipient, purpose: 'team-credential', context })).resolves.toBeNull();
                await expect(openXWingBoxV1WithPortableKem({
                    envelope, recipient: receiver, purpose: 'team-credential', context: otherContext,
                })).resolves.toBeNull();
            }
        }
        githubMocks.appRequest.mockClear();
        await expect(deliver('clone', controllerBinding)).resolves.toEqual({ ok: false, code: 'target_unavailable' });
        await expect(deliver('channels', { ...restrictedBinding, installationXWingPk: controllerBinding.installationXWingPk }))
            .resolves.toEqual({ ok: false, code: 'target_unavailable' });
        expect(githubMocks.appRequest).not.toHaveBeenCalled();
        const foreignBody = { ...cloneBody, requesterOperation: await admittedOperation(foreign, 'clone') };
        const foreignClone = await app.inject({ method: 'POST', url: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1,
            payload: foreignBody, headers: { authorization: `Bearer ${token}`,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                    keyPair, machineId, installationId, path: GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, body: foreignBody,
                }) } });
        expect(foreignClone.json()).toMatchObject({ ok: false, code: 'github_installation_unavailable' });
        const events = await db.homeAdministrationEvent.findMany({ where: { targetId: registrationId } });
        expect(events).toMatchObject([
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId } },
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId } },
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId: target.machineId } },
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId: target.machineId } },
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId: target.machineId } },
            { actorAccountId: requester, action: 'github_app.installation.token_issue', summary: { machineId: target.machineId } },
        ]);
        expect(JSON.stringify(events)).not.toContain('covers:99');
    } finally {
        vi.unstubAllEnvs();
        await app.close();
        await db.machine.delete({ where: { id: machineId } });
    }
});

it("returns a conflict when the same GitHub App is registered twice", async () => {
    const actorAccountId = await createAccount();
    const token = await auth.createToken(actorAccountId, undefined, { signIn: { none: "readiness" },
        kind: "account", authority: "present_user" });
    const app = Fastify();
    enableSchemaValidation(app);
    const typed = app as unknown as AppFastify;
    enableAuthentication(typed);
    registerManagedGitHubAppRoutes(typed);
    try {
        const create = () => app.inject({ method: "POST", url: "/v1/identity/github-apps/create",
            headers: { authorization: `Bearer ${token}` },
            payload: { owner: { kind: "home" }, githubHost: "https://github.com",
                githubAppId: "440", githubClientId: "fixture-440", secrets: { privateKey: "fixture-key" } } });
        const first = await create();
        expect(first.statusCode).toBe(200);
        const duplicate = await create();
        expect(duplicate.statusCode).toBe(409);
        expect(duplicate.json()).toEqual({ error: "github_app_already_registered" });
        await expect(db.gitHubAppRegistration.count({ where: { githubAppId: 440n } })).resolves.toBe(1);
    } finally {
        await app.close();
    }
});

it.each(["https://api.happier.dev", "https://api-alpha.happier.dev"])(
    "refuses GitHub App key writes at %s before the manifest exchange",
    async (origin) => {
        vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", "https://own-home.example.test");
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://own-home.example.test");
        const actorAccountId = await createAccount();
        const token = await auth.createToken(actorAccountId, undefined, { signIn: { none: "readiness" },
            kind: "account", authority: "present_user" });
        const app = Fastify();
        enableSchemaValidation(app);
        const typed = app as unknown as AppFastify;
        enableAuthentication(typed);
        registerManagedGitHubAppRoutes(typed);
        const fetch = vi.fn(async () => Response.json({
            id: 443, slug: "fixture-443", client_id: "fixture-443", client_secret: "fixture-secret",
            pem: "fixture-key", owner: { id: 69, login: "fixture-owner" },
        }));
        const outbound = vi.spyOn(outboundIdentityFetch, "createOutboundIdentityFetch")
            .mockReturnValue({ fetch, close: async () => {} });
        const owner = { kind: "home" } as const;
        const create = (githubAppId: string) => app.inject({ method: "POST", url: "/v1/identity/github-apps/create",
            headers: { authorization: `Bearer ${token}` },
            payload: { owner, githubHost: "https://github.com", githubAppId,
                githubClientId: "fixture-app", secrets: { privateKey: "fixture-key" } } });
        const start = () => app.inject({ method: "POST", url: "/v1/identity/github-apps/manifest-setup/start",
            headers: { authorization: `Bearer ${token}` },
            payload: { owner, appName: "Fixture App", githubOwner: { kind: "account" } } });
        try {
            expect((await start()).statusCode).toBe(200);
            const first = await create("440");
            expect(first.statusCode).toBe(200);
            const { id, revision } = first.json().registration;

            vi.stubEnv("HAPPIER_CANONICAL_SERVER_URL", origin);
            const update = await app.inject({ method: "POST", url: "/v1/identity/github-apps/update",
                headers: { authorization: `Bearer ${token}` },
                payload: { owner, registrationId: id, expectedRevision: revision,
                    patch: { secrets: { privateKey: "replacement-key" } } } });

            for (const response of [await start(), await create("441"), update]) {
                expect.soft(response.statusCode).toBe(503);
                expect.soft(response.json()).toEqual({ error: "broker_operation_unavailable" });
            }
            const completed = await completeGitHubAppManifestSetup({
                actorAccountId, owner, code: "fixture-code", env: process.env,
            });
            expect.soft(completed).toEqual({ status: "broker_operation_unavailable" });
            expect.soft(fetch).not.toHaveBeenCalled();
            await expect(db.gitHubAppRegistration.findMany({
                select: { githubAppId: true, revision: true },
            })).resolves.toEqual([{ githubAppId: 440n, revision }]);
        } finally {
            outbound.mockRestore();
            vi.unstubAllEnvs();
            await app.close();
        }
    },
);

it("returns the same duplicate App result from the manifest callback owner", async () => {
    const actorAccountId = await createAccount();
    const outbound = vi.spyOn(outboundIdentityFetch, "createOutboundIdentityFetch").mockReturnValue({
        fetch: async () => Response.json({
            id: 443, slug: "fixture-443", client_id: "fixture-443", client_secret: "fixture-secret",
            pem: "fixture-key", owner: { id: 69, login: "fixture-owner" },
        }),
        close: async () => {},
    });
    try {
        const params = { actorAccountId, owner: { kind: "home" } as const, code: "fixture-code", env: {} };
        await expect(completeGitHubAppManifestSetup(params)).resolves.toMatchObject({ status: "created" });
        await expect(completeGitHubAppManifestSetup(params)).resolves.toEqual({ status: "github_app_already_registered" });
    } finally {
        outbound.mockRestore();
    }
});

it("keeps a registration id collision distinct from a GitHub App conflict", async () => {
    const actorAccountId = await createAccount();
    const params = { actorAccountId, owner: { kind: "home" } as const, registrationId: randomUUID() };
    const register = (githubAppId: bigint) => createGitHubAppRegistration({
        ...params, input: { githubHost: "https://github.com", githubAppId, githubClientId: `fixture-${githubAppId}`,
            secrets: { v: 1, privateKey: "fixture-key" } },
    });
    await expect(register(441n)).resolves.toMatchObject({ status: "created" });
    await expect(register(442n)).rejects.toMatchObject({ code: "P2002" });
});

it("reads and decrypts only the selected registration through the authenticated App list route", async () => {
    const actorAccountId = await createAccount();
    const memberId = await createAccount("member");
    const owner = { kind: "home" as const };
    const registrations = await Promise.all([441, 442, 443].map(async githubAppId => {
        const result = await createGitHubAppRegistration({ actorAccountId, owner, input: {
            githubHost: "https://github.com", githubAppId: BigInt(githubAppId), githubClientId: `client-${githubAppId}`,
            secrets: { v: 1, privateKey: "fixture-private-key" },
        } });
        if (result.status !== "created") throw new Error(result.status);
        return result.registration;
    }));
    const installations = await Promise.all([0, 0, 1, 2].map((index, sequence) => db.gitHubAppInstallation.create({
        data: { registrationId: registrations[index]!.id, githubInstallationId: BigInt(440 + sequence),
            githubOrganizationId: BigInt(450 + sequence), githubOrganizationLogin: `test-${sequence}`,
            repositorySelection: "all", state: "verified", verifiedPermissions: {}, verifiedEvents: [] },
    })));
    const selectedId = registrations[0]!.id;
    const app = Fastify();
    enableSchemaValidation(app);
    const typed = app as unknown as AppFastify;
    enableAuthentication(typed);
    registerManagedGitHubAppRoutes(typed);
    const decrypt = vi.spyOn(githubAppCrypto, "decryptGitHubAppRegistrationSecretsV1");
    try {
        const list = async (accountId: string, selection = "") => {
            const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" },
                kind: "account", authority: "present_user" });
            return await app.inject({ method: "POST", url: `/v1/identity/github-apps/list${selection}`,
                payload: { owner }, headers: { authorization: `Bearer ${token}` } });
        };
        const complete = await list(actorAccountId);
        expect(complete.statusCode, complete.body).toBe(200);
        expect(ManagedGitHubAppsListOutputV1Schema.parse(complete.json())).toMatchObject({
            registrations: expect.any(Array), installations: expect.any(Array),
        });
        expect(complete.json().registrations).toHaveLength(3);
        expect(complete.json().installations).toHaveLength(4);
        expect(decrypt).toHaveBeenCalledTimes(3);
        decrypt.mockClear();
        const exact = await list(actorAccountId, `?registrationId=${selectedId}`);
        expect(exact.statusCode).toBe(200);
        const projected = ManagedGitHubAppsListOutputV1Schema.parse(exact.json());
        expect(projected.registrations.map(row => row.id)).toEqual([selectedId]);
        expect(projected.installations.map(row => row.id).sort()).toEqual(installations.slice(0, 2).map(row => row.id).sort());
        expect(decrypt.mock.calls.map(([row]) => row.registrationId)).toEqual([selectedId]);
        decrypt.mockClear();
        const refused = await list(memberId, `?registrationId=${selectedId}`);
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: "github_app_forbidden" });
        expect(decrypt).not.toHaveBeenCalled();
    } finally {
        decrypt.mockRestore();
        await app.close();
    }
});

beforeEach(() => {
    githubMocks.app.mockImplementation(function () { return { octokit: { request: githubMocks.appRequest } }; });
    githubMocks.installationOctokit.mockImplementation(function () { return { request: githubMocks.installationRequest }; });
    githubMocks.appRequest.mockImplementation(async (route: string) => ({
        data: route.startsWith("POST ")
            ? { token: "installation-token" }
            : {
                id: 301,
                app_id: 44,
                account: { id: 401, login: "Acme", type: "Organization" },
                repository_selection: "selected",
                permissions: { members: "read" },
                events: [],
                suspended_at: null,
            },
    }));
    githubMocks.installationRequest.mockImplementation(async (_route: string, input: { username: string }) => ({
        data: {
            state: "active",
            role: "admin",
            user: { id: Number(input.username.replace("github-admin-", "")) + 500 },
        },
    }));
});
afterAll(async () => await harness.close());
afterEach(async () => {
    await db.homeAdministrationEvent.deleteMany({});
    await db.teamDirectorySource.deleteMany({});
    await db.teamIdentityConnection.deleteMany({});
    await db.identityProviderInstance.deleteMany({});
    await db.gitHubAppInstallation.deleteMany({});
    await db.gitHubAppRegistration.deleteMany({});
    await db.session.deleteMany({});
    await db.projectSource.deleteMany({});
    await db.teamMembership.deleteMany({});
    await db.team.deleteMany({});
    await db.accountIdentity.deleteMany({});
    await db.accountPasswordCredential.deleteMany({});
    await db.account.deleteMany({});
    await db.homeGovernancePolicy.deleteMany({});
});

describe("managed GitHub App registration lifecycle", () => {
    it("requires an exact Home-approved origin for a Home-owned GitHub Enterprise App", async () => {
        const actorAccountId = await createAccount("owner");
        const input = {
            githubHost: "https://github.home-enterprise.example",
            githubAppId: 44n,
            githubClientId: "Iv1.home-enterprise",
            secrets: { v: 1 as const, privateKey: "home-enterprise-private-key" },
        };

        await expect(createGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "home" },
            input,
        })).resolves.toEqual({ status: "github_enterprise_origin_not_approved" });

        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [input.githubHost],
                },
            },
        });

        await expect(createGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "home" },
            input,
        })).resolves.toMatchObject({
            status: "created",
            registration: { owner: { kind: "home" }, githubHost: input.githubHost },
        });
    });

    it("invalidates a Team when its Home-owned GitHub App registration changes", async () => {
        const actorAccountId = await createAccount("owner");
        const directoryMemberAccountId = await createAccount("member");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 144n,
                githubClientId: "Iv1.shared-home-app",
                secrets: { v: 1, privateKey: "shared-home-private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const team = await db.team.create({ data: { name: "Shared Home GitHub consumer" } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: actorAccountId, role: "owner", status: "active" },
        });
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: created.registration.id,
                githubInstallationId: 145n,
                githubOrganizationId: 146n,
                githubOrganizationLogin: "SharedHome",
                repositorySelection: "all",
                state: "verified",
            },
        });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: null,
                kind: "github_app_identity",
                displayName: "SharedHome GitHub",
                config: { v: 1, kind: "github_app_identity" },
                githubAppInstallationId: installation.id,
            },
        });
        const identityConnection = await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                externalReference: {
                    v: 1,
                    kind: "github_app_identity",
                    installationId: installation.id,
                },
                settings: {
                    v: 1,
                    kind: "github_app_identity",
                    organizationLogin: "SharedHome",
                },
            },
        });
        await db.teamIdentityConnection.create({ data: {
            teamId: null,
            providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "SharedHome" },
        } });
        const directoryTeam = await db.team.create({ data: { name: "Shared Home GitHub directory consumer" } });
        await db.teamMembership.create({
            data: {
                teamId: directoryTeam.id,
                accountId: directoryMemberAccountId,
                role: "member",
                status: "active",
            },
        });
        const directorySource = await db.teamDirectorySource.create({
            data: {
                teamId: directoryTeam.id,
                kind: "github_organization",
                state: "active",
                displayName: "SharedHome directory",
                externalSourceKey: "github:shared-home",
                bindingConfig: {
                    v: 1,
                    kind: "github_organization",
                    githubOrganizationLogin: "SharedHome",
                },
                githubAppInstallationId: installation.id,
            },
        });

        await db.teamIdentityConnection.create({ data: {
            teamId: null,
            providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "SharedHome" },
        } });

        const listed = await listGitHubAppRegistrations({
            actorAccountId,
            owner: { kind: "home" },
        });
        expect(listed).toMatchObject({
            status: "ready",
            installations: [{
                id: installation.id,
                teamConsumers: [
                    {
                        team: { id: team.id, name: "Shared Home GitHub consumer" },
                        binding: {
                            kind: "identity_connection",
                            id: identityConnection.id,
                            providerInstanceId: provider.id,
                            enabled: false,
                        },
                    },
                    {
                        team: { id: directoryTeam.id, name: "Shared Home GitHub directory consumer" },
                        binding: {
                            kind: "directory_source",
                            id: directorySource.id,
                            state: "active",
                        },
                    },
                ],
            }],
        });

        await expect(updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: created.registration.revision,
            patch: { githubAppSlug: "shared-home" },
        })).resolves.toMatchObject({ status: "updated" });

        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actorAccountId,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: expect.any(Number) });
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: directoryMemberAccountId,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: expect.any(Number) });
    });

    it("separates enabled requirements from draft setup and paused-source repair requirements", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 180n,
                githubClientId: "Iv1.home-signin",
                secrets: { v: 1, privateKey: "home-signin-private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: created.registration.id,
                githubInstallationId: 181n,
                githubOrganizationId: 182n,
                githubOrganizationLogin: "HomeSignIn",
                repositorySelection: "all",
                state: "verified",
                verifiedPermissions: {},
                verifiedEvents: [],
            },
        });
        // A disabled Home provider still needs setup guidance, but is not a current consumer.
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: null,
                kind: "github_app_identity",
                displayName: "HomeSignIn GitHub",
                config: { v: 1, kind: "github_app_identity" },
                githubAppInstallationId: installation.id,
            },
        });

        await expect(listGitHubAppRegistrations({
            actorAccountId,
            owner: { kind: "home" },
        })).resolves.toMatchObject({
            status: "ready",
            installations: [{
                id: installation.id,
                teamConsumers: [],
                requirements: { permissions: {}, events: [], missingPermissions: [], missingEvents: [] },
                prospectiveRequirements: {
                    permissions: { members: "read" },
                    missingPermissions: [{ permission: "members", required: "read" }],
                },
            }],
        });

        // Home sign-in has no Team connection: enabling the provider is sufficient.
        await db.identityProviderInstance.update({ where: { id: provider.id }, data: { enabled: true } });
        const consumerTeam = await db.team.create({ data: { name: "Shared sign-in Team" } });
        const teamConnection = await db.teamIdentityConnection.create({ data: {
            teamId: consumerTeam.id,
            providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "HomeSignIn" },
        } });
        await db.teamIdentityConnection.create({ data: {
            teamId: null,
            providerInstanceId: provider.id,
            externalReference: { v: 1, kind: "github_app_identity", installationId: installation.id },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "HomeSignIn" },
            enabled: true,
        } });
        await expect(listGitHubAppRegistrations({ actorAccountId, owner: { kind: "home" } }))
            .resolves.toMatchObject({ installations: [{
                teamConsumers: [{
                    team: { id: consumerTeam.id, name: consumerTeam.name },
                    binding: { kind: "identity_connection", id: teamConnection.id, providerInstanceId: provider.id, enabled: false },
                }],
                requirements: { permissions: { members: "read" } },
                prospectiveRequirements: { permissions: { members: "read" } },
            }] });

        await db.teamIdentityConnection.deleteMany({ where: { providerInstanceId: provider.id } });
        await db.identityProviderInstance.delete({ where: { id: provider.id } });
        const team = await db.team.create({ data: { name: "Paused directory" } });
        const source = await db.teamDirectorySource.create({ data: {
            teamId: team.id,
            kind: "github_organization",
            state: "paused",
            displayName: "Paused GitHub directory",
            externalSourceKey: "github:paused",
            bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "HomeSignIn" },
            githubAppInstallationId: installation.id,
        } });
        await expect(listGitHubAppRegistrations({ actorAccountId, owner: { kind: "home" } }))
            .resolves.toMatchObject({ installations: [{
                requirements: { permissions: {}, events: [], missingPermissions: [], missingEvents: [] },
                prospectiveRequirements: { permissions: { members: "read" } },
            }] });
        await db.teamDirectorySource.update({ where: { id: source.id }, data: { state: "active" } });
        await expect(listGitHubAppRegistrations({ actorAccountId, owner: { kind: "home" } }))
            .resolves.toMatchObject({ installations: [{ requirements: { permissions: { members: "read" } } }] });
    });

    it("withdraws verification, identity, and directory readiness when Home removes a GHES origin", async () => {
        const actorAccountId = await createAccount("owner");
        const githubHost = "https://github.current-origin.example";
        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [githubHost],
                },
            },
        });
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost,
                githubAppId: 44n,
                githubClientId: "Iv1.current-origin",
                secrets: {
                    v: 1,
                    clientSecret: "current-origin-client-secret",
                    privateKey: "current-origin-private-key",
                },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const network = await inTx(async (tx) => await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: process.env,
            timeoutSeconds: 30,
        }));
        githubMocks.installationRequest.mockResolvedValue({
            data: { state: "active", role: "admin", user: { id: 900 } },
        });
        const verified = await verifyGitHubAppInstallationWithAdministratorProfile({
            actorAccountId,
            owner: { kind: "home" },
            registrationId: created.registration.id,
            expectedRegistrationRevision: created.registration.revision,
            expectedRegistrationSecurityRevision: created.registration.securityRevision,
            expectedInstallationRevision: 0,
            expectedNetworkPolicyFingerprint: network.fingerprint,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            administrator: { githubUserId: 900n, githubUserLogin: "enterprise-admin" },
        });
        if (verified.status !== "verified") throw new Error("expected verified installation");
        const providerRow = await db.identityProviderInstance.findFirstOrThrow({
            where: { githubAppInstallationId: verified.installation.id },
        });
        const provider = await inTx(async (tx) => await readIdentityProviderInstanceInTx(tx, {
            id: providerRow.id,
            owner: { kind: "home" },
        }));
        if (provider.status !== "ready") throw new Error("expected ready identity provider");
        const team = await db.team.create({ data: { name: "Current-origin directory" } });
        const source = await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "github_organization",
                state: "initializing",
                displayName: "Current-origin directory",
                externalSourceKey: "github:current-origin",
                bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "Acme" },
                githubAppInstallationId: verified.installation.id,
            },
        });
        await expect(inTx(async (tx) => await isManagedGitHubIdentityProviderAvailableForConnectionInTx(tx, {
            env: process.env,
            context: { kind: "home" },
            provider: provider.instance,
        }))).resolves.toBe(true);
        await expect(beginManagedGitHubDirectoryRead({ directorySourceId: source.id }))
            .resolves.toMatchObject({ ok: true });
        const appRequestCountBeforeWithdrawal = githubMocks.appRequest.mock.calls.length;
        const installationRequestCountBeforeWithdrawal = githubMocks.installationRequest.mock.calls.length;

        await db.homeGovernancePolicy.update({
            where: { id: "home" },
            data: {
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: [],
                },
            },
        });

        await expect(updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: 2,
            patch: { githubAppSlug: "still-current" },
        })).resolves.toEqual({ status: "github_enterprise_origin_not_approved" });
        await expect(verifyGitHubAppInstallationWithAdministratorProfile({
            actorAccountId,
            owner: { kind: "home" },
            registrationId: created.registration.id,
            expectedRegistrationRevision: 2,
            expectedRegistrationSecurityRevision: created.registration.securityRevision,
            expectedInstallationRevision: 1,
            expectedNetworkPolicyFingerprint: network.fingerprint,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            administrator: { githubUserId: 900n, githubUserLogin: "enterprise-admin" },
        })).resolves.toEqual({ status: "github_enterprise_origin_not_approved" });
        await expect(inTx(async (tx) => await isManagedGitHubIdentityProviderAvailableForConnectionInTx(tx, {
            env: process.env,
            context: { kind: "home" },
            provider: provider.instance,
        }))).resolves.toBe(false);
        await expect(beginManagedGitHubDirectoryRead({ directorySourceId: source.id }))
            .resolves.toEqual({ ok: false, code: "installation_unavailable" });
        expect(githubMocks.appRequest).toHaveBeenCalledTimes(appRequestCountBeforeWithdrawal);
        expect(githubMocks.installationRequest).toHaveBeenCalledTimes(installationRequestCountBeforeWithdrawal);
    });

    it("holds a restricted Team's own App management to the Team's accepted credential", async () => {
        const actorAccountId = await createAccount("member");
        await db.accountIdentity.create({
            data: {
                accountId: actorAccountId,
                provider: "email",
                providerUserId: `restricted-admin-${actorAccountId}@example.test`,
                profile: {},
            },
        });
        await db.accountPasswordCredential.create({
            data: {
                accountId: actorAccountId,
                credential: {
                    v: 1,
                    kind: "password_verifier",
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode("restricted admin factor")) },
                },
            },
        });
        const team = await db.team.create({
            data: {
                name: "Restricted identity administration",
                authenticationPolicy: { v: 1, mode: "restricted", accepted: [ACCEPTED_EMAIL_PASSWORD] },
            },
        });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: actorAccountId, role: "owner" } });
        const owner = { kind: "team" as const, teamId: team.id };
        const unqualified = {
            env: { ...process.env, ...HOME_OFFERS_EMAIL_PASSWORD },
            authenticationAuthority: "present_user" as const,
        };
        const qualified = { ...unqualified, authenticationEvidence: EMAIL_PASSWORD_EVIDENCE };
        const input = {
            githubHost: "https://github.com",
            githubAppId: 63n,
            githubClientId: "Iv1.restricted",
            secrets: { v: 1 as const, privateKey: "restricted-private-key" },
        };

        // The actor IS this Team's owner; only the credential the restricted
        // policy accepts is missing. That is a recoverable authentication
        // outcome, so it travels as itself rather than collapsing into the
        // capability refusal a non-administrator gets.
        await expect(createGitHubAppRegistration({ ...unqualified, actorAccountId, owner, input }))
            .resolves.toEqual({ status: "team_authentication_required" });
        await expect(db.gitHubAppRegistration.count()).resolves.toBe(0);
        await expect(listGitHubAppRegistrations({ ...unqualified, actorAccountId, owner }))
            .resolves.toEqual({ status: "team_authentication_required" });

        const created = await createGitHubAppRegistration({ ...qualified, actorAccountId, owner, input });
        expect(created).toMatchObject({ status: "created", registration: { githubAppId: 63n } });
        if (created.status !== "created") throw new Error("expected created registration");
        await expect(listGitHubAppRegistrations({ ...qualified, actorAccountId, owner }))
            .resolves.toMatchObject({ status: "ready", registrations: [{ githubAppId: 63n }] });
        await expect(updateGitHubAppRegistration({
            ...unqualified,
            actorAccountId,
            owner,
            registrationId: created.registration.id,
            expectedRevision: created.registration.revision,
            patch: { githubAppSlug: "unqualified-edit" },
        })).resolves.toEqual({ status: "team_authentication_required" });
        await expect(db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: created.registration.id } }))
            .resolves.toMatchObject({ revision: 1, githubAppSlug: null });

        // Home-owned management is a separate authority and never consumes a
        // Team's credential policy.
        const homeAdminAccountId = await createAccount("owner");
        await expect(createHomeGitHubAppRegistration({
            actorAccountId: homeAdminAccountId,
            input: { ...input, githubAppId: 64n, githubClientId: "Iv1.home-unqualified" },
        })).resolves.toMatchObject({ status: "created" });
    });

    it("lets a current Team administrator create and list only its Team-owned Apps", async () => {
        const actorAccountId = await createAccount("member");
        const otherActorAccountId = await createAccount("member");
        const team = await db.team.create({ data: { name: "Managed identity" } });
        const otherTeam = await db.team.create({ data: { name: "Other managed identity" } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: actorAccountId, role: "admin" },
            { teamId: otherTeam.id, accountId: otherActorAccountId, role: "admin" },
        ] });

        const created = await createGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            input: {
                githubHost: "https://github.com",
                githubAppId: 45n,
                githubClientId: "Iv1.team",
                secrets: { v: 1, privateKey: "team-private-key" },
            },
        });
        expect(created).toMatchObject({
            status: "created",
            registration: { owner: { kind: "team", teamId: team.id }, githubAppId: 45n },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const installation = await db.gitHubAppInstallation.create({
            data: {
                registrationId: created.registration.id,
                githubInstallationId: 46n,
                githubOrganizationId: 47n,
                githubOrganizationLogin: "TeamOwned",
                repositorySelection: "all",
                state: "verified",
            },
        });
        const provider = await db.identityProviderInstance.create({
            data: {
                ownerTeamId: team.id,
                kind: "github_app_identity",
                displayName: "Team-owned GitHub",
                enabled: true,
                config: { v: 1, kind: "github_app_identity" },
                githubAppInstallationId: installation.id,
            },
        });
        await db.teamIdentityConnection.create({
            data: {
                teamId: team.id,
                providerInstanceId: provider.id,
                enabled: true,
                externalReference: {
                    v: 1,
                    kind: "github_app_identity",
                    installationId: installation.id,
                },
                settings: {
                    v: 1,
                    kind: "github_app_identity",
                    organizationLogin: "TeamOwned",
                },
            },
        });
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actorAccountId,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: 1 });
        await expect(listGitHubAppRegistrations({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
        })).resolves.toMatchObject({
            status: "ready",
            registrations: [{ githubAppId: 45n }],
            // A Team-owned App's own identity consumers decide what it must be
            // granted; the Home-owned filter must not hide them from its Team.
            installations: [{
                id: installation.id,
                teamConsumers: [],
                requirements: { permissions: { members: "read" }, missingPermissions: [{ permission: "members", required: "read" }] },
            }],
        });
        await expect(listGitHubAppRegistrations({
            actorAccountId: otherActorAccountId,
            owner: { kind: "team", teamId: team.id },
        })).resolves.toEqual({ status: "forbidden" });

        await db.teamIdentityConnection.updateMany({
            where: { providerInstanceId: provider.id }, data: { enabled: false },
        });
        await expect(listGitHubAppRegistrations({ actorAccountId, owner: { kind: "team", teamId: team.id } }))
            .resolves.toMatchObject({ installations: [{
                requirements: { permissions: {}, events: [], missingPermissions: [], missingEvents: [] },
                prospectiveRequirements: { permissions: { members: "read" } },
            }] });

        await expect(updateGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            registrationId: created.registration.id,
            expectedRevision: created.registration.revision,
            patch: { githubAppSlug: "team-managed-app" },
        })).resolves.toMatchObject({
            status: "updated",
            registration: {
                owner: { kind: "team", teamId: team.id },
                revision: 2,
                securityRevision: 1,
                githubAppSlug: "team-managed-app",
            },
        });
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actorAccountId,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: 2 });
        await expect(updateGitHubAppRegistration({
            actorAccountId: otherActorAccountId,
            owner: { kind: "team", teamId: team.id },
            registrationId: created.registration.id,
            expectedRevision: 2,
            patch: { githubAppSlug: "unauthorized-edit" },
        })).resolves.toEqual({ status: "forbidden" });
        await expect(db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: actorAccountId,
                    kind: "account",
                    entityId: TEAM_CHANGE_ENTITY_ID,
                },
            },
        })).resolves.toMatchObject({ cursor: 2 });
    });

    it("requires an exact Home-approved origin for a Team-owned GitHub Enterprise App", async () => {
        const actorAccountId = await createAccount("member");
        const team = await db.team.create({ data: { name: "Enterprise identity" } });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: actorAccountId, role: "admin" },
        });
        const input = {
            githubHost: "https://github.enterprise.example",
            githubAppId: 46n,
            githubClientId: "Iv1.enterprise",
            secrets: {
                v: 1 as const,
                clientSecret: "team-enterprise-client-secret",
                privateKey: "team-enterprise-private-key",
            },
        };

        await expect(createGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            input,
        })).resolves.toEqual({ status: "github_enterprise_origin_not_approved" });

        await db.homeGovernancePolicy.create({
            data: {
                id: "home",
                teamCreationPolicy: "managed_only",
                teamProviderPolicy: {
                    v: 1,
                    allowedTeamProviderKinds: ["github_app_identity"],
                    teamJitAllowed: false,
                    approvedGitHubEnterpriseOrigins: ["https://github.enterprise.example"],
                },
            },
        });

        const created = await createGitHubAppRegistration({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            input,
        });
        expect(created).toMatchObject({ status: "created", registration: { githubHost: input.githubHost } });
        if (created.status !== "created") throw new Error("expected created registration");
        const network = await inTx(async (tx) => await resolveManagedIdentityNetworkPolicyInTx(tx, {
            env: process.env,
            timeoutSeconds: 30,
        }));
        githubMocks.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 301,
                    app_id: 46,
                    account: { id: 401, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: null,
                },
        }));

        await expect(verifyGitHubAppInstallationWithAdministratorProfile({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            registrationId: created.registration.id,
            expectedRegistrationRevision: created.registration.revision,
            expectedRegistrationSecurityRevision: created.registration.securityRevision,
            expectedInstallationRevision: 0,
            expectedNetworkPolicyFingerprint: network.fingerprint,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            administrator: { githubUserId: 501n, githubUserLogin: "github-admin-1" },
        })).resolves.toMatchObject({ status: "verified", installation: { state: "verified" } });

        const provider = await db.identityProviderInstance.findFirstOrThrow({
            where: { ownerTeamId: team.id, githubAppInstallationId: { not: null } },
        });
        expect(provider).toMatchObject({
            kind: "github_app_identity",
            displayName: "Acme GitHub",
            enabled: false,
            config: { v: 1, kind: "github_app_identity" },
        });
        if (!provider.githubAppInstallationId) throw new Error("expected managed GitHub installation reference");
        await expect(db.teamIdentityConnection.findUnique({
            where: { teamId_providerInstanceId: { teamId: team.id, providerInstanceId: provider.id } },
        })).resolves.toBeNull();
        await expect(createTeamIdentityConnectionForActor({
            v: 1,
            actorAccountId,
            teamId: team.id,
            providerInstanceId: provider.id,
            externalReference: {
                v: 1,
                kind: "github_app_identity",
                installationId: provider.githubAppInstallationId,
            },
            settings: { v: 1, kind: "github_app_identity", organizationLogin: "Different" },
            env: process.env,
        })).resolves.toEqual({ ok: false, error: "identity_connection_invalid" });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id: provider.id } }))
            .resolves.toMatchObject({ enabled: false });
        await expect(db.teamIdentityConnection.findUnique({
            where: { teamId_providerInstanceId: { teamId: team.id, providerInstanceId: provider.id } },
        })).resolves.toBeNull();
        const bindingInput = {
            v: 1 as const,
            actorAccountId,
            teamId: team.id,
            providerInstanceId: provider.id,
            externalReference: {
                v: 1 as const,
                kind: "github_app_identity" as const,
                installationId: provider.githubAppInstallationId,
            },
            settings: { v: 1 as const, kind: "github_app_identity" as const, organizationLogin: "Acme" },
            env: process.env,
        };
        const bound = await createTeamIdentityConnectionForActor(bindingInput);
        expect(bound).toMatchObject({ ok: true, value: { enabled: false } });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id: provider.id } }))
            .resolves.toMatchObject({ enabled: true });
        await expect(createTeamIdentityConnectionForActor(bindingInput)).resolves.toEqual(bound);
        await expect(db.teamIdentityConnection.count({
            where: { teamId: team.id, providerInstanceId: provider.id },
        })).resolves.toBe(1);
        await expect(listHomeManagedIdentityProviders({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
        })).resolves.toEqual({ status: "forbidden" });
        await expect(setHomeManagedIdentityProviderEnabled({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            id: provider.id,
            expectedRevision: provider.revision,
            expectedSecurityRevision: provider.securityRevision,
            enabled: false,
        })).resolves.toEqual({ status: "forbidden" });

        await db.identityProviderInstance.update({
            where: { id: provider.id },
            data: { enabled: false, revision: { increment: 1 } },
        });
        await expect(verifyGitHubAppInstallationWithAdministratorProfile({
            actorAccountId,
            owner: { kind: "team", teamId: team.id },
            registrationId: created.registration.id,
            expectedRegistrationRevision: 2,
            expectedRegistrationSecurityRevision: created.registration.securityRevision,
            expectedInstallationRevision: 1,
            expectedNetworkPolicyFingerprint: network.fingerprint,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            administrator: { githubUserId: 501n, githubUserLogin: "github-admin-1" },
        })).resolves.toMatchObject({ status: "verified", installation: { revision: 2 } });
        await expect(db.identityProviderInstance.findUnique({ where: { id: provider.id } }))
            .resolves.toMatchObject({ enabled: false });
    });

    it("creates one redacted Home-owned draft and keeps plaintext secrets out of storage", async () => {
        const actorAccountId = await createAccount("owner");
        const result = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 41n,
                githubClientId: "Iv1.client",
                githubAppSlug: "happier-acme",
                githubOwnerId: 51n,
                githubOwnerLogin: "acme",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });

        expect(result).toMatchObject({
            status: "created",
            registration: {
                owner: { kind: "home" },
                githubHost: "https://github.com",
                githubAppId: 41n,
                revision: 1,
                securityRevision: 1,
                state: "draft",
                secretHealth: {
                    clientSecretConfigured: true,
                    privateKeyConfigured: true,
                    webhookSecretConfigured: false,
                },
            },
        });
        expect(JSON.stringify(result, (_key, value) => typeof value === "bigint" ? value.toString() : value))
            .not.toContain("client-secret");

        if (result.status !== "created") throw new Error("expected created registration");
        const stored = await db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: result.registration.id } });
        expect(Buffer.from(stored.encryptedSecrets).toString("utf8")).not.toContain("client-secret");
        expect(Buffer.from(stored.encryptedSecrets).toString("utf8")).not.toContain("private-key");

        await expect(readGitHubAppRegistrationRuntime(result.registration.id)).resolves.toMatchObject({
            status: "resolved",
            runtime: {
                registration: { id: result.registration.id, githubAppId: 41n },
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
    });

    it("uses the canonical Home capability and refuses an ordinary Home admin", async () => {
        const actorAccountId = await createAccount("admin");
        const authority = resolveHomeGovernanceAuthority({
            accountId: actorAccountId,
            homeRole: "admin",
            status: "active",
        });
        expect(authority.manageAuthentication).toBe(false);

        await expect(createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 42n,
                githubClientId: "Iv1.denied",
                secrets: { v: 1, privateKey: "private-key" },
            },
        })).resolves.toEqual({ status: "forbidden" });
        await expect(db.gitHubAppRegistration.count()).resolves.toBe(0);
    });

    it("advances the administrative revision on every edit and security revision only for security-effective edits", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 43n,
                githubClientId: "Iv1.revisions",
                secrets: { v: 1, clientSecret: "client-secret-v1", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");

        const displayEdit = await updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: 1,
            patch: { githubAppSlug: "renamed-app" },
        });
        expect(displayEdit).toMatchObject({
            status: "updated",
            registration: { revision: 2, securityRevision: 1, githubAppSlug: "renamed-app" },
        });

        const rotation = await updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: 2,
            patch: { secrets: { clientSecret: "client-secret-v2" } },
        });
        expect(rotation).toMatchObject({
            status: "updated",
            registration: { revision: 3, securityRevision: 2 },
        });

        await expect(updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: 2,
            patch: { githubAppSlug: "stale-write" },
        })).resolves.toMatchObject({
            status: "revision_conflict",
            registration: { revision: 3, securityRevision: 2, githubAppSlug: "renamed-app" },
        });
        await expect(readGitHubAppRegistrationRuntime(created.registration.id)).resolves.toMatchObject({
            status: "resolved",
            runtime: { secrets: { clientSecret: "client-secret-v2", privateKey: "private-key" } },
        });
    });

    it("persists only authenticated exact App, installation, and organization evidence", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.installation",
                githubAppSlug: "acme",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");

        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 1,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        })).resolves.toMatchObject({
            status: "verified",
            registration: { state: "verified", revision: 2 },
            installation: {
                githubInstallationId: 301n,
                githubOrganizationId: 401n,
                githubOrganizationLogin: "Acme",
                repositorySelection: "selected",
                revision: 1,
                state: "verified",
                verifiedPermissions: { members: "read" },
            },
        });

        await expect(listGitHubAppRegistrations({
            actorAccountId,
            owner: { kind: "home" },
        })).resolves.toMatchObject({
            status: "ready",
            installations: [{
                registrationId: created.registration.id,
                githubInstallationId: 301n,
                githubOrganizationId: 401n,
                revision: 1,
            }],
        });
        const provider = await db.identityProviderInstance.findFirstOrThrow({
            where: { githubAppInstallationId: (await db.gitHubAppInstallation.findFirstOrThrow()).id },
        });
        expect(provider).toMatchObject({ kind: "github_app_identity", enabled: false });
        await expect(setHomeManagedIdentityProviderEnabled({
            actorAccountId,
            id: provider.id,
            expectedRevision: provider.revision,
            expectedSecurityRevision: provider.securityRevision,
            enabled: true,
            env: { HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test" },
        })).resolves.toMatchObject({ status: "applied", instance: { enabled: true } });
        await expect(listHomeManagedIdentityProviders({ actorAccountId }))
            .resolves.toMatchObject({
                status: "ready",
                instances: [{
                    status: "ready",
                    instance: {
                        id: provider.id,
                        kind: "github_app_identity",
                        enabled: true,
                        githubAppInstallationId: expect.any(String),
                    },
                }],
            });
        await expect(updateHomeManagedIdentityProvider({
            actorAccountId,
            id: provider.id,
            expectedRevision: provider.revision + 1,
            displayName: "Not an OIDC editor",
        })).resolves.toEqual({ status: "provider_unavailable" });
        await expect(replaceHomeManagedIdentityProviderSecret({
            actorAccountId,
            id: provider.id,
            expectedRevision: provider.revision + 1,
            clientSecret: "must-not-be-copied",
        })).resolves.toEqual({ status: "provider_unavailable" });
        await expect(validateHomeManagedIdentityProvider({
            actorAccountId,
            id: provider.id,
            expectedRevision: provider.revision + 1,
            expectedSecurityRevision: provider.securityRevision,
        })).resolves.toEqual({ status: "provider_unavailable" });

        githubMocks.appRequest.mockResolvedValueOnce({
            data: {
                id: 302,
                app_id: 44,
                account: { id: 401, login: "Acme", type: "Organization" },
                repository_selection: "all",
                permissions: { members: "read" },
                events: [],
                suspended_at: null,
            },
        });
        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 2,
            expectedInstallationRevision: 1,
            githubInstallationId: 302n,
            githubOrganizationId: 401n,
        })).resolves.toEqual({ status: "github_installation_mismatch" });
        await expect(db.gitHubAppInstallation.findFirstOrThrow()).resolves.toMatchObject({
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
            revision: 1,
        });

        githubMocks.appRequest.mockResolvedValueOnce({
            data: {
                id: 302,
                app_id: 44,
                account: { id: 999, login: "Imposter", type: "Organization" },
                repository_selection: "all",
                permissions: { members: "read" },
                events: [],
                suspended_at: null,
            },
        });
        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 2,
            expectedInstallationRevision: 0,
            githubInstallationId: 302n,
            githubOrganizationId: 401n,
        })).resolves.toEqual({ status: "github_organization_mismatch" });
        await expect(db.gitHubAppInstallation.count()).resolves.toBe(1);

        serveGitHubRepositories({ repositories: [PUBLIC_REPOSITORY], readers: {} });
        const installation = await db.gitHubAppInstallation.findFirstOrThrow({ select: { id: true } });
        const readUse = async () => {
            const providers = await listHomeManagedIdentityProviders({ actorAccountId });
            const provider = providers.status === "ready" ? providers.instances[0] : undefined;
            if (provider?.status !== "ready") throw new Error("Missing GitHub sign-in");
            const listed = await listGitHubAppCloneSources({ requesterAccountId: actorAccountId, authentication: PRESENT_USER,
                input: { kind: "repositories", installationId: installation.id }, signal: new AbortController().signal });
            return {
                signIn: await inTx(async tx => await isManagedGitHubIdentityProviderAvailableForConnectionInTx(tx, {
                    env: process.env, context: { kind: "home" }, provider: provider.instance,
                })),
                repositories: "repositories" in listed && listed.repositories ? listed.repositories.map(row => row.nameWithOwner) : null,
            };
        };
        await expect(readUse()).resolves.toEqual({ signIn: true, repositories: ["Acme/open"] });
        // The editor saves every field, so an unchanged client ID comes along with a new name.
        await expect(updateHomeGitHubAppRegistration({
            actorAccountId, registrationId: created.registration.id, expectedRevision: 2,
            patch: { githubClientId: " Iv1.installation ", githubAppSlug: "acme-app", githubOwnerLogin: "Acme" },
        })).resolves.toMatchObject({
            status: "updated",
            registration: { state: "verified", revision: 3, securityRevision: 1, githubClientId: "Iv1.installation", githubAppSlug: "acme-app" },
        });
        await expect(readUse()).resolves.toEqual({ signIn: true, repositories: ["Acme/open"] });
        await expect(updateHomeGitHubAppRegistration({
            actorAccountId, registrationId: created.registration.id, expectedRevision: 3,
            patch: { githubClientId: "Iv1.replaced", githubAppSlug: "acme-app", githubOwnerLogin: "Acme" },
        })).resolves.toMatchObject({
            status: "updated",
            registration: { state: "draft", revision: 4, securityRevision: 2, githubClientId: "Iv1.replaced" },
        });
        await expect(readUse()).resolves.toEqual({ signIn: false, repositories: null });
    });

    it("rejects installation binding when the initiating Account is not the observed GitHub organization administrator", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.admin-proof",
                secrets: { v: 1, privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        githubMocks.installationRequest.mockResolvedValueOnce({
            data: { state: "active", role: "admin", user: { id: 999 } },
        });

        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 1,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        })).resolves.toEqual({ status: "github_administrator_mismatch" });
        await expect(db.gitHubAppInstallation.count()).resolves.toBe(0);
    });

    it("rejects installation binding when the returned App lacks the identity consumer permission", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.permission-proof",
                secrets: { v: 1, clientSecret: "client-secret", privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        githubMocks.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 301,
                    app_id: 44,
                    account: { id: 401, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: {},
                    events: [],
                    suspended_at: null,
                },
        }));

        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 1,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        })).resolves.toEqual({ status: "github_permission_missing" });
        await expect(db.gitHubAppInstallation.count()).resolves.toBe(0);
        await expect(db.identityProviderInstance.count()).resolves.toBe(0);
    });

    it("persists a suspended GitHub installation in the canonical suspended state", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.suspended",
                secrets: { v: 1, privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        githubMocks.appRequest.mockImplementation(async (route: string) => ({
            data: route.startsWith("POST ")
                ? { token: "installation-token" }
                : {
                    id: 301,
                    app_id: 44,
                    account: { id: 401, login: "Acme", type: "Organization" },
                    repository_selection: "selected",
                    permissions: { members: "read" },
                    events: [],
                    suspended_at: "2026-09-06T00:00:00.000Z",
                },
        }));

        await expect(verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 1,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        })).resolves.toMatchObject({
            status: "verified",
            installation: { state: "suspended", suspendedAt: expect.any(Date) },
        });
    });

    it("records who added, changed, verified and removed a Home GitHub App in Activity, never its secrets", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.audit",
                githubAppSlug: "acme-happier",
                secrets: { v: 1, clientSecret: "audit-client-secret", privateKey: "audit-private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const updated = await updateHomeGitHubAppRegistration({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRevision: 1,
            patch: { secrets: { clientSecret: "rotated-client-secret" } },
        });
        expect(updated.status).toBe("updated");
        const verified = await verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 2,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        });
        if (verified.status !== "verified") throw new Error("expected verified installation");
        // The identity provider the verification created must go first; removal refuses otherwise.
        await db.identityProviderInstance.deleteMany({ where: { githubAppInstallationId: verified.installation.id } });
        await expect(removeHomeGitHubAppInstallation({
            actorAccountId,
            installationId: verified.installation.id,
            expectedRevision: verified.installation.revision,
        })).resolves.toEqual({ status: "removed" });

        const listed = await inTx((tx) => listHomeAdministrationEventsInTx(tx, { targetId: created.registration.id }));
        if (listed.status !== "ok") throw new Error("expected audit page");
        expect(listed.result.items.map((event) => [event.action, event.summary, event.actor.accountId, event.target?.kind]))
            .toEqual([
                ["github_app.installation.remove", { name: "acme-happier", organization: "Acme" }, actorAccountId, "github_app"],
                ["github_app.installation.verify", { name: "acme-happier", organization: "Acme" }, actorAccountId, "github_app"],
                ["github_app.update", { name: "acme-happier", secretsReplaced: true }, actorAccountId, "github_app"],
                ["github_app.create", { name: "acme-happier" }, actorAccountId, "github_app"],
            ]);
        const stored = JSON.stringify(await db.homeAdministrationEvent.findMany({}));
        for (const secret of ["audit-client-secret", "audit-private-key", "rotated-client-secret"]) {
            expect(stored).not.toContain(secret);
        }
    });

    it("blocks installation removal while a directory source references it", async () => {
        const actorAccountId = await createAccount("owner");
        const created = await createHomeGitHubAppRegistration({
            actorAccountId,
            input: {
                githubHost: "https://github.com",
                githubAppId: 44n,
                githubClientId: "Iv1.remove",
                secrets: { v: 1, privateKey: "private-key" },
            },
        });
        if (created.status !== "created") throw new Error("expected created registration");
        const verified = await verifyHomeGitHubAppInstallation({
            actorAccountId,
            registrationId: created.registration.id,
            expectedRegistrationRevision: 1,
            expectedInstallationRevision: 0,
            githubInstallationId: 301n,
            githubOrganizationId: 401n,
        });
        if (verified.status !== "verified") throw new Error("expected verified installation");
        const team = await db.team.create({ data: { name: "Acme team" } });
        await db.teamDirectorySource.create({
            data: {
                teamId: team.id,
                kind: "github_organization",
                state: "initializing",
                displayName: "Acme",
                externalSourceKey: "github:test",
                bindingConfig: { v: 1, kind: "github_organization", githubOrganizationLogin: "Acme" },
                githubAppInstallationId: verified.installation.id,
            },
        });

        await expect(removeHomeGitHubAppInstallation({
            actorAccountId,
            installationId: verified.installation.id,
            expectedRevision: 1,
        })).resolves.toEqual({
            status: "blocked",
            blockers: { directorySources: 1, identityProviderInstances: 1 },
        });
        await expect(db.gitHubAppInstallation.count()).resolves.toBe(1);
    });
});
