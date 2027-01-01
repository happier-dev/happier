import axios from 'axios';
import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, expect, it, vi } from 'vitest';
import type { ActionExecutorContext, DeploymentBindingsSetInputV1 } from '@happier-dev/protocol';
import { accountSettingsParse, DeploymentEnvironmentCreateIntentInputV1Schema } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { DeploymentActionInputSchemasV1, DeploymentBackupRestoreInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { MACHINE_PREPARED_BIRTH_PROJECTION_V1, MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { encryptWithDataKey, getRandomBytes } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectActionOperationFailure } from '@/daemon/actionOperations/actionOperationFailure';
import * as identityStore from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { openMachineSecretGrant } from './machineSecretGrant';
import { machineSecretGrantTestKeys, publishedMachineInstallationRow, readMachineSecretGrantTestSeedForIdentity, serveHomeIdentity } from './machineSecretGrant.testkit';
import { createCliDeploymentActionDeps } from '../createCliDeploymentActionDeps';
import { createDeploymentRestoreActionForHost } from '../actions/restore';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { evaluateWorkflowCondition, resolveWorkflowActionFieldBinding, type WorkflowValueResolutionRuntime } from '@/daemon/workflows/input';
import { DeploymentBackupRunResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows';
import { createDeploymentDataMoveWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/deploymentDataMoveV1';
import { resolveEnvironmentCreatePreviewForHost } from '../prepareEnvironmentCreateForHost';
import { requireLiveDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import { createPrepareEnvironmentContentForHost } from '../prepareEnvironmentContentForHost';
import { createPrepareDeploymentBindingsForHost } from './prepareDeploymentBindingsForHost';
import { bindMachineConnectorSecretsForHost } from './readEnvironmentSecretLaunchAdmissionForHost';

afterEach(() => { vi.restoreAllMocks(); });

const homeId = 'srv_recipient_proof';
const serverHttpBaseUrl = 'https://home.test';
const me = { accountId: 'owner', displayName: 'Ada' };
const teammate = { accountId: 'teammate', displayName: 'Grace' };
const ref = formatSharedSavedSecretRefV1('credential');
const secret = { kind: 'secret' as const, ref, resourceRevision: 1 };
/** The refusal as the Action result carries it to the person. */
const shown = (result: unknown) => {
    const failure = parseActionExecuteFailure(result);
    return failure ? projectActionOperationFailure(createActionExecuteFailureError(failure), 'action_failed') : result;
};
const remedy = (text: string) => ({ remedy: expect.stringContaining(text) });
const workflowStep: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
    actionCaller: { kind: 'workflowRun', runId: 'preview-run' } as ActionExecutorContext['actionCaller'] };

const testComputer = async (name: string, fill: number) => {
    const seed = new Uint8Array(32).fill(fill), keys = await machineSecretGrantTestKeys(seed);
    return { seed, xWingSeed: keys.xWingSeed, wire: { machineId: name, installationId: `${name}-installation`, ...keys.wire } };
};

/** The Home over HTTP: its admission and Machine rows are the inputs under test; everything above HTTP is real. */
async function home(options: Readonly<{ bindings?: readonly EnvironmentSecretBindingV1[]; environmentId?: string;
    backup?: DeploymentEnvironmentContentV1['backup'];
    /** A Team Environment: its other members, and the Home, can write content for this person. */
    team?: true; confirmed?: DeploymentEnvironmentContentV1['confirmedSecretRecipients'];
    previewOf?: string; runtime?: { machineId: string; installationId: string }; buildMachineId?: string }> = {}) {
    const mine = await testComputer('my-computer', 61);
    const machineKey = new Uint8Array(32).fill(62);
    const contentRoot = deriveAccountContentRootV2(machineKey);
    const token = `header.${Buffer.from(JSON.stringify({ sub: me.accountId })).toString('base64url')}.signature`;
    const nacl = (await import('tweetnacl')).default;
    const credentials: StoredCredentials = { token, encryption: { type: 'dataKey', machineKey, contentRoot,
        publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
    const detail = createDeploymentEnvironmentDetailV1();
    const environment = { ...detail.environment, serverId: homeId, buildMachineId: options.buildMachineId,
        ...(options.environmentId ? { id: options.environmentId } : {}),
        owner: options.team ? { kind: 'team' as const, teamId: 'team' } : { kind: 'account' as const, accountId: me.accountId },
        createdByAccountId: me.accountId };
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/app' };
    const content = { ...detail.content, bindings: options.bindings ?? [],
        ...(options.backup ? { backup: options.backup } : {}),
        ...(options.runtime ? { definition: { kind: 'repository' as const, ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [] } } } : {}),
        ...(options.confirmed ? { confirmedSecretRecipients: options.confirmed } : {}),
        ...(options.previewOf ? { previewProvenance: { v: 1 as const, templateEnvironmentId: options.previewOf, runtimeTargetLinkId: 'link',
            repository, headRepository: repository, pullRequestId: 'pr', pullRequestNumber: 1, author: { id: 'person', login: 'person' } } } : {}) };
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'saved-secret', credentials, mode: 'e2ee' });
    const document = await createResourceDataKey({ suite: 'self', purpose: 'artifact', credentials, mode: 'e2ee' });
    if (resource.mode !== 'e2ee' || document.mode !== 'e2ee') throw new Error('Expected encrypted fixtures');
    const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, document.dataKey), 'base64');
    const documents = new Map<string, unknown>([[environment.contentArtifactId, { id: environment.contentArtifactId,
        ownerAccountId: me.accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
        dataEncryptionKey: document.dataEncryptionKey, header: encode({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging', environmentId: environment.id }),
        body: encode({ body: JSON.stringify(content) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }]]);
    const { runtime } = options;
    const links = detail.targetLinks.map(item => runtime && item.targetLink.role === 'runtime'
        ? { ...item.targetLink, environmentId: environment.id, machines: [runtime.machineId], members: item.targetLink.members.map(member => ({ ...member, machineId: runtime.machineId, installationId: runtime.installationId })) }
        : item.targetLink);
    const currentness = await createAccountSealCurrentnessFixture(credentials, homeId);
    const state = {
        preparation: { runtimeInstallations: [mine.wire] } as Record<string, unknown>,
        rows: new Map<string, ReturnType<typeof publishedMachineInstallationRow> & { installationXWingPublicKey?: string }>([[mine.wire.machineId,
            publishedMachineInstallationRow({ installation: mine.wire, owner: me, boundBy: { homeId, accountId: me.accountId, contentRoot } })]]),
        machineReads: 0, artifactWrites: 0, connectorWrites: 0,
    };
    serveHomeIdentity(homeId);
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId: mine.wire.installationId,
        publicKey: Buffer.from(ed25519.getPublicKey(mine.seed)).toString('base64url'), createdAt: 1,
        privateKey: Buffer.concat([mine.seed, ed25519.getPublicKey(mine.seed)]).toString('base64url') });
    vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(url).pathname;
        if (path.startsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 0 } };
        if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [{ resourceId: 'credential',
            encryptionMode: 'e2ee', recipientEnvelope: { encryptedDataKey: resource.dataEncryptionKey, recipientContentPublicKeyFingerprint: 'owner' },
            entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Credential', kind: 'token', ownerAccountId: me.accountId,
                revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'credential', mode: 'e2ee',
                content: { v: 1, name: 'Credential', kind: 'token', value: 'private-runtime-value' },
                resourceDataKey: resource.dataKey, randomBytes: getRandomBytes }) }] } };
        const id = decodeURIComponent(path.split('/').at(-1)!);
        return documents.has(id) ? { status: 200, data: documents.get(id) } : { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown, config) => {
        if (new URL(url).pathname === '/v1/machines/read-batch') {
            state.machineReads++;
            const { machineIds } = MachineReadBatchRequestV1Schema.parse(body);
            return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results: machineIds.map(machineId => {
                const machine = state.rows.get(machineId);
                if (!machine) return { machineId, status: 'not_found' };
                const { installationXWingPublicKey, ...row } = machine;
                return { machineId, status: 'found', machine: config?.headers?.Accept === MACHINE_PREPARED_BIRTH_PROJECTION_V1
                    ? { ...row, installationXWingPublicKey } : row };
            }) }) };
        }
        expect(new URL(url).pathname).toBe('/v1/artifacts');
        state.artifactWrites++;
        const written = body as { id: string };
        documents.set(written.id, { ...written, ownerAccountId: me.accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return { status: 200, data: { id: written.id, headerVersion: 1, bodyVersion: 1 } };
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
        if (config.url?.endsWith('/secret-launch-admission'))
            return { status: 200, data: { ok: true, grants: [], bindingPreparation: state.preparation } };
        if (config.url?.endsWith('/connector-secret-grant')) {
            state.connectorWrites++;
            return { status: 200, data: { ok: true, grant: (config.data as { grant: unknown }).grant } };
        }
        return { status: 200, data: { ok: true, environment, targetLinks: links } };
    });
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl, async isCurrent() { return true; },
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            scopeKey: resolveAccountSettingsScopeKey({ token: token }) } });
    const accountArtifacts = createCredentialedAccountArtifactStore(credentials, { serverIdentityId: homeId });
    const prepare = createPrepareDeploymentBindingsForHost({ credentials, serverId: homeId, serverHttpBaseUrl, machineId: mine.wire.machineId,
        accountArtifacts, savedSecretOperationContext: operation,
        resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    const scope = { serverId: homeId, environmentId: environment.id, expectedRevision: environment.revision };
    const prepareContent = createPrepareEnvironmentContentForHost({ credentials, serverHttpBaseUrl, accountArtifacts,
        resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    const carrier = createCliDeploymentActionDeps({ serverHttpBaseUrl, prepareBindings: prepare, admitAccount: () => null,
        resolveRequestHeaders: () => ({ Authorization: `Bearer ${token}` }),
        async dispatchReceipt() { throw new Error('Seal preparation must not dispatch a deployment'); } });
    return { ...state, state, mine, credentials, contentRoot, scope, environment, repository, dispatch: carrier.deploymentAction!,
        async readPreviewTemplate() {
            const artifact = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => accountArtifacts.read(environment.contentArtifactId,
                { prepareRecipients: false, includeSharedAudience: false }));
            const opened = readDeploymentEnvironmentArtifactV1(environment, artifact);
            if (!opened.ok) throw new Error(opened.error);
            return { environment: requireLiveDeploymentEnvironmentForHost(environment), content: opened.content, targetLinks: links };
        },
        async savePreviewBlueprint(phase: 'build' | 'runtime' = 'runtime', buildMachineId?: string) {
            const runtime = links.find(link => link.role === 'runtime')!;
            const prepared = await prepareContent({ actionId: 'deployments.environments.update',
                context: { surface: 'ui', authority: 'present_user' }, input: { ...scope, contentArtifactId: environment.contentArtifactId,
                    contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion,
                    patch: { ...(buildMachineId && { buildMachineId }), previewTemplate: {
                    v: 1, enabled: true, forkPreviews: 'off', repository, runtimeTargetLinkId: runtime.id,
                    domain: null, data: [], bindingBlueprints: [{ purpose: 'variable', name: 'SECRET', phase, source: secret }],
                } } } });
            expect(prepared).toMatchObject({ input: { contentArtifactId: expect.any(String) } });
            if (prepared && 'input' in prepared && prepared.input.contentArtifactId) {
                environment.contentArtifactId = prepared.input.contentArtifactId;
            }
        },
        /** The Home commits the prepared content, so the next save reads it back. */
        commit(prepared: Awaited<ReturnType<typeof prepare>>) {
            if (!('contentArtifactId' in prepared)) throw new Error(JSON.stringify(prepared));
            environment.contentArtifactId = prepared.contentArtifactId;
        },
        /** What the committed content remembers, as everybody who opens the Environment sees it. */
        async remembered() {
            const opened = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => accountArtifacts.read(environment.contentArtifactId,
                { prepareRecipients: false, includeSharedAudience: false }));
            return (JSON.parse(opened?.body ?? '{}') as DeploymentEnvironmentContentV1).confirmedSecretRecipients;
        },
        save: (context: ActionExecutorContext = { surface: 'cli', authority: 'present_user' }) => prepare({ context, input: { ...scope,
            set: [{ purpose: 'variable', phase: 'runtime', name: 'SECRET', source: secret }], remove: [] } }),
        run: (input: DeploymentBindingsSetInputV1, context: ActionExecutorContext = { surface: 'cli', authority: 'present_user' }) =>
            prepare({ context, input }) };
}

it('seals to the person’s own computer and names it', async () => {
    const f = await home();
    const prepared = await f.save();
    if (!('grants' in prepared)) throw new Error(JSON.stringify(prepared));
    expect(prepared.secretRecipients).toEqual([{ machineId: f.mine.wire.machineId, owner: 'you' }]);
    expect(prepared.grants).toHaveLength(1);
    expect(await openMachineSecretGrant({ grant: prepared.grants[0]!, machineId: f.mine.wire.machineId,
        installationId: f.mine.wire.installationId, installationXWingSeed: f.mine.xWingSeed })).toEqual({ kind: 'secret', value: 'private-runtime-value' });
});

it.each([
    { save: 'a person’s save', present: true },
    { save: 'a Workflow save', present: false },
])('seals nothing for $save when one own computer has no key binding', async ({ present }) => {
    const f = await home();
    const unbound = await testComputer('unbound-computer', 63);
    f.state.preparation = { runtimeInstallations: [f.mine.wire, unbound.wire] };
    f.state.rows.set(unbound.wire.machineId, publishedMachineInstallationRow({ installation: unbound.wire, owner: me }));
    const refused = await f.save(present ? undefined : workflowStep);
    expect(shown(refused)).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', effectAttempted: false,
        details: remedy('update or restart Happier on unbound-computer') });
    expect(refused).not.toHaveProperty('grants');
    expect(f.state.artifactWrites).toBe(0);
});

