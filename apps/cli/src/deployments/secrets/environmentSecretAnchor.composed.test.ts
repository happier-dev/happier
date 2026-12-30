import axios from 'axios';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createEnrolledArtifactReader, createKeepingArtifactHome } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as identityStore from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createDeploymentArtifactForHost } from '../createArtifactForHost';
import { readDeploymentDomainContentForHost } from '../readDomainForHost';
import { readDeploymentDomainUrlFactsForHost } from '../targets/ownServer/domainRouteSelection';
import { createDeploymentTargetRoleExecEnvironmentForHost } from '../targets/createDeploymentTargetRoleExecEnvironmentForHost';
import { createDeploymentTargetRoleAdmissionFixture } from '../targets/deploymentTargetRoleAdmission.testkit';
import { consumeDeploymentExecEnvForHost } from './deploymentExecEnvPort';
import { requireDeploymentSavedForEnvironment } from './environmentSecretAnchor';
import { sealMachineSecretGrant } from './machineSecretGrant';
import { environmentSecretMarkFixture, machineSecretGrantTestKeys, readMachineSecretGrantTestSeedForIdentity, serveHomeIdentity } from './machineSecretGrant.testkit';
import { createPrepareDeploymentBindingsForHost } from './prepareDeploymentBindingsForHost';
import { prepareEnvironmentSecretBindingsForLaunch } from './prepareEnvironmentSecretBindingsForLaunch';
import { readEnvironmentSecretLaunchAdmissionForHost } from './readEnvironmentSecretLaunchAdmissionForHost';

afterEach(() => vi.restoreAllMocks());

const homeId = 'srv_12345678901234567890123456789012', serverHttpBaseUrl = 'https://home.test';
type Person = Readonly<{ credentials: StoredCredentials; currentness: unknown }>;
const subOf = (token: string) => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub;

