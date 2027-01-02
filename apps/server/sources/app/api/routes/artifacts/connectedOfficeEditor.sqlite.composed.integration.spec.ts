import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, onTestFinished, test, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, PluginActionContributionV2Schema, createActionExecutor } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationBindingV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readRestrictedRequesterAccountRefusalV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { artifactsRoutes } from './artifactsRoutes';
import { createAccountArtifactStore, type ArtifactRequestAuthorizationHeaders } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { resolveExternalActionServerRequestHeaders } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createTargetActionInvocationRegistry } from '../../../../../../cli/src/plugins/runtime/invocation/targetActionRegistry';
import { createTargetActionHostBindingResolver } from '../../../../../../cli/src/plugins/runtime/hostAccess/resolve';
import { createUnavailablePluginServicesFactory } from '../../../../../../cli/src/plugins/runtime/invocation/services/factory';
import type { PluginRuntimeOccurrenceId } from '../../../../../../cli/src/plugins/runtime/runtimeSlots';
import { createManagedPluginSourceCustody } from '../../../../../../cli/src/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { requesterActionContext } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionContext';
import { createExternalActionRuntime } from '../../../../../../cli/src/daemon/externalActions/externalActionRuntime.testkit';
import { executeContributedAction } from '../../../../../../cli/src/plugins/runtime/invocation/actions/executeContributedAction';
import { createProductionPluginInvocationServiceOwners } from '../../../../../../cli/src/plugins/runtime/invocation/services/production';
import { logger } from '../../../../../../cli/src/ui/logger';
import { createCliArtifactActions } from '../../../../../../cli/src/session/actions/artifactActions';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '../../../../../../cli/src/testkit/actionTransportDeps';
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { manifest } from '../../../../../../../packages/plugins/office-editor/src/manifest';
import { openOfficeDocument } from '../../../../../../../packages/plugins/office-editor/src/openAction';
import { OFFICE_EDITOR_OPEN, officeEditorLaunch, officeEditorOpenInput, type OfficeEditorOpenInput } from '../../../../../../../packages/plugins/office-editor/src/openContract';

import { signWopiRequest } from '../../../../../../../packages/plugins/office-editor/test/signWopiRequest';
import { readConnectedRecovery } from '../../../../../../../packages/plugins/office-editor/src/workspaceDocument';

const savedBytes = await readFile(new URL('../../../../../../../packages/plugins/document-previews/test/office/fixtures/a.pptx', import.meta.url));
const draftBytes = await readFile(new URL('../../../../../../../packages/plugins/document-previews/test/office/fixtures/c.pptx', import.meta.url));
const digest = (content: Uint8Array) => createHash('sha256').update(content).digest('hex');
const bytes = await readFile(new URL('../../../../../../../packages/plugins/document-previews/test/office/fixtures/b.pptx', import.meta.url));
const sha256 = digest(bytes);
const mime = 'application/octet-stream';
const fileName = 'Deck.pptx';
const connectionLabel = 'Team Collabora';
const destination = 'https://code.test/';