it('seals nothing when an own computer’s key differs from its binding', async () => {
    const f = await home();
    const { wire } = await testComputer('other-key', 64);
    f.state.preparation = { runtimeInstallations: [{ ...f.mine.wire, xWingPublicKey: wire.xWingPublicKey }] };
    expect(shown(await f.save())).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', details: remedy('my-computer') });
    expect(f.state.artifactWrites).toBe(0);
});

it('names another person’s computer when a person saves, and refuses it in a Workflow', async () => {
    const f = await home();
    const theirs = await testComputer('team-server', 65);
    f.state.preparation = { runtimeInstallations: [f.mine.wire, theirs.wire] };
    f.state.rows.set(theirs.wire.machineId, publishedMachineInstallationRow({ installation: theirs.wire, owner: teammate }));
    const prepared = await f.save();
    if (!('grants' in prepared)) throw new Error(JSON.stringify(prepared));
    expect(prepared.secretRecipients).toEqual([{ machineId: 'my-computer', owner: 'you' }, { machineId: 'team-server', owner: teammate }]);
    expect(prepared.grants).toHaveLength(2);
    const writes = f.state.artifactWrites;
    expect(shown(await f.save(workflowStep))).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required',
        details: remedy('a computer of Grace') });
    expect(f.state.artifactWrites).toBe(writes);
});