/** One encrypted Environment on a Home that keeps what each person saves. HTTP and the installed identity are the only boundaries. */
async function createFixture(owner: ArtifactOwnerV1, homes: Readonly<Record<string, ReturnType<typeof createKeepingArtifactHome>>>,
    history?: unknown, mode: 'e2ee' | 'plain' = 'e2ee') {
    const detail = createDeploymentEnvironmentDetailV1();
    const environment = { ...detail.environment, serverId: homeId, owner, buildMachineId: undefined, runtimeTargetLinkId: undefined,
        contentHeaderVersion: 1, contentBodyVersion: 1 };
    let person!: Person, grant: Awaited<ReturnType<typeof sealMachineSecretGrant>> | undefined;
    const handle = (method: string, url: string, body?: unknown, config?: { headers?: unknown }) => {
        const { pathname } = new URL(url, serverHttpBaseUrl);
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: person.currentness };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
        if (pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1) return { status: history ? 200 : 404, data: history ?? {} };
        const id = pathname.split('/')[3];
        const home = Object.values(homes).find(({ rows }) => id !== undefined && rows.has(id)) ?? homes[subOf(person.credentials.token)]!;
        return home.handle(method, pathname, body, config);
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => handle('GET', url, undefined, config));
    vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => handle('POST', url, body, config));
    vi.spyOn(axios, 'put').mockImplementation(async (url, body, config) => handle('PUT', url, body, config));
    vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => ({ status: 200, data: url?.endsWith('/secret-launch-admission')
        ? { ok: true, grants: [grant] } : { ok: true, environment, targetLinks: [] } }));
    serveHomeIdentity(homeId);
    const seed = new Uint8Array(32).fill(35), keys = nacl.sign.keyPair.fromSeed(seed);
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, createdAt: 1, installationId: 'installation',
        publicKey: Buffer.from(keys.publicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') });
    vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);

    const store = () => createCredentialedAccountArtifactStore(person.credentials, { serverIdentityId: homeId });
    const openContent = async () => {
        const opened = readDeploymentEnvironmentArtifactV1({ ...environment }, await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
            store().read(environment.contentArtifactId, { prepareRecipients: false, includeSharedAudience: false })));
        if (!opened.ok) throw new Error(opened.error);
        return opened.content;
    };
    return {
        environment,
        as(next: Person) { person = next; },
        async start() {
            const created = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store().create({ body: JSON.stringify(detail.content),
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging', environmentId: environment.id } }));
            environment.contentArtifactId = created.artifactId;
        },
        /** `deployments.bindings.set` as this person; the Home keeps the saved content. */
        async save(name: string) {
            const saved = await createPrepareDeploymentBindingsForHost({ credentials: person.credentials, serverId: homeId, serverHttpBaseUrl,
                machineId: 'machine', accountArtifacts: store(), resolveRequestHeaders: () => ({ Authorization: `Bearer ${person.credentials.token}` }) })({
                input: { serverId: homeId, environmentId: environment.id, expectedRevision: environment.revision, remove: [],
                    set: [{ purpose: 'variable', phase: 'runtime', name, source: { kind: 'value', value: name } }] },
                context: { surface: 'cli', authority: 'present_user' } });
            if (!('contentArtifactId' in saved) || !saved.contentArtifactId) throw new Error(JSON.stringify(saved));
            environment.contentArtifactId = saved.contentArtifactId;
            return openContent();
        },
        /** A computer's sealed secret, as the first save leaves it. */
        async sealSecret(value?: string, environmentAnchor?: Awaited<ReturnType<typeof openContent>>['secretAnchor']) {
            grant = await sealMachineSecretGrant({ issuer: { homeId, accountId: 'owner' }, environmentAnchor,
                ...(value ? { secretMark: environmentSecretMarkFixture(value, 'grant') } : {}),
                subject: { v: 1, kind: 'secret', environmentId: environment.id, resourceId: 'resource', resourceRevision: 1, machineId: 'machine', installationId: 'installation' },
                installationXWingPublicKey: (await machineSecretGrantTestKeys(keys.secretKey)).xWingPublicKey, content: { kind: 'secret', value: 'saved' } });
        },
        async deploySavedSecret(authority: 'account_automation' | 'present_user',
            materialization: { kind: 'deployment'; deploymentId: string } | { kind: 'copySourceRead'; deploymentId: string; actionOperationId: string }
                = { kind: 'deployment', deploymentId: 'deployment' }) {
            const content = await openContent();
            const admission = await readEnvironmentSecretLaunchAdmissionForHost({ credentials: person.credentials, serverId: homeId, serverHttpBaseUrl,
                machineId: 'machine', installationId: 'installation', environmentId: environment.id, targetLinkId: 'link', environment: { content },
                materialization, signal: new AbortController().signal,
                context: { authority, operationAcceptance: { operationId: 'operation', accept() {} } } });
            try {
                const materialized = await prepareEnvironmentSecretBindingsForLaunch({ ...admission, environmentId: environment.id,
                    machineId: 'machine', installationId: 'installation', phase: 'runtime',
                    installationXWingSeed: (await machineSecretGrantTestKeys(keys.secretKey)).xWingSeed,
                    bindings: [{ purpose: 'variable', name: 'SECRET', phase: 'runtime',
                        source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('resource'), resourceRevision: 1 } }],
                });
                try { return materialized.env.SECRET; } finally { materialized.dispose(); }
            } finally { admission.release(); }
        },
        async saveAndSettleDomain(legacy = false, service = 'web') {
            return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                const artifacts = store();
                const content = { hostname: 'app.example.test', target: { service, containerPort: 80 } };
                const created = await createDeploymentArtifactForHost({ artifacts, owner, projectSourceId: environment.projectSourceId,
                    environmentId: environment.id, content: { header: { kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1 },
                        body: JSON.stringify(content), ...(legacy ? { sealAsOwner: false } : {}) }, async assertCurrent() {} });
                const options = { prepareRecipients: false, includeSharedAudience: false };
                const resource = await artifacts.readForUpdate(created.artifactId, options);
                if (!resource) throw new Error('Expected the saved Domain');
                const updated = await resource.update({ header: resource.artifact.header, body: JSON.stringify({ ...content, maintenancePage: true }) });
                if (!updated.ok) throw new Error(updated.errorCode);
                return { created, opened: await artifacts.read(created.artifactId, options) };
            });
        },
        async pluginRuntimeSecret(authority: 'account_automation' | 'present_user', plainContent?: true) {
            const content = await openContent();
            const fixture = createDeploymentTargetRoleAdmissionFixture('deploy');
            const receipt = createDeploymentReceiptDetailV1();
            const source = { environmentId: environment.id, deploymentId: receipt.deployment.id, environmentInstanceId: 'runtime',
                machineId: 'machine', installationId: 'installation', rootPath: '/fixture', manifestFingerprint: 'fixture',
                async assertCurrent() {}, async commit() {}, async abort() {} };
            const signal = new AbortController().signal;
            const cleanup: Readonly<{ dispose(): void | Promise<void> }>[] = [];
            const port = createDeploymentTargetRoleExecEnvironmentForHost({ source, signal, readOwner: () => undefined,
                retainCleanup: resource => { cleanup.push(resource); },
                host: { ...fixture.host, credentials: person.credentials, serverId: homeId, serverHttpBaseUrl },
                context: { authority, operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } },
                admission: { input: { ...fixture.input, v: 1 }, role: 'deploy', receipt,
                    environment: { ...detail, environment, content: { ...content, bindings: [{ purpose: 'variable', name: 'SECRET',
                        phase: 'runtime', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('resource'), resourceRevision: 1 } }] },
                        ...(plainContent ? { plainContent } : {}) },
                    executionEnvironment: { phase: 'runtime', machineId: 'machine', installationId: 'installation' },
                    workloadControl: { operationId: receipt.deployment.actionOperationId, kind: 'deployments.deploy' } } });
            try {
                const attachment = await port.prepare({ source, phase: 'runtime' });
                try {
                    const material = await consumeDeploymentExecEnvForHost(attachment, signal);
                    try { return material.env.SECRET; } finally { await material.dispose(); }
                } finally { attachment.dispose(); }
            } finally { await Promise.all(cleanup.map(resource => resource.dispose())); }
        },
        /** The secrets a deployment by this person starts with, and its use of an earlier deployment. */
        async deploy(earlierMark: string) {
            const content = await openContent();
            const admission = await readEnvironmentSecretLaunchAdmissionForHost({ credentials: person.credentials, serverId: homeId, serverHttpBaseUrl,
                machineId: 'machine', installationId: 'installation', environmentId: environment.id, targetLinkId: 'link', environment: { content },
                materialization: { kind: 'deployment', deploymentId: 'deployment' }, signal: new AbortController().signal,
                context: { operationAcceptance: { operationId: 'operation', accept() {} } } });
            admission.release();
            requireDeploymentSavedForEnvironment(content.secretAnchor, { ...createDeploymentReceiptDetailV1().content, secretMark: earlierMark });
            return { secrets: admission.grants.length, variables: content.bindings.map(binding => 'name' in binding ? binding.name : null) };
        },
    };
}

