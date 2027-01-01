import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { beforeEach, afterAll, beforeAll, expect, it, vi } from 'vitest';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { auth } from '../../../../server/sources/app/auth/auth';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '../../../../server/sources/app/machines/managed/managedRoutes';
import { transitionSessionArchiveStateInTx } from '../../../../server/sources/app/session/archive/transitionSessionArchiveStateInTx';
import { projectManagedMachine } from '../../../../server/sources/app/machines/managed/managedRows';
import { createReleaseLessDeclarationV1 } from '../../../../server/sources/app/plugins/availability/currentDeclaration';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { fixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createManagedMachineAcquisitionDriver } from './acquire';
import { createDaemonManagedMachinePolicyRuntime, readManagedMachinePolicyCensus } from '@/daemon/startup/managedMachinePolicyRuntime';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { executeManagedMachinePolicyAction } from '@/daemon/startup/managedMachinePolicyAction';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { settleCommittedSessionLaunchFailure } from '@/session/services/settleCommittedSessionLaunchFailure';
import { registerSessionTurnMutationRoute } from '../../../../server/sources/app/api/routes/session/registerSessionTurnMutationRoute';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-archive-retention-', initAuth: true });
    await initializeServerIdentityCache();
}, 120_000);
afterAll(async () => { if (database) await database.close(); });

it.each([
    { name: 'standard retention', choices: ['standard'], reviewed: 'standard' },
    { name: 'Stop', choices: ['standard', 'stop'], reviewed: 'stop' },
    { name: 'Delete', choices: ['standard', 'delete'], reviewed: 'delete' },
    { name: 'Keep', choices: ['standard', 'delete', 'keep'], reviewed: 'keep' },
] as const)('reviews and saves $name through the person’s confirmation', async ({ choices, reviewed }) => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const homeId = await getOrCreateServerIdentityId();
    const { manifest } = fixture({ supportedIntents: ['start', 'stop', 'delete'] });
    const provisioner = manifest.contributes.machineProvisioners[0]!;
    const provider = { pluginId: manifest.id, localId: provisioner.id };
    const launch = { provider, schemaVersion: provisioner.schemaVersion, name: 'Guest', choices: {} };
    const initialPolicy = { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
    const machine = await db.managedMachine.create({ data: {
        homeId, custodianAccountId: owner.id, admittedActionRequestId: randomUUID(),
        admittedInput: { enrollmentAccountId: owner.id }, allocation: 'bound', creationState: 'active', desired: 'start',
        launch, resource: { contributionRef: provider, schemaVersion: provisioner.schemaVersion, value: {} },
        reviewedFacts: { launch, provisioner, optionStatus: 'current', billing: provisioner.billing,
            prerequisites: [], retentionCapabilities: provisioner.retention, ...initialPolicy },
        ...initialPolicy,
    } });
    const session = await db.session.create({ data: { accountId: owner.id, managedCreationId: machine.id,
        tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
    const token = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    registerManagedMachineRoutes(app);
    await app.ready();
    const serverUrl = 'https://retention-approval.example';
    const restore = installAxiosFastifyAdapter({ app, origin: serverUrl });
    const actionId = 'machines.managed.retention.update';
    const account = createAccountServerActionDeps({ token, serverId: homeId, serverHttpBaseUrl: serverUrl, serverIdentityId: homeId });
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: homeId, serverIdentityId: homeId, runtimeAccountId: owner.id } as const;
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } });
    const standard = { retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true };
    const readMachine = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } }));
    const cases = {
        standard: [standard, [{ path: 'retention' }, { path: 'wakeOnAcceptedMessage', value: 'true' }]],
        stop: [{ creationScopeRetention: { effect: 'stop' } }, [{ path: 'creationScopeRetention', title: 'When the session ends', value: 'Stop' }]],
        delete: [{ creationScopeRetention: { effect: 'delete' } }, [{ path: 'creationScopeRetention', title: 'When the session ends', value: 'Delete' }]],
        keep: [{ creationScopeRetention: null }, [{ path: 'creationScopeRetention', title: 'When the session ends', value: 'Keep' }]],
    } as const;
    try {
        for (const choice of choices) {
            const [change] = cases[choice];
            const before = await readMachine();
            const input = { homeId, managedId: machine.id, expectedIntentRevision: before.intentRevision, ...change };
            const reviews: { input: unknown; presentation: ReturnType<typeof describeApprovalActionFields>; machine: ManagedMachineV1 }[] = [];
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                managedMachineAction: account.managedMachineAction,
                presentUserActionConfirmation: async ({ actionId, input: actionArgs, preview }) => {
                    const presentation = describeApprovalActionFields({ actionId, actionArgs, preview });
                    reviews.push({ input: actionArgs, presentation, machine: await readMachine() });
                    return presentation.unrepresentable === null;
                },
            });
            const approved = await executor.execute(actionId, input, { ...context, actionRequestId: randomUUID(), actionsSettings: settings });
            expect(reviews, JSON.stringify(approved)).toMatchObject([{ input, machine: before, presentation: { unrepresentable: null } }]);
            if (choice === reviewed) {
                const { rows } = reviews[0]!.presentation;
                const visibleRows = rows.filter(row => row.kind === 'value' && !row.technical);
                expect(visibleRows, JSON.stringify(rows)).toEqual(expect.arrayContaining(
                    cases[choice][1].map(row => expect.objectContaining(row)),
                ));
                expect(visibleRows.some(row => row.path === 'creationScopeRetention')).toBe(choice !== 'standard');
            }
            expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
            const after = await readMachine();
            expect(after).toMatchObject({ ...standard, intentRevision: before.intentRevision + 1 });
            const scope = 'creationScopeRetention' in change ? change.creationScopeRetention : null;
            expect(after.creationScopeRetention).toEqual(scope ? { ...scope, source: { kind: 'session', sessionId: session.id } } : undefined);
        }
    } finally { restore(); await app.close(); }
});