it('lets a Workflow use the Team computer the person saved for, and asks again when that computer changed', async () => {
    const f = await home();
    const theirs = await testComputer('team-server', 65);
    f.state.preparation = { runtimeInstallations: [f.mine.wire, theirs.wire] };
    f.state.rows.set('team-server', publishedMachineInstallationRow({ installation: theirs.wire, owner: teammate }));
    f.commit(await f.save());
    const byWorkflow = await f.save(workflowStep);
    expect(byWorkflow).toMatchObject({ secretRecipients: [{ machineId: 'my-computer', owner: 'you' }, { machineId: 'team-server', owner: teammate }] });
    f.commit(byWorkflow);
    // The Home names another key under the same computer and installation.
    const { wire: swapped } = await testComputer('team-server', 69);
    f.state.preparation = { runtimeInstallations: [f.mine.wire, { ...theirs.wire, xWingPublicKey: swapped.xWingPublicKey }] };
    const writes = f.state.artifactWrites;
    expect(shown(await f.save(workflowStep))).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required',
        details: remedy('a computer of Grace') });
    expect(f.state.artifactWrites).toBe(writes);
    f.commit(await f.save());
    expect(await f.save(workflowStep)).toMatchObject({ grants: [{}, {}] });
});

const teamServer = async () => {
    const { wire } = await testComputer('team-server', 65);
    const connect = (f: Awaited<ReturnType<typeof home>>) => {
        f.state.preparation = { runtimeInstallations: [wire] };
        f.state.rows.set('team-server', publishedMachineInstallationRow({ installation: wire, owner: teammate }));
        return f;
    };
    return { connect, entry: { machineId: wire.machineId, installationId: wire.installationId, installationXWingPublicKey: wire.xWingPublicKey } };
};
/** A list as the holder of another secret can make it: right in every word, but not by the person. */
const sealedBySomebodyElse = (payload: unknown) => sealAccountScopedBlobCiphertext({ kind: 'deployment_secret_recipients', payload,
    material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(99) }, randomBytes: getRandomBytes,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) });