it.each([true, false])('requires a grant saved for the sealed Environment on Deploy (earlier grant marked: %s)', async (marked) => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const f = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) });
    f.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    await f.start();
    await f.sealSecret();
    await expect(f.deploySavedSecret('present_user')).resolves.toBe('saved');
    await expect(f.deploySavedSecret('account_automation')).resolves.toBe('saved');
    const { secretAnchor } = await f.save('BEFORE');
    expect(secretAnchor).toBeDefined();
    await f.sealSecret(marked ? secretAnchor!.value : undefined);

    const refusal = {
        errorCode: 'client_required', details: { requiredFact: 'environmentVariablesSavedForContent' },
    };
    await expect(f.deploySavedSecret('present_user')).rejects.toMatchObject(refusal);
    await expect(f.deploySavedSecret('account_automation')).rejects.toMatchObject(refusal);

    await f.sealSecret(secretAnchor!.value, secretAnchor);
    await expect(f.deploySavedSecret('present_user')).resolves.toBe('saved');
    await expect(f.deploySavedSecret('account_automation')).resolves.toBe('saved');
});

it('opens a backup of another Environment only with grants saved for that Environment', async () => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const f = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) });
    f.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    await f.start();
    const copySourceRead = { kind: 'copySourceRead', deploymentId: 'deployment', actionOperationId: 'operation' } as const;
    const { secretAnchor } = await f.save('BEFORE');
    await f.sealSecret(secretAnchor!.value);
    const refusal = { errorCode: 'client_required', details: { requiredFact: 'environmentVariablesSavedForContent' } };
    await expect(f.deploySavedSecret('present_user', copySourceRead)).rejects.toMatchObject(refusal);
    // The Environment the copy goes to proves nothing about its source.
    await f.sealSecret(secretAnchor!.value, { ...secretAnchor!, value: 'D'.repeat(43) });
    await expect(f.deploySavedSecret('present_user', copySourceRead)).rejects.toMatchObject(refusal);
    await f.sealSecret(secretAnchor!.value, secretAnchor);
    await expect(f.deploySavedSecret('present_user', copySourceRead)).resolves.toBe('saved');
});