test.each([
    { mode: 'plain', accessClass: 'full', loseAnswer: false },
    { mode: 'e2ee', accessClass: 'full', loseAnswer: false },
    { mode: 'plain', accessClass: 'restricted', loseAnswer: true },
    { mode: 'e2ee', accessClass: 'restricted', loseAnswer: false },
] as const)('a Home-signed own-machine Open on a $accessClass computer uses the $mode requester admission',
    async ({ mode, accessClass, loseAnswer }) => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'office-editor-home-', initAuth: true,
        initEncrypt: true, initFiles: true, env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    const app = Fastify().withTypeProvider<ZodTypeProvider>();
    const directory = await mkdtemp(join(tmpdir(), 'office-editor-draft-'));
    onTestFinished(async () => { vi.unstubAllGlobals(); await app.close(); await harness.close(); await rm(directory, { recursive: true, force: true }); });
    const homeResults: string[] = [];
    app.addHook('onResponse', async (request, reply) => {
        homeResults.push(`${request.method} ${request.routeOptions.url} ${reply.statusCode}`);
    });
    let loseUploadAnswer = false;
    let lostUploadAnswers = 0;
    app.addHook('onSend', async (request, reply, payload) => {
        if (loseUploadAnswer && request.routeOptions.url === ARTIFACT_UPLOAD_PATH_V1
            && reply.statusCode === 200 && typeof payload === 'string' && JSON.parse(payload).success === true) {
            lostUploadAnswers++;
            reply.hijack();
            reply.raw.destroy();
        }
        return payload;
    });
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerAccountEncryptionRoutes(app);
    artifactsRoutes(app);
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const enrolled = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : undefined;
    const owner = enrolled ? await db.account.findUniqueOrThrow({ where: { id: enrolled.id } })
        : await db.account.create({ data: { encryptionMode: mode } });
    const token = await auth.createToken(owner.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const keys = installationKeyPairFixture();
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, installationId: randomUUID(),
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), metadata: '{}', active: true, accessClass } });
    const artifactId = randomUUID();
    const selection = { service: { pluginId: manifest.id, localId: 'collabora' }, accountId: destination };
    const input: OfficeEditorOpenInput = { source: { kind: 'artifact', artifactId, revision: '1' },
        edition: { revision: '1', sha256 }, parentOrigin: 'http://app.test', title: connectionLabel, destination, selection };
    const target = { kind: 'machine' as const, machineId: machine.id };
    const serverIdentityId = await getOrCreateServerIdentityId();
    const credentials = { token, encryption: enrolled?.cliEncryption ?? null };
    const store = createAccountArtifactStore({ credentials, serverIdentityId, getAccountEncryptionMode: async () => mode });
    async function authorize(selected: OfficeEditorOpenInput) {
        const invoke = { action: OFFICE_EDITOR_OPEN, input: selected };
        const binding = { actionId: 'action.invoke' as const, serverIdentityId, accountId: owner.id,
            authentication: { kind: 'account' as const, tokenEpoch: owner.tokenEpoch }, requestId: randomUUID(), target };
        const envelope = enrolled ? sealExternalActionRequestV2({ binding, input: invoke,
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: enrolled.cliEncryption.machineKey }, randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })
            : { v: 1 as const, requestId: binding.requestId, target, input: invoke };
        const root = await auth.mintExternalActionExecutionAuthorization({
            ...binding, machineId: machine.id, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        }, { requestEnvelope: envelope, input: envelope.v === 1 ? invoke : { action: envelope.contributedAction },
            contributedAction: envelope.v === 2 ? envelope.contributedAction : undefined,
            verifiedPresentAccountCredential: true });
        expect(root.binding).toMatchObject({ accountId: owner.id, actionId: 'action.invoke', requestId: binding.requestId, custodianAccountId: owner.id, installationId: machine.installationId });
        expect(root.binding.restrictedTarget === true).toBe(accessClass === 'restricted');
        // Ingress supplies this private transport facet in the installed daemon. All Home HTTP effects
        // below use the minted root's requester, never the deliberately empty daemon bearer.
        const authorization = Object.defineProperty({ ...root }, 'requesterAccountProjection', {
            value: { accountEncryptionMode: mode, [requesterActionContext]: { credentials } },
        });
        return { authorization, requestId: binding.requestId };
    }
    if (mode === 'e2ee' && accessClass === 'restricted') {
        const { authorization } = await authorize(input);
        // The sender's Account-material admission runs before submission to the computer.
        expect(readRestrictedRequesterAccountRefusalV1(authorization.binding, 'account_credentials')).toMatchObject({
            ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
        });
        expect(homeResults).toEqual([]);
        return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const automation = createEmptyActionAutomationPort(owner.id);
    onTestFinished(() => automation.dispose());
    const transportRefusals: string[] = [];
    const artifactFailures: unknown[] = [];
    const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation((label, details) => {
        if (label === '[ArtifactActions] Unexpected failure') artifactFailures.push(details);
    });
    onTestFinished(() => log.mockRestore());
    const artifactAction = createCliArtifactActions({ store, beforeDelete: async () => { throw new Error('Unexpected delete'); },
        resolvePublishCaller: async () => null, authorizationHeaders: (context, effectActionId) => async (request: Parameters<ArtifactRequestAuthorizationHeaders>[0]) => {
            const result = resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request,
                daemonToken: '', serverIdentityId, privateKey: keys.secretKey, installationId: machine.installationId! });
            if (!result.ok) {
                transportRefusals.push(result.reason);
                throw Object.assign(new Error(result.reason), { code: result.reason });
            }
            return result.headers;
        } });
    const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), artifactAction, actionAutomations: automation });
    const owners = createProductionPluginInvocationServiceOwners({
        actionExecutor: executor,
        invokeContributedAction: async () => { throw new Error('Unexpected contributed call'); },
    });
    const vendor = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { n, e } = vendor.publicKey.export({ format: 'jwk' });
    const [modulus, exponent] = [n!, e!].map(value => Buffer.from(value, 'base64url').toString('base64'));
    const fetch = globalThis.fetch;
    vi.stubGlobal('fetch', (request: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        if (String(request).startsWith(destination)) return Promise.resolve(new Response(
            '<wopi-discovery><net-zone><app><action name="edit" ext="pptx" urlsrc="https://code.test/browser/cool.html?"/>' +
            '</app></net-zone>' + `<proof-key modulus="${modulus}" exponent="${exponent}" oldmodulus="${modulus}" oldexponent="${exponent}"/></wopi-discovery>`));
        return fetch(request, init);
    });

    async function open(selected: OfficeEditorOpenInput) {
        const { authorization, requestId } = await authorize(selected);
        const decision = { surface: 'ui' as const, authority: 'present_user' as const, runtimeAccountId: owner.id,
            actionRequestId: requestId, serverId: serverIdentityId, serverIdentityId, externalActionTarget: target,
            externalActionExecutionAuthorization: authorization, actionAutomationPort: automation,
            callerInputAuthorization: undefined, requesterSessionBootstrap: undefined,
            machineAdmission: { machineId: machine.id, installationId: machine.installationId!, actorAccountId: owner.id,
                custodianAccountId: owner.id, role: 'use' as const, encryptionMode: mode } };
        const route = new AbortController();
        const privateLaunch = Promise.withResolvers<ReturnType<typeof officeEditorLaunch.parse>>();
        let port: number;
        let context: PluginInvocationContext;
        let editorOutcome: ReturnType<typeof openOfficeDocument>;
        const declaration = PluginActionContributionV2Schema.parse(
            manifest.contributes?.actions?.find(action => action.id === OFFICE_EDITOR_OPEN.localId),
        );
        const runtime = createExternalActionRuntime('global', manifest.id, undefined, undefined, undefined, undefined,
            owners, 'writesRemote', undefined, {
                localId: OFFICE_EDITOR_OPEN.localId, personOnly: declaration.personOnly,
                surfaces: declaration.surfaces.filter(surface => surface !== 'voice'),
                placementBindings: declaration.placementBindings, confirmation: declaration.confirmation, inputSchema: declaration.inputSchema ?? undefined,
                run: async (actionInput, admitted) => {
                    // The loopback fixture supplies the socket publication, temporary draft directory and vendor.
                    context = {
                        ...admitted,
                        operation: { accept: (value: unknown) => privateLaunch.resolve(officeEditorLaunch.parse(value)),
                            update: () => {}, documentListener: { isRequesterCurrent: async () => true,
                                publish: async (target: { port: number }) => {
                                    port = target.port;
                                    return { url: 'https://private-route.test/', expiresAt: 12345, signal: route.signal, close: async () => route.abort() };
                                } } },
                        services: { ...admitted.services, fs: { ...admitted.services.fs, getPluginDataDirectory: async () => directory },
                            connectedAccounts: { ...admitted.services.connectedAccounts, listAccounts: async () => ({ status: 'complete',
                                accounts: [{ account: selection, displayName: connectionLabel, state: 'connected', connectedAccountBases: [], connectedAccountOrigins: [] }] }) } },
                    };
                    editorOutcome = openOfficeDocument(officeEditorOpenInput.parse(actionInput), context);
                    return await editorOutcome;
                },
            });
        onTestFinished(() => { route.abort('connector_exited'); return runtime.dispose(); });
        const outcome = executeContributedAction({
            runtimeRegistry: runtime, actionId: `${manifest.id}/${OFFICE_EDITOR_OPEN.localId}`, input: selected,
            approvalContext: decision, context: { surface: 'ui', invocationSurface: 'ui', signal },
            actionsSettings: settings, presentUserIntent: 'confirmed',
            reviewedChild: createHostReviewedChildPortV1({ actionId: 'action.invoke',
                input: { action: OFFICE_EDITOR_OPEN, input: selected }, context: decision, reviewAdmitted: true }),
        }).then(async result => {
            if (result.matched && result.result.ok && editorOutcome) return editorOutcome;
            throw new Error(`Open dispatch failed: ${JSON.stringify({ result, transportRefusals, artifactFailures, homeResults })}`);
        });
        const launch = await Promise.race([privateLaunch.promise, outcome.then(result => {
            throw new Error(`Open settled before launch: ${JSON.stringify({ result, transportRefusals, artifactFailures, homeResults })}`);
        })]);
        const source = new URL(launch.editorUrl).searchParams.get('WOPISrc')!;
        const token = launch.form.access_token;
        const request = (path = '', override?: 'LOCK' | 'UNLOCK' | 'PUT', body?: Buffer) => {
            const url = new URL(source + path);
            url.searchParams.set('access_token', token);
            return fetch('http://127.0.0.1:' + port + url.pathname + url.search, {
                method: override ? 'POST' : 'GET',
                headers: { 'x-forwarded-host': url.host, ...signWopiRequest(vendor.privateKey, token, url.href),
                    ...(override ? { 'x-wopi-override': override, 'x-wopi-lock': 'office-fixture' } : {}) },
                body: body && new Uint8Array(body),
            });
        };
        return { outcome, request, context: context! };
    }
    await runWithServerHttpBaseUrl(origin, async () => {
        const create = (id: string) => store.create({ artifactId: id, header: { title: fileName }, binary: { bytes, mime } });
        expect(await create(artifactId)).toMatchObject({ revision: { bodyVersion: 1 } });
        let competingStore = store;
        if (mode === 'plain') {
            const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: editor.id,
                accessLevel: 'edit', createdByAccountId: owner.id } });
            const editorToken = await auth.createToken(editor.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            competingStore = createAccountArtifactStore({ credentials: { token: editorToken, encryption: null },
                serverIdentityId, getAccountEncryptionMode: async () => 'plain' });
        }
        expect(await competingStore.update({ artifactId, header: { title: fileName }, binary: { bytes: savedBytes, mime },
            expectedRevision: { bodyVersion: 1, headerVersion: 1 } })).toMatchObject({ ok: true, revision: { bodyVersion: 2 } });
        const retained = await open(input);
        expect(await (await retained.request()).json()).toMatchObject({ BaseFileName: fileName });
        expect(Buffer.from(await (await retained.request('/contents')).arrayBuffer())).toEqual(bytes);
        expect((await retained.request('', 'LOCK')).status).toBe(200);
        const conflictingSave = await retained.request('/contents', 'PUT', draftBytes);
        expect(conflictingSave.status, JSON.stringify({ transportRefusals, artifactFailures, homeResults })).toBe(409);
        const revisionTwo = { revision: '2', sha256: digest(savedBytes) };
        const currentInput = { ...input, source: { kind: 'artifact' as const, artifactId, revision: '2' }, edition: revisionTwo };
        expect(await readConnectedRecovery({ source: currentInput.source, observedRevision: '2',
            observedSha256: revisionTwo.sha256, recovery: {} }, retained.context)).toMatchObject({
            kind: 'connected_recovery', recovery: { opened: input.edition, bytesBase64: draftBytes.toString('base64'),
                review: { title: connectionLabel, destination } },
        });
        expect((await retained.request('', 'UNLOCK')).status).toBe(200);
        const refused = await retained.outcome;
        expect(refused).toMatchObject({ kind: 'refused', code: 'version_mismatch', edition: input.edition,
            review: { title: connectionLabel, destination }, recovery: { id: expect.any(String) } });
        const current = await open(currentInput);
        expect((await current.request('', 'LOCK')).status).toBe(200);
        if (loseAnswer) {
            loseUploadAnswer = true;
            const unconfirmed = await current.request('/contents', 'PUT', draftBytes);
            loseUploadAnswer = false;
            expect(lostUploadAnswers).toBeGreaterThan(0);
            expect(unconfirmed.status).not.toBe(200);
            expect(await store.read(artifactId)).toMatchObject({ revision: { bodyVersion: 3 },
                provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
            expect((await current.request('/contents', 'PUT', draftBytes)).status).toBe(409);
            expect(await readConnectedRecovery({
                source: { ...currentInput.source, revision: '3' }, observedRevision: '3',
                observedSha256: digest(draftBytes), recovery: {},
            }, current.context)).toMatchObject({
                kind: 'connected_recovery', recovery: { opened: revisionTwo, bytesBase64: draftBytes.toString('base64') },
            });
            expect((await current.request('', 'UNLOCK')).status).toBe(200);
            const refused = await current.outcome;
            expect(refused).toMatchObject({ kind: 'refused', code: 'version_mismatch', edition: revisionTwo,
                recovery: { id: expect.any(String) } });
            expect(await store.read(artifactId)).toMatchObject({ revision: { bodyVersion: 3 } });
            return;
        }
        expect((await current.request('/contents', 'PUT', draftBytes)).status).toBe(200);
        expect((await current.request('/contents', 'PUT', draftBytes)).status).toBe(200);
        expect((await current.request('', 'UNLOCK')).status).toBe(200);
        const revisionThree = { revision: '3', sha256: digest(draftBytes) };
        expect(await current.outcome).toMatchObject({ kind: 'saved', edition: revisionThree });
        expect(await store.read(artifactId)).toMatchObject({ revision: { bodyVersion: 3 },
            provenance: { savedBy: { kind: 'person', accountId: owner.id } } });
        const reopened = await open({ ...currentInput, source: { ...currentInput.source, revision: '3' }, edition: revisionThree });
        expect(Buffer.from(await (await reopened.request('/contents')).arrayBuffer())).toEqual(draftBytes);
        expect((await reopened.request('', 'LOCK')).status).toBe(200);
        expect((await reopened.request('', 'UNLOCK')).status).toBe(200);
        expect(await reopened.outcome).toMatchObject({ kind: 'unchanged', edition: revisionThree });
    });
}, 60_000);