it('believes no list for the person that somebody else wrote into the Environment', async () => {
    const { connect, entry } = await teamServer();
    const own = connect(await home());
    const { scope } = own;
    own.commit(await own.save());
    const confirmed = await own.remembered();
    const trusted = connect(await home({ team: true, confirmed }));
    await trusted.save(workflowStep);
    // Content is written only after every recipient passed. Sharing it with the Team needs the Home, which isn't here.
    expect(trusted.state.artifactWrites).toBe(1);
    const c = sealedBySomebodyElse({ homeId, environmentId: scope.environmentId, recipients: [entry] });
    const f = connect(await home({ team: true, confirmed: [{ accountId: me.accountId, c }] }));
    expect(await f.save(workflowStep)).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required' });
    expect(f.state.artifactWrites).toBe(0);
});

it('takes a list only for the Environment it was saved in, and for that Environment’s previews', async () => {
    const { connect } = await teamServer();
    const template = connect(await home({ environmentId: 'template' }));
    template.commit(await template.save());
    const confirmed = await template.remembered();
    expect(confirmed).toEqual([{ accountId: me.accountId, c: expect.any(String) }]);
    expect(JSON.stringify(confirmed)).not.toContain('team-server');
    const copied = connect(await home({ environmentId: 'other', confirmed }));
    expect(await copied.save(workflowStep)).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required' });
    expect(copied.state.artifactWrites).toBe(0);
    const preview = connect(await home({ environmentId: 'preview', previewOf: 'template', confirmed }));
    const prepared = await preview.save(workflowStep);
    expect(prepared).toMatchObject({ grants: [{ machineId: 'team-server' }] });
    preview.commit(prepared);
    expect(await preview.remembered()).toEqual(confirmed);
});