it('keeps saved secrets and earlier deployments usable after the recovery key is replaced', async () => {
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId: 'owner' });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.sig`;
    const f = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) }, account.history);
    f.as({ credentials: { token, encryption: { type: 'legacy', secret: account.original } }, currentness: account.originalCurrentness });
    await f.start();
    const { secretAnchor } = await f.save('BEFORE');
    expect(secretAnchor?.value).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    await f.sealSecret(secretAnchor!.value, secretAnchor);
    const earlier = environmentSecretMarkFixture(secretAnchor!.value, 'deployment');

    f.as({ credentials: { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator } }, currentness: account.currentness });
    await expect(f.deploySavedSecret('present_user')).resolves.toBe('saved');
    expect(await f.deploy(earlier)).toEqual({ secrets: 1, variables: ['BEFORE'] });
    expect((await f.save('AFTER')).secretAnchor).toEqual(secretAnchor);
    expect(await f.deploy(earlier)).toEqual({ secrets: 1, variables: ['BEFORE', 'AFTER'] });
});

it('keeps one value when two people with their own keys save a Team Environment', async () => {
    const people = await Promise.all((['owner', 'peer'] as const).map(async (id, index) => {
        const reader = await createEnrolledArtifactReader(homeId, id, new Uint8Array(32).fill(61 + index));
        return { reader, credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) };
    }));
    const [first, second] = people as [typeof people[number], typeof people[number]];
    const homes = { owner: createKeepingArtifactHome('owner', { peer: second.reader }), peer: createKeepingArtifactHome('peer', { owner: first.reader }) };
    homes.owner.grant('peer');
    homes.peer.grant('owner');
    const f = await createFixture({ kind: 'team', teamId: 'team-1' }, homes);
    f.as(first);
    await f.start();
    const { secretAnchor } = await f.save('FIRST');
    expect(secretAnchor?.value).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    await f.sealSecret(secretAnchor!.value, secretAnchor);
    const earlier = environmentSecretMarkFixture(secretAnchor!.value, 'deployment');

    f.as(second);
    expect((await f.save('SECOND')).secretAnchor).toEqual(secretAnchor);
    await expect(f.deploySavedSecret('present_user')).resolves.toBe('saved');
    expect(await f.deploy(earlier)).toEqual({ secrets: 1, variables: ['FIRST', 'SECOND'] });
    f.as(first);
    expect((await f.save('THIRD')).secretAnchor).toEqual(secretAnchor);
    expect(await f.deploy(earlier)).toEqual({ secrets: 1, variables: ['FIRST', 'SECOND', 'THIRD'] });
});

it('retains the saved Domain author when Happier settles the content', async () => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const f = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) });
    f.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    const open = async (legacy: boolean, authority: 'account_automation' | 'present_user') =>
        readSettledDomain(await f.saveAndSettleDomain(legacy), authority, f.environment);
    await expect(open(true, 'present_user')).resolves.toMatchObject({ ok: true, content: { maintenancePage: true } });
    await expect(open(true, 'account_automation')).rejects.toMatchObject({
        errorCode: 'saved_content_authorship_required', effectAttempted: false, details: { savedContentKind: 'domain' },
    });
    await expect(open(false, 'account_automation')).resolves.toMatchObject({ ok: true, content: { maintenancePage: true } });
});

it('requires the author of a saved Domain used as an automatic Deploy URL', async () => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const fixture = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) });
    fixture.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    const save = async (id: string, legacy: boolean, service?: string) => {
        const { opened, created } = await fixture.saveAndSettleDomain(legacy, service);
        if (!opened) throw new Error('Expected the saved Domain');
        return { opened, domain: { v: 1 as const, id, environmentId: fixture.environment.id, targetLinkId: 'link',
            contentArtifactId: created.artifactId, contentHeaderVersion: opened.revision.headerVersion,
            contentBodyVersion: opened.revision.bodyVersion, revision: 1, state: 'active' as const,
            createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 } };
    };
    const legacy = await save('legacy', true, 'admin');
    const current = await save('current', false);
    const entries = [legacy, current];
    const selection = {
        serverId: homeId, environmentId: fixture.environment.id, targetLinkId: current.domain.targetLinkId,
        actionId: 'deployments.deploy', environmentOwner: fixture.environment.owner, context: { authority: 'account_automation' as const },
        open: async (id: string) => entries.find(({ domain }) => domain.contentArtifactId === id)?.opened ?? null,
        get: async ({ domainId }: { domainId: string }) => ({
            ok: true as const, environmentId: fixture.environment.id, revision: 1, domain: entries.find(({ domain }) => domain.id === domainId)!.domain,
        }),
        list: async () => ({ ok: true as const, environmentId: fixture.environment.id, revision: 1,
            domains: entries.map(({ domain }) => domain), nextCursor: null }),
    };
    const refusal = { errorCode: 'saved_content_authorship_required', details: { savedContentKind: 'domain' } };
    await expect(readDeploymentDomainUrlFactsForHost({ ...selection,
        sources: [{ kind: 'deploymentFact', fact: 'domainUrl', domainId: legacy.domain.id }],
    })).rejects.toMatchObject(refusal);
    const chosen = { domains: [{ domainId: 'current', revision: 1, url: 'https://app.example.test/' }] };
    await expect(readDeploymentDomainUrlFactsForHost({ ...selection,
        sources: [{ kind: 'deploymentFact', fact: 'domainUrl', domainId: current.domain.id }],
    })).resolves.toEqual(chosen);
    const readWithoutOwner = (owner: ArtifactOwnerV1) => readDeploymentDomainUrlFactsForHost({ ...selection, environmentOwner: undefined,
        sources: [{ kind: 'deploymentFact', fact: 'domainUrl', domainId: legacy.domain.id }],
        open: async () => ({ ...legacy.opened, owner, access: 'edit' }),
    });
    await expect(readWithoutOwner({ kind: 'account', accountId: 'colleague' })).rejects.toMatchObject(refusal);
    await expect(readWithoutOwner({ kind: 'team', teamId: 'team-1' })).rejects.toMatchObject(refusal);
    const primary = { ...selection, sources: [{ kind: 'deploymentFact', fact: 'primaryUrl' }] as const };
    await expect(readDeploymentDomainUrlFactsForHost({ ...primary, primaryService: 'web' }))
        .resolves.toEqual({ ...chosen, primaryDomainId: current.domain.id });
    await expect(readDeploymentDomainUrlFactsForHost({ ...primary, primaryService: 'admin' })).rejects.toMatchObject(refusal);
});

function readSettledDomain(result: Awaited<ReturnType<Awaited<ReturnType<typeof createFixture>>['saveAndSettleDomain']>>,
    authority: 'account_automation' | 'present_user', environment: Readonly<{ id: string; owner: ArtifactOwnerV1 }>) {
    const { created, opened } = result;
    if (!opened) throw new Error('Expected the settled Domain');
    return readDeploymentDomainContentForHost({ contentArtifactId: created.artifactId,
        contentHeaderVersion: opened.revision.headerVersion, contentBodyVersion: opened.revision.bodyVersion },
    opened, { authority }, environment, { actionId: 'deployments.domains.add' });
}

it.each([
    { mode: 'e2ee', owner: { kind: 'team', teamId: 'team-1' } },
    { mode: 'plain', owner: { kind: 'account', accountId: 'owner' } },
] as const)('uses the saved $mode $owner.kind Domain in an automatic Deploy', async ({ mode, owner }) => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const fixture = await createFixture(owner, { owner: createKeepingArtifactHome('owner', {}) }, undefined, mode);
    fixture.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    expect(readSettledDomain(await fixture.saveAndSettleDomain(), 'account_automation', fixture.environment))
        .toMatchObject({ ok: true, content: { maintenancePage: true } });
});

it('requires a current saved grant in an encrypted plugin runtime', async () => {
    const reader = await createEnrolledArtifactReader(homeId, 'owner', new Uint8Array(32).fill(61));
    const f = await createFixture({ kind: 'account', accountId: 'owner' }, { owner: createKeepingArtifactHome('owner', {}) });
    f.as({ credentials: reader.credentials, currentness: await createAccountSealCurrentnessFixture(reader.credentials, homeId) });
    await f.start();
    const { secretAnchor } = await f.save('BEFORE');

    await f.sealSecret();
    await expect(f.pluginRuntimeSecret('account_automation', true)).resolves.toBe('saved');
    await expect(f.pluginRuntimeSecret('present_user')).rejects.toMatchObject({
        errorCode: 'client_required', details: { requiredFact: 'environmentVariablesSavedForContent' },
    });
    await expect(f.pluginRuntimeSecret('account_automation')).rejects.toMatchObject({
        errorCode: 'client_required', details: { requiredFact: 'environmentVariablesSavedForContent' },
    });

    await f.sealSecret(undefined, secretAnchor!);
    await expect(f.pluginRuntimeSecret('account_automation')).resolves.toBe('saved');
});