it.each([{ reopened: false, bound: false }, { reopened: true, bound: false },
    { reopened: false, bound: true }, { reopened: true, bound: true }])(
    'retains failed birth until explicit Archive and executes its retained deletion (bound=$bound, reopened=$reopened)', async ({ reopened, bound }) => {
    const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
    const custodian = bound ? creator : await db.account.create({ data: { encryptionMode: 'plain' } });
    const homeId = await getOrCreateServerIdentityId();
    const controllerKeys = installationKeyPairFixture(), guestKeys = installationKeyPairFixture();
    const createMachine = (accountId: string, keys: typeof controllerKeys) => db.machine.create({ data: {
        id: randomUUID(), accountId, installationId: randomUUID(), installationMlDsa65PublicKey: keys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(keys.publicKey),
        active: true, lastActiveAt: new Date(),
        metadata: encodePlainMachineStoredContent({ host: 'scope-fixture', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/scope', happyHomeDir: '/home/scope/.happier' }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
    } });
    const controller = await createMachine(custodian.id, controllerKeys), guest = await createMachine(creator.id, guestKeys);
    const effects: string[] = [];
    const native = fixture({ privateNative: true, supportedIntents: ['stop', 'delete'], onNativeRole: role => { effects.push(role); } });
    const manifest = native.runtimeRegistry.contributes.activationTargets[0]!.manifest;
    const declaration = createReleaseLessDeclarationV1(manifest);
    await db.machine.update({ where: { id: controller.id }, data: { pluginMaterializationRevision: BigInt(1) } });
    await db.accountPluginIntent.create({ data: { accountId: custodian.id, pluginId: manifest.id, enabled: true,
        writableCollections: [], releaseLessDeclaration: declaration } });
    await db.pluginMachineMaterialization.create({ data: { accountId: custodian.id, serverIdentityId: homeId,
        machineId: controller.id, materializationId: controller.installationId!, pluginId: manifest.id,
        version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false,
        archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true,
        trustState: 'trusted', observedAt: new Date() } });
    const sourceId = randomUUID();
    const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
        controllerMachineId: controller.id, controllerInstallationId: controller.installationId!, ...(bound ? {} : { enrolledMachineId: guest.id }),
        admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: creator.id,
            ...(bound ? { acquisitionMode: 'resource-bound' } : {}),
            creationScopeRetention: { effect: 'delete', source: { kind: 'session', sessionId: sourceId } } },
        allocation: 'bound', creationState: 'active', desired: bound ? 'start' : 'stop', retention: { kind: 'until-delete' },
        launch: { provider: { pluginId: manifest.id, localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
        resource: { contributionRef: { pluginId: manifest.id, localId: 'vm' }, schemaVersion: 1, value: {} },
        wakeOnAcceptedMessage: false } });
    await db.session.create({ data: { id: sourceId, accountId: creator.id, managedCreationId: row.id,
        tag: sourceId, metadata: '{}', encryptionMode: 'plain' } });
    const token = await auth.createToken(custodian.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    let onPolicyAdmitted: (() => Promise<void>) | undefined;
    const mutationResponses: { status: number; body: unknown }[] = [];
    app.addHook('onSend', (request, reply, payload, done) => {
        if (request.url.endsWith('/turns/mutations') && typeof payload === 'string') {
            mutationResponses.push({ status: reply.statusCode, body: JSON.parse(payload) });
        }
        done(null, payload);
    });
    app.addHook('onSend', async (request, reply, payload) => {
        if (request.url.endsWith('/controller/admit-policy') && reply.statusCode === 200) await onPolicyAdmitted?.();
        return payload;
    });
    registerManagedMachineRoutes(app);
    registerSessionTurnMutationRoute(app);
    await app.ready();
    const serverUrl = 'https://archive-retention.example';
    const restore = installAxiosFastifyAdapter({ app, origin: serverUrl });
    const unavailable = async (): Promise<never> => { throw new Error('No provider credentials required by fixture'); };
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
        purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
            selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
            projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable }),
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
        createRedactionLease: () => ({ add() {}, close() {} }) });
    // Guest RPC is an OS/network boundary. Home verifies its genuine installation proof.
    const readIdle = async (machine: ManagedMachineV1) => {
        if (bound) throw new Error('An unenrolled Session target has no guest activity RPC');
        const context = { actorAccountId: custodian.id, custodianAccountId: creator.id, machineId: guest.id,
            installationId: guest.installationId!, role: 'manage' as const, encryptionMode: 'plain' as const };
        const method = `${guest.id}:managed.admission.drain.confirm`;
        const managedTarget = { homeId, managedId: row.id, expectedRevision: machine.intentRevision, controller: machine.controller };
        const decision = { kind: 'idle' as const, since: 0, confirmedAt: Date.now() };
        const proof = signMachineInstallationProof({ payload: { version: 1, accountId: creator.id,
            machineId: guest.id, installationId: guest.installationId!, rpcAdmission: { context, method, managedTarget, managedIdleDecision: decision } },
            privateKey: guestKeys.secretKey });
        return { ...decision, evidence: { context, method, managedTarget, decision, proof } };
    };
    const driver = createManagedMachineAcquisitionDriver({ token, serverUrl, homeId,
        controller: { machineId: controller.id, installationId: controller.installationId! },
        externalActionMachineRequestPrivateKey: controllerKeys.secretKey, credentials: { token, encryption: null },
        runtimeRegistry: native.runtimeRegistry, managedProviderOperationAuthority: authority,
        homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl,
            revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' }),
        readPolicyCurrent: async (managedId, signal) => (await readManagedMachinePolicyCensus({ homeId,
            controller: { machineId: controller.id, installationId: controller.installationId! },
            custodianAccountId: custodian.id, privateKey: controllerKeys.secretKey, token, serverUrl, managedId, signal })).machines[0] ?? null,
        managedGuestActivity: { read: readIdle, confirmIdle: readIdle,
            reopen: async () => undefined, waitForChange: async () => undefined },
    });
    try {
        expect(projectManagedMachine(row).retention).toEqual({ kind: 'until-delete' });
        const creatorToken = bound ? token : await auth.createToken(creator.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
        await runWithServerHttpBaseUrl(serverUrl, () => settleCommittedSessionLaunchFailure({ token: creatorToken, sessionId: sourceId,
            failure: { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Target preparation failed',
                errorDetail: { kind: 'launch_error', code: 'managed_target_unavailable', message: 'Target preparation failed' } } }));
        expect(mutationResponses).toEqual([expect.objectContaining({ status: 200 }), expect.objectContaining({ status: 200 })]);
        expect(await db.sessionTurn.findMany({ where: { sessionId: sourceId }, select: { status: true } })).toEqual([
            { status: 'failed' },
        ]);
        expect(await db.session.findUniqueOrThrow({ where: { id: sourceId } })).toMatchObject({
            archivedAt: null, active: false, runtimeActivityRevision: BigInt(0), latestTurnStatus: 'failed',
        });
        expect((await db.sessionTurn.findFirstOrThrow({ where: { sessionId: sourceId } })).lastRuntimeIssueJson).toBeTruthy();
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })))
            .toMatchObject({ retention: { kind: 'until-delete' }, creationScopeRetention: { effect: 'delete' } });
        expect(projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).creationScopeRetention)
            .not.toHaveProperty('endedAt');
        let restoreArchiveDatabaseSpies = () => {};
        try { await inTx(async tx => {
            expect(await tx.managedMachine.findUnique({ where: { id: row.id } })).toMatchObject({
                creationState: 'active', archivedAt: null,
                admittedInput: { enrollmentAccountId: creator.id,
                    creationScopeRetention: { effect: 'delete', source: { kind: 'session', sessionId: sourceId } } },
            });
            // Instrument the database boundary without replacing the archive,
            // source lifecycle, projection or policy owners beneath it.
            const findUnique = tx.managedMachine.findUnique.bind(tx.managedMachine);
            const findMany = tx.managedMachine.findMany.bind(tx.managedMachine);
            const exactRead = vi.spyOn(tx.managedMachine, 'findUnique').mockImplementation(findUnique);
            const scopedReads = vi.spyOn(tx.managedMachine, 'findMany').mockImplementation(findMany);
            restoreArchiveDatabaseSpies = () => { exactRead.mockRestore(); scopedReads.mockRestore(); };
            const transition = await transitionSessionArchiveStateInTx({ tx, sessionId: sourceId, wasArchived: false, archivedAt: new Date() });
            expect(transition.session).toMatchObject({ id: sourceId, accountId: creator.id, managedCreationId: row.id });
            // Lifecycle and publication reads stay bound to this resource or guest.
            for (const [query] of exactRead.mock.calls) expect(query.where).toEqual({ id: row.id });
            for (const [query] of scopedReads.mock.calls) {
                expect([{ id: { in: [row.id] } },
                    ...(bound ? [] : [{ enrolledMachineId: { in: [guest.id] } }])]).toContainEqual(query?.where);
            }
        }); } finally {
            // inTx publishes after its callback; keep real delegate methods available through that flush.
            restoreArchiveDatabaseSpies();
        }
        const archived = await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
        expect(archived.admittedInput).toMatchObject({ creationScopeRetention: { endedAt: expect.any(Number) } });
        const machine = projectManagedMachine(archived);
        expect(machine).toMatchObject({ desired: bound ? 'start' : 'stop', retention: { kind: 'unused', afterMs: 0, effect: 'delete' } });
        if (reopened) {
            await inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId: sourceId, wasArchived: true, archivedAt: null }));
            const current = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
            await expect(driver.executePolicy(current, { kind: 'retention' }, { requestId: randomUUID(),
                context: { operationAcceptance: { operationId: randomUUID(), accept() {} }, operationOwnerUpdate: { update() {} } } }))
                .rejects.toMatchObject({ code: 'intent_changed' });
            expect(effects).toEqual([]);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).allocation).toBe('bound');
            return;
        }
        if (!bound) {
            await expect(driver.executePolicy(machine, { kind: 'retention' }, { requestId: randomUUID(),
                context: { operationAcceptance: { operationId: randomUUID(), accept() {} }, operationOwnerUpdate: { update() {} } } }))
                .resolves.toMatchObject({ kind: 'accepted', managedId: row.id });
            // The enrolled guest may receive its existing Leave-before-Delete effect first.
            expect(effects.filter(role => role === 'destroy')).toEqual(['destroy']);
            expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).allocation).toBe('confirmed-absent');
            expect(await db.automation.count({ where: { accountId: creator.id } })).toBe(0);
            return;
        }
        const settled = Promise.withResolvers<void>();
        let admitted = false;
        const runtime = createDaemonManagedMachinePolicyRuntime({
            readCensus: (signal, managedIds) => readManagedMachinePolicyCensus({ homeId,
                controller: { machineId: controller.id, installationId: controller.installationId! },
                custodianAccountId: custodian.id, privateKey: controllerKeys.secretKey, token, serverUrl,
                managedIds: managedIds ?? [row.id], signal }),
            executePolicy: async ({ machine: selected, purpose, signal, retentionRequestId: requestId }) => {
                if (!requestId) throw new Error('Missing scheduler retention request identity');
                const context = { operationAcceptance: { operationId: randomUUID(), accept() {} },
                    operationOwnerUpdate: { update() {} }, signal, actionRequestId: requestId, surface: 'cli' as const,
                    runtimeAccountId: custodian.id, serverIdentityId: homeId, defaultSessionMachineId: controller.id };
                const result = await driver.executePolicy(selected, purpose, { requestId, context, signal,
                    runPolicyAction: (preview, runApproved) => executeManagedMachinePolicyAction({
                        machine: preview, purpose, context, serverId: homeId, runApproved,
                        createExecutor: overrides => createActionExecutor({ ...createUnavailableActionTransportDeps(), ...overrides }),
                    }),
                });
                return { ok: true, result };
            },
            onSettled: settled.resolve,
        });
        onPolicyAdmitted = async () => {
            const current = projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } }));
            expect(current.desired).toBe('delete');
            expect(current.submittedNativeEffect).toBeUndefined();
            admitted = true;
            await runtime.notifyChanged(true);
        };
        try {
            await runtime.notifyChanged();
            await settled.promise;
            expect(admitted).toBe(true);
        } finally { await runtime.stop(); }
        expect(effects).toEqual(['destroy']);
        expect((await db.managedMachine.findUniqueOrThrow({ where: { id: row.id } })).allocation).toBe('confirmed-absent');
        expect(await db.automation.count({ where: { accountId: creator.id } })).toBe(0);
    } finally { restore(); await app.close(); }
});