it.each(['runtime', 'build'] as const)('lets a Workflow seal a %s Preview blueprint to its computer until its key changes', async phase => {
    const theirs = await testComputer('team-server', 65);
    const builder = phase === 'build' ? await testComputer('build-server', 66) : undefined;
    const template = await home({ environmentId: 'template', runtime: theirs.wire, buildMachineId: builder?.wire.machineId });
    const recipient = builder ?? theirs;
    const rowFor = ({ wire }: typeof theirs) => ({ ...publishedMachineInstallationRow({ installation: wire, owner: teammate }),
        installationXWingPublicKey: wire.xWingPublicKey });
    template.state.rows.set(theirs.wire.machineId, rowFor(theirs));
    if (builder) template.state.rows.set(builder.wire.machineId, rowFor(builder));
    await template.savePreviewBlueprint(phase);

    const { environment, repository } = template;
    const runtimeTargetLinkId = environment.runtimeTargetLinkId!;
    const provenance = { v: 1 as const, templateEnvironmentId: environment.id, runtimeTargetLinkId,
        repository, headRepository: repository, pullRequestId: 'pr', pullRequestNumber: 1, author: { id: 'person', login: 'person' } };
    const input = DeploymentEnvironmentCreateIntentInputV1Schema.parse({ serverId: environment.serverId, projectSourceId: environment.projectSourceId,
        requestKey: 'create-preview', mode: 'apply', name: 'pr-1', protection: 'nonProduction', purpose: 'preview', deployerMode: 'managers',
        preview: { templateEnvironmentId: environment.id, expectedTemplateRevision: environment.revision,
            runtimeTargetLinkId, pullRequestId: 'pr', headSha: 'a'.repeat(40), provenance } });
    const admitted = await resolveEnvironmentCreatePreviewForHost({ input, context: workflowStep }, {
        credentials: template.credentials, serverHttpBaseUrl, readPreviewTemplate: template.readPreviewTemplate,
        async assertCurrent() {}, resolveRequestHeaders: () => ({}),
    });
    if ('errorCode' in admitted) throw new Error(admitted.errorCode);
    const preview = await home({ environmentId: 'preview', previewOf: environment.id, confirmed: admitted.confirmedSecretRecipients,
        buildMachineId: admitted.input.buildMachineId });
    preview.state.rows.set(theirs.wire.machineId, rowFor(theirs));
    if (builder) preview.state.rows.set(builder.wire.machineId, rowFor(builder));
    preview.state.preparation = { runtimeInstallations: [theirs.wire], ...(builder && { buildInstallation: builder.wire }) };
    const bindings = { ...preview.scope, set: admitted.nativeTemplate?.explicitBindings ?? [], remove: [] };
    expect(await preview.run(bindings, workflowStep)).toMatchObject({ grants: [{ machineId: recipient.wire.machineId }] });
    const swapped = await testComputer(recipient.wire.machineId, 69);
    preview.state.preparation = builder
        ? { runtimeInstallations: [theirs.wire], buildInstallation: swapped.wire }
        : { runtimeInstallations: [swapped.wire] };
    preview.state.rows.set(swapped.wire.machineId, rowFor(swapped));
    expect(await preview.run(bindings, workflowStep)).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required' });
});

it('remembers the build computer chosen in the same save, not the one it replaces', async () => {
    const [runtime, before, chosen] = [await testComputer('team-server', 65), await testComputer('old-builder', 66), await testComputer('new-builder', 67)];
    const template = await home({ environmentId: 'template', runtime: runtime.wire, buildMachineId: before.wire.machineId });
    const publish = (rows: typeof template.state.rows) => { for (const { wire } of [runtime, before, chosen]) rows.set(wire.machineId, {
        ...publishedMachineInstallationRow({ installation: wire, owner: teammate }), installationXWingPublicKey: wire.xWingPublicKey }); };
    publish(template.state.rows);
    await template.savePreviewBlueprint('build', chosen.wire.machineId);
    const confirmed = await template.remembered();
    const saveFor = async (builder: typeof chosen) => {
        const preview = await home({ environmentId: 'preview', previewOf: 'template', confirmed, buildMachineId: builder.wire.machineId });
        publish(preview.state.rows);
        preview.state.preparation = { runtimeInstallations: [runtime.wire], buildInstallation: builder.wire };
        return preview.run({ ...preview.scope, set: [{ purpose: 'variable', phase: 'build', name: 'SECRET', source: secret }], remove: [] }, workflowStep);
    };
    expect(await saveFor(chosen)).toMatchObject({ grants: [{ machineId: 'new-builder' }] });
    expect(await saveFor(before)).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required' });
});