test('the target registry publishes requester ownership only for the signed Account and exact installation', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'office-editor-registry-', initAuth: true });
    onTestFinished(() => harness.close());
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
    const target = { kind: 'machine' as const, machineId: randomUUID() };
    const placement = { machineId: target.machineId, installationId: randomUUID() };
    const serverIdentityId = await getOrCreateServerIdentityId();
    const pluginId = manifest.id;
    const localId = 'probe';
    const occurrenceId = '1' as PluginRuntimeOccurrenceId;
    const registry = createTargetActionInvocationRegistry({
        actions: [{ pluginId, localId, occurrenceId, pluginVersion: manifest.version,
            sourceCustody: createManagedPluginSourceCustody('office-editor-test-generation'),
            definition: { id: localId, dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'],
                inputSchema: { type: 'object' }, resultSchema: { type: 'object' } },
            handler: async (_input, context) => ({ account: context.requesterAccount?.accountId ?? null,
                machine: { ...context.chosenMachine } }),
        }],
        readCurrentPluginOccurrenceId: () => occurrenceId,
        readMachineLocalDatabaseAgentLevel: async () => undefined,
        resolveAuthorizationFacts: () => ({ generation: { targetGeneration: occurrenceId,
            desiredGeneration: occurrenceId, appliedGeneration: occurrenceId }, resourceSelections: [],
            scopedGrants: [], operatingSystemAuthorization: [] }),
        resolveHostBinding: createTargetActionHostBindingResolver(),
        createServices: createUnavailablePluginServicesFactory(),
    });
    onTestFinished(() => registry.dispose());
    const requestId = randomUUID();
    const envelope = { v: 1 as const, requestId, target, input: { action: { pluginId, localId }, input: {} } };
    const account = { kind: 'account' as const, tokenEpoch: owner.tokenEpoch };
    const base = { actionId: 'action.invoke', ...placement, serverIdentityId, accountEncryptionMode: 'plain',
        accountId: owner.id, custodianAccountId: owner.id, requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) };
    const cases = [
        { name: 'own Account', stamp: { authentication: account }, owned: true },
        { name: 'guest', stamp: { authentication: { ...account, tokenEpoch: guest.tokenEpoch }, accountId: guest.id } },
        { name: 'Session', stamp: { authentication: account, sessionActionOrigin: { v: 1, requestId, sourceTurnId: randomUUID(),
            caller: { kind: 'session', sessionId: randomUUID(), starterDepth: 0, turnDepth: 0 }, callerPermissionMode: null },
            sessionActionSource: placement } },
        { name: 'Workflow', stamp: { authentication: account, workflowActionOrigin: { runId: randomUUID(), requestId } } },
        { name: 'terminal', stamp: { authentication: { ...account, kind: 'terminal' } } },
        { name: 'PAT', stamp: { principalId: randomUUID(), credentialId: randomUUID(), grant: API_TOKEN_FULL_GRANT_V1 } },
        { name: 'other machine', stamp: { authentication: account }, chosen: { ...placement, machineId: randomUUID() } },
        { name: 'other installation', stamp: { authentication: account }, chosen: { ...placement, installationId: randomUUID() } },
        { name: 'matching replay', stamp: { authentication: account }, replay: true, owned: true },
        { name: 'nonmatching replay', stamp: { authentication: account }, replay: true,
            chosen: { ...placement, installationId: randomUUID() } },
    ];
    for (const { name, stamp, chosen = placement, replay, owned } of cases) {
        const binding = ExternalActionExecutionAuthorizationBindingV1Schema.parse({ ...base, ...stamp });
        // Use the real Home signer after policy admission so each provenance is
        // exercised at the registry, even where an Open would be refused upstream.
        const authorization = await auth['issueExternalActionExecutionAuthorization'](binding);
        const verified = await auth.verifyExternalActionExecutionAuthorization(authorization.token);
        expect(verified, name).toEqual(binding);
        if (!verified) throw new Error('Home did not verify its signed binding');
        const result = await registry.invoke({ pluginId, localId, surface: 'cli', input: { value: 'probe' },
            approvalContext: { surface: 'cli', authority: 'present_user',
                externalActionExecutionAuthorization: { ...authorization, binding: verified },
                ...(!replay ? { machineAdmission: { ...chosen, actorAccountId: verified.accountId,
                    custodianAccountId: verified.custodianAccountId, role: 'use' as const, encryptionMode: 'plain' as const } } : {}) },
            ...(replay ? { isApprovalReplay: true, approvalReplayMachine: chosen } : {}),
        });
        expect(result, name).toMatchObject({ status: 'executed' });
        if (result.status !== 'executed') throw new Error('Registry did not invoke the probe');
        expect(result.value, name).toEqual({ account: verified.accountId, machine: {
            ...chosen, serverIdentityId, ...(owned ? { requesterOwned: true } : {}),
        } });
    }
});