it.each(['reinstalled', 'without a key', 'not visible'] as const)('saves preview blueprints for a teammate’s computer that is %s, and remembers nothing', async state => {
    const theirs = await testComputer('team-server', 65);
    const template = await home({ environmentId: 'template', runtime: theirs.wire });
    const row = publishedMachineInstallationRow({ installation: theirs.wire, owner: teammate });
    if (state === 'reinstalled') template.state.rows.set('team-server', { ...row, installationId: 'new-installation',
        installationXWingPublicKey: theirs.wire.xWingPublicKey });
    if (state === 'without a key') template.state.rows.set('team-server', row);
    await template.savePreviewBlueprint();
    expect(await template.remembered()).toBeUndefined();
});

it('still remembers the build computer after a Preview blueprint save', async () => {
    const [theirs, builder] = await Promise.all([testComputer('team-server', 65), testComputer('build-server', 66)]);
    const template = await home({ environmentId: 'template', runtime: theirs.wire });
    for (const { wire } of [theirs, builder]) template.state.rows.set(wire.machineId, {
        ...publishedMachineInstallationRow({ installation: wire, owner: teammate }), installationXWingPublicKey: wire.xWingPublicKey });
    template.state.preparation = { runtimeInstallations: [theirs.wire, builder.wire] };
    template.commit(await template.save());
    await template.savePreviewBlueprint();
    expect(await template.save(workflowStep)).toMatchObject({ grants: [{ machineId: 'team-server' }, { machineId: 'build-server' }] });
});

it('keeps another member’s list when the person saves', async () => {
    const { connect, entry } = await teamServer();
    const theirs = { accountId: teammate.accountId, c: sealedBySomebodyElse({ homeId, environmentId: 'environment', recipients: [entry] }) };
    const f = connect(await home({ confirmed: [theirs] }));
    f.commit(await f.save());
    f.commit(await f.save());
    expect(await f.remembered()).toEqual([theirs, { accountId: me.accountId, c: expect.any(String) }]);
    expect(await f.save(workflowStep)).toMatchObject({ grants: [{ machineId: 'team-server' }] });
});

it.each([
    { by: 'an Agent under the person’s sign-in', context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'agent' } } },
    { by: 'an approval, which lists no computers', context: { surface: 'agent', authority: 'account_automation', approvedActionReplay: { artifactId: 'approval' } } },
] as readonly { by: string; context: ActionExecutorContext }[])('remembers no Team computer from a save by $by', async ({ context }) => {
    const f = await home();
    const theirs = await testComputer('team-server', 65);
    f.state.preparation = { runtimeInstallations: [theirs.wire] };
    f.state.rows.set('team-server', publishedMachineInstallationRow({ installation: theirs.wire, owner: teammate }));
    f.commit(await f.save(context));
    expect(await f.save(workflowStep)).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required' });
});

it('sends to a computer the person can’t see only when a person saves or approved it', async () => {
    const f = await home();
    const { wire } = await testComputer('hidden', 68);
    f.state.preparation = { runtimeInstallations: [wire] };
    const agent: ActionExecutorContext = { surface: 'agent', authority: 'account_automation' };
    expect(shown(await f.save(agent))).toMatchObject({ ok: false, errorCode: 'secret_recipient_review_required', details: remedy('another person’s computer') });
    expect(f.state.artifactWrites).toBe(0);
    for (const context of [{ ...agent, approvedActionReplay: { artifactId: 'approval' } }, undefined])
        expect(await f.save(context)).toMatchObject({ secretRecipients: [{ machineId: 'hidden', owner: null }] });
});

it.each(['unbound', 'someone else’s'] as const)('sends the backup password only to a proven own copy destination, not %s', async kind => {
    const f = await home({ bindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword', source: secret }] });
    const destination = await testComputer('destination', 66);
    f.state.preparation = { runtimeInstallations: [f.mine.wire], copyRestoreInstallation: destination.wire };
    f.state.rows.set('destination', publishedMachineInstallationRow({ installation: destination.wire, owner: kind === 'unbound' ? me : teammate }));
    const input = { ...f.scope, copyRestoreSeal: { machineId: 'destination', installationId: destination.wire.installationId } };
    expect(shown(await f.run(input))).toMatchObject({ ok: false, errorCode: 'installation_key_unbound', details: remedy('destination') });
    f.state.rows.set('destination', publishedMachineInstallationRow({ installation: destination.wire, owner: me,
        boundBy: { homeId, accountId: me.accountId, contentRoot: f.contentRoot } }));
    expect(await f.run(input)).toMatchObject({ grants: [{ machineId: 'destination' }] });
});

it.each(['Duplicate', 'Move', 'ordinary destination'] as const)('handles a cross-Machine seal for %s through restore', async journey => {
    const environmentId = 'source-environment';
    const source = { schemaVersion: 1 as const, kind: 'dump' as const, environmentId, sourceId: 'database', configRevision: 1,
        repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
        snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'source', time: '2026-11-28T00:00:00Z',
            paths: ['/database.dump'], tags: [] }, totalBytesProcessed: 100, totalFilesProcessed: 1 };
    const configuration = { configRevision: 1, destinationRef: journey === 'ordinary destination'
        ? { pluginId: BACKUP_VAULT_DESTINATION_REF_V1.pluginId, localId: 's3' } : BACKUP_VAULT_DESTINATION_REF_V1,
        occurrenceId: 'backup-storage', config: {}, credentialBindings: [], sources: [
            { kind: 'dump', sourceId: source.sourceId, service: 'postgres', consistency: 'logical' },
        ], ownership: { environmentId, prefix: environmentId }, retention: { kind: 'keepEverything' } } satisfies NonNullable<DeploymentEnvironmentContentV1['backup']>;
    const f = await home({ environmentId, backup: structuredClone(configuration) });
    const target = { serverId: homeId, environmentId: 'destination-environment', machineId: 'destination',
        installationId: 'destination-installation', targetLinkId: 'destination-link', deploymentId: 'destination-deployment', expectedRevision: 7 };
    const destination = { kind: 'database' as const, service: 'postgres', database: 'app' };
    const nativeDestination = { service: destination.service, database: destination.database, adapter: 'postgres-v1' as const,
        environmentId: target.environmentId, revision: target.expectedRevision,
        stagingDatabase: 'app_staging', recoveryDatabase: 'app_recovery', databaseExists: true, hasMeaningfulData: false, writerServices: [] };
    const origin = { environmentId, targetLinkId: 'source-link' };
    const capture = { source, configuration, target: { service: destination.service, database: destination.database, adapter: 'postgres-v1' },
        sourceFormat: 'postgresCustom', repository: { repository: '/repository' } } as const;
    const backup = DeploymentBackupRunResultV1Schema.parse({ kind: 'verified', operationId: 'backup-run', manifests: [source], restoreCaptures: [capture] });
    const results = new Map<string, unknown>([['backup', backup]]);
    const workflow = walkWorkflowBlocks(createDeploymentDataMoveWorkflowV1().blocks);
    const runtime: WorkflowValueResolutionRuntime = {
        inputs: { dataMove: normalizeStrictJsonValue({ serverId: homeId, origin, restoreTarget: { ...target, destination },
            backupTarget: { ...f.scope, machineId: f.mine.wire.machineId, installationId: f.mine.wire.installationId } }) },
        item: { value: source, index: 0, position: 1, count: 1 },
        async resolveResult({ blockId }) { return normalizeStrictJsonValue(results.get(blockId)); },
        async resolveWorkspace() { throw new Error('No workspace expected'); },
    };
    const moveInput = async (id: string) => {
        const block = workflow.find(candidate => candidate.id === id);
        if (block?.kind !== 'action') throw new Error(`Missing Action ${id}`);
        return Object.fromEntries(await Promise.all(Object.entries(block.input ?? {})
            .map(async ([name, binding]) => [name, await resolveWorkflowActionFieldBinding(binding, runtime)])));
    };
    const context: ActionExecutorContext = journey === 'Move' ? workflowStep : { surface: 'ui', authority: 'present_user' };
    const seal = await f.dispatch(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, journey === 'Move'
        ? DeploymentActionInputSchemasV1[DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1].parse(await moveInput('copyRestoreSeal'))
        : { ...f.scope, copyRestoreSeal: { machineId: target.machineId, installationId: target.installationId } }, context);
    expect(vi.mocked(axios.request).mock.calls.filter(([request]) => request.method !== 'GET')).toEqual([]);
    expect(f.state.artifactWrites).toBe(0);
    if (journey === 'ordinary destination') {
        expect(seal).toMatchObject({ ok: false, errorCode: 'backup_required' });
        return;
    }
    expect(seal).toEqual({ ok: true, environmentId, revision: f.scope.expectedRevision });
    results.set('copyRestoreSeal', seal);
    if (journey === 'Move') {
        const gate = workflow.find(block => block.id === 'copyRestoreSealSucceeded');
        if (gate?.kind !== 'if') throw new Error('Move must consume the seal result');
        expect(await evaluateWorkflowCondition(gate.when, runtime)).toBe(true);
    }

    vi.mocked(identityStore.readInstallationIdentityIfExistsSync).mockReturnValue({
        ...identityStore.readInstallationIdentityIfExistsSync()!, installationId: target.installationId,
    });
    const operations = createHostActionOperationRuntime({ machineId: target.machineId, serverId: homeId,
        custodyBinding: { serverId: homeId, installationId: target.installationId }, resolveAccountId: async () => me.accountId });
    const restore = createDeploymentRestoreActionForHost({ ...target, async assertCurrent() {},
        readBackupOperations: (requestTarget, caller) => operations.readDeploymentBackupOperations({ target: requestTarget, context: caller }),
        readPreparation: (operationId, caller) => operations.readRestorePreparation({ operationId, context: caller }),
        async restore(request) {
            if (request.input.mode === 'prepare') {
                expect(request.backup).toEqual({ manifest: source, capture, carried: true });
                return { kind: 'prepared', configuration: structuredClone(configuration), prepared: { kind: 'prepared',
                    operationId: 'prepare-restore', source, sourceFormat: 'postgresCustom', destination: nativeDestination, repository: capture.repository } };
            }
            expect(request.prepared?.configuration).toEqual(configuration);
            return { kind: 'restored', verified: true, nextAction: 'none', source, steps: [], destination: nativeDestination };
        },
    });
    const restoreContext = (operationId: string): ActionExecutorContext => ({ ...context, runtimeAccountId: me.accountId,
        operationAcceptance: { actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, operationId, accept() {} } });
    const duplicateOperands = { ...target, destination, source: { kind: 'repository' as const, origin, backup,
        backupOperationId: 'backup-run', snapshotId: source.snapshot.snapshotId } };
    const prepareInput = DeploymentBackupRestoreInputV1Schema.parse(journey === 'Move' ? await moveInput('prepareRestore')
        : { ...duplicateOperands, mode: 'prepare' });
    const prepared = await restore(prepareInput, restoreContext('prepare-restore'));
    expect(prepared).toMatchObject({ kind: 'prepared', operationId: 'prepare-restore' });
    operations.store.create({ operationId: 'prepare-restore', actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, title: 'Prepare restore',
        scope: { accountId: me.accountId, machineId: target.machineId }, cancellation: 'supported', inputIdentity: JSON.stringify(prepareInput) });
    operations.store.succeed('prepare-restore', prepared);
    results.set('prepareRestore', prepared);
    const confirmInput = DeploymentBackupRestoreInputV1Schema.parse(journey === 'Move' ? await moveInput('restore')
        : { ...duplicateOperands, mode: 'confirm', prepareOperationId: 'prepare-restore' });
    expect(await restore(confirmInput, restoreContext('restore'))).toMatchObject({ kind: 'restored', verified: true });
});

it('sends the tunnel token to no computer when one of them is unproven', async () => {
    const f = await home();
    const unbound = await testComputer('unbound-computer', 67);
    f.state.rows.set('unbound-computer', publishedMachineInstallationRow({ installation: unbound.wire, owner: me }));
    const content = { contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const targets = [f.mine.wire, unbound.wire];
    const placements = targets.map(({ machineId, installationId }) => ({ placement: { serverId: homeId, accountId: me.accountId,
        environmentId: 'environment', targetLinkId: 'link', domainId: 'domain', machineId, installationId, actionOperationId: 'operation',
        requestId: 'request', nativeServer: 'public' }, content, desired: true, listener: 'public' as const }));
    const sink = (targetIndexes: readonly number[]) => bindMachineConnectorSecretsForHost({ credentials: f.credentials, serverId: homeId,
        serverHttpBaseUrl, context: {}, signal: new AbortController().signal, async assertCurrent() {},
        domain: DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'link', revision: 2,
            state: 'applying', ...content, createdByAccountId: me.accountId, createdAtMs: 1, updatedAtMs: 1, placements }),
        domainAdmissions: targetIndexes.map(index => ({ controller: f.mine.wire, target: targets[index]!, actionOperationId: 'operation' })) });
    const write = { token: new TextEncoder().encode('tunnel-token'),
        subject: { provider: { pluginId: 'happier.cloudflare', localId: 'tunnel' }, connectorId: 'connector' } };
    await expect(sink([0, 1]).write(write)).rejects.toMatchObject({ code: 'installation_key_unbound' });
    expect(f.state.connectorWrites).toBe(0);
    await expect(sink([0]).write(write)).resolves.toMatchObject({ grants: [{ machineId: 'my-computer' }] });
    expect(f.state.connectorWrites).toBe(1);
});

it.each([2, 20])('reads the receiving computers once for %i of them', async count => {
    const f = await home();
    const computers = await Promise.all(Array.from({ length: count }, (_, index) => testComputer(`computer-${index}`, 70 + index)));
    f.state.preparation = { runtimeInstallations: computers.map(item => item.wire) };
    for (const { wire } of computers) f.state.rows.set(wire.machineId, publishedMachineInstallationRow({ installation: wire, owner: me,
        boundBy: { homeId, accountId: me.accountId, contentRoot: f.contentRoot } }));
    const prepared = await f.save();
    if (!('grants' in prepared)) throw new Error(JSON.stringify(prepared));
    expect(prepared.grants).toHaveLength(count);
    expect(f.state.machineReads).toBe(1);
});
