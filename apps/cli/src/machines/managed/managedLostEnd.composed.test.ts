import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { transitionManagedMachinePresetContentEncryptionModeV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { auth } from '../../../../server/sources/app/auth/auth';
import { revokeAccountSignInInTx } from '../../../../server/sources/app/auth/accountSignIns';
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { registerManagedMachineRoutes } from '../../../../server/sources/app/machines/managed/managedRoutes';
import { projectManagedMachine } from '../../../../server/sources/app/machines/managed/managedRows';
import { createReleaseLessDeclarationV1 } from '../../../../server/sources/app/plugins/availability/currentDeclaration';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { fixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createDaemonManagedMachinePolicyRuntime, readManagedMachinePolicyCensus } from '@/daemon/startup/managedMachinePolicyRuntime';
import { createManagedMachineAcquisitionDriver } from './acquire';

let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-lost-end-', initAuth: true });
    await initializeServerIdentityCache();
}, 120_000);
afterAll(async () => { if (database) await database.close(); });

type Cancellation = Readonly<{ operationCancellation: Readonly<{ onRequest(listener: () => void): () => void }> }>;
type PersonStop = Readonly<{ signal: AbortSignal; context?: Cancellation }>;

/** The host's Stop of a running Action: it ends the signal and tells whoever listens that it was asked for. */
function createStop() {
    const cancel = new AbortController();
    const listeners = new Set<() => void>();
    return { signal: cancel.signal, press() { cancel.abort(); for (const listener of listeners) listener(); },
        context: { operationCancellation: { onRequest(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; } } } };
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: unknown) => (error as { code?: string }).code ?? String(error));

/** A real Home, its managing computer and one running cloud computer. Only the provider is a fixture: `vm` is its truth. */
async function setUp(from: 'form' | 'preset' = 'form', neverBound?: 'unknown' | 'not found') {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const homeId = await getOrCreateServerIdentityId();
    const keys = installationKeyPairFixture();
    const computer = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
        installationPublicKey: keys.ed25519PublicKey, installationMlDsa65PublicKey: keys.publicKey, active: true, lastActiveAt: new Date(), pluginMaterializationRevision: BigInt(1),
        metadata: encodePlainMachineStoredContent({ host: 'managing', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/m', happyHomeDir: '/home/m/.happier' }),
        dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
    const controller = { machineId: computer.id, installationId: computer.installationId! };
    const vm = { exists: true, destroyed: 0, looks: 0 };
    const native = fixture({ privateNative: true, supportedIntents: ['start', 'stop', 'delete'], reconciliation: neverBound !== undefined,
        onNativeRole: role => { if (role === 'destroy') { vm.destroyed += 1; vm.exists = false; } },
        nativeRoleResults: { inspect: () => vm.exists
            ? { observedAt: Date.now(), availability: 'present', power: 'running' }
            : { observedAt: Date.now(), availability: 'absent' },
            reconcile: () => { vm.looks += 1; return neverBound === 'not found' ? { kind: 'rejected', code: 'managed_not_found' }
                : { kind: 'unknown', recovery: { reference: 'lost', reason: 'native_acquisition_unconfirmed' } }; } } });
    const manifest = native.runtimeRegistry.contributes.activationTargets[0]!.manifest;
    const declaration = createReleaseLessDeclarationV1(manifest);
    await db.accountPluginIntent.create({ data: { accountId: account.id, pluginId: manifest.id, enabled: true,
        writableCollections: [], releaseLessDeclaration: declaration } });
    await db.pluginMachineMaterialization.create({ data: { accountId: account.id, serverIdentityId: homeId,
        machineId: controller.machineId, materializationId: controller.installationId, pluginId: manifest.id,
        version: manifest.version, sourceClass: 'bundledFirstParty', portableRelease: false,
        archiveDigestSha256: declaration.manifestDigestSha256, uiArtifacts: [], enabled: true,
        trustState: 'trusted', observedAt: new Date() } });
    const provider = { pluginId: manifest.id, localId: 'vm' };
    const launch = { provider, schemaVersion: 1, name: 'Guest', choices: {} };
    const resource = { contributionRef: provider, schemaVersion: 1, value: {} };
    const presetId = randomUUID();
    const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: account.id,
        controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
        admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: neverBound ? 'may-exist' : 'bound', creationState: 'active', desired: 'start',
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        observation: neverBound ? { observedAt: 1, availability: 'unavailable' } : { observedAt: 1, availability: 'present', power: 'running' },
        // One made from a preset keeps what its provider said inside the preset's content, which the Home doesn't read.
        ...(from === 'preset' ? { presetId, presetRevision: 1, launch: { contentEncryptionMode: 'plain', recipients: [],
            content: { t: 'plain', v: { v: 1, name: 'Guests', launch, ...(neverBound ? {} : { nativeResult: { kind: 'bound', resource } }) } } } } : { launch, ...(neverBound ? {} : { resource }) }) } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const requests: { path: string; status: number }[] = [];
    let onAdmitted: (() => Promise<void>) | undefined;
    let onStep: ((path: string) => void) | undefined;
    let failNext: { path: string; stored: boolean } | undefined;
    let down: string | undefined;
    app.addHook('onRequest', async (request, reply) => {
        if (down && request.url.endsWith(`/${down}`)) await reply.code(503).send({ error: 'unavailable' });
        else if (failNext && !failNext.stored && request.url.endsWith(`/${failNext.path}`)) { failNext = undefined; await reply.code(503).send({ error: 'unavailable' }); }
    });
    app.addHook('onSend', async (request, reply, payload) => {
        const path = request.url.split('/').at(-1)!;
        // The Home did it, but a proxy answers in its place.
        if (failNext?.stored && path === failNext.path) { failNext = undefined; reply.code(502); payload = JSON.stringify({ error: 'bad_gateway' }); }
        requests.push({ path, status: reply.statusCode });
        onStep?.(path);
        if (path === 'admit-control' && reply.statusCode === 200) await onAdmitted?.();
        return payload;
    });
    registerExternalActionRoutes(app as Parameters<typeof registerExternalActionRoutes>[0],
        { dispatch: async () => { throw new Error('The computer runs its own Action'); } });
    registerManagedMachineRoutes(app);
    await app.ready();
    const serverUrl = 'https://lost-end.example';
    const restore = installAxiosFastifyAdapter({ app, origin: serverUrl });
    const unavailable = async (): Promise<never> => { throw new Error('No provider credentials required by fixture'); };
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: tmpdir(),
        purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
            selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
            projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable }),
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
        createRedactionLease: () => ({ add() {}, close() {} }) });
    const signIn = () => auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const operation = () => ({ operationAcceptance: { operationId: randomUUID(), accept() {} }, operationOwnerUpdate: { update() {} } });
    /** One connection of the managing computer, with the scheduler its daemon runs. */
    const connect = (token: string, cancellation?: Cancellation) => {
        const census = (signal?: AbortSignal, managedIds?: readonly string[]) => readManagedMachinePolicyCensus({ homeId, controller,
            custodianAccountId: account.id, privateKey: keys.secretKey, token, serverUrl, managedIds: managedIds ?? [row.id], signal });
        const driver = createManagedMachineAcquisitionDriver({ token, serverUrl, homeId, controller,
            externalActionMachineRequestPrivateKey: keys.secretKey, credentials: { token, encryption: null },
            runtimeRegistry: native.runtimeRegistry, managedProviderOperationAuthority: authority,
            homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl,
                revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' }),
            readPolicyCurrent: async (_managedId, signal) => (await census(signal)).machines[0] ?? null });
        const unavailableErrors: unknown[] = [];
        const runtime = createDaemonManagedMachinePolicyRuntime({ readCensus: census,
            executePolicy: async ({ machine, purpose, signal, retentionRequestId }) => ({ ok: true,
                result: await driver.executePolicy(machine, purpose, { requestId: retentionRequestId ?? randomUUID(), signal, context: { ...operation(), ...cancellation, signal } }) }),
            reconcileObservation: async (machine, signal, recordRenewalEligibility) => {
                await driver.execute('machines.managed.inspect', { homeId, managedId: machine.id }, { requestId: randomUUID(), signal,
                    policyMachine: machine, policyPurpose: { kind: 'retention' }, recordRenewalEligibility });
                return await current();
            },
            onUnavailable: error => { unavailableErrors.push(error); },
        });
        /** What a person asks for, as their own signed Action on this computer. */
        const personAsks = async (personToken: string, action: 'machines.managed.delete' | 'machines.managed.power.set',
            asked: Readonly<Record<string, string | boolean>>, stop?: PersonStop) => {
            const machine = await current();
            const requestId = randomUUID();
            const input = { homeId, managedId: row.id, expectedRevision: machine.intentRevision, when: 'now' as const, ...asked };
            const issued = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(action),
                headers: { authorization: `Bearer ${personToken}` }, payload: { v: 1, machineId: controller.machineId,
                    envelope: { v: 1, requestId, target: { kind: 'machine', machineId: controller.machineId }, input } } });
            expect(issued.statusCode, issued.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
            const signal = stop?.signal ?? new AbortController().signal;
            return await driver.execute(action, input, { requestId, signal, context: { ...operation(), ...stop?.context, signal, surface: 'cli',
                externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target } });
        };
        const personDeletes = (personToken: string, stop?: PersonStop) =>
            personAsks(personToken, 'machines.managed.delete', { intent: 'delete', reviewedDependencies: true }, stop);
        /** Something about the machine changed: the computer looks at it, and gets the time to act on it. */
        const wake = async () => { await runtime.notifyChanged(); await new Promise(resolve => setTimeout(resolve, 400)); };
        return { runtime, wake, personAsks, personDeletes, unavailableErrors, driver };
    };
    const read = () => db.managedMachine.findUniqueOrThrow({ where: { id: row.id } });
    const current = async (): Promise<ManagedMachineV1> => projectManagedMachine(await read());
    return { account, vm, requests, signIn, connect, read, current,
        onAdmitted: (run: () => Promise<void>) => { onAdmitted = run; },
        onStep: (run: (path: string) => void) => { onStep = run; },
        failOnce: (path: string, stored = false) => { failNext = { path, stored }; },
        /** Every call of this path is answered 503 until it is set back. */
        goDown: (path?: string) => { down = path; },
        /** What turning encryption on does to this row and its Account, in one transaction. */
        seal: async () => {
            const { launch: stored } = await read();
            const sealed = await transitionManagedMachinePresetContentEncryptionModeV1({ presetId, fromMode: 'plain', toMode: 'e2ee',
                source: { content: (stored as { content: unknown }).content, recipientEnvelope: null }, accountId: account.id,
                targetAccountRecipient: { recipientAccountId: account.id, bindingFingerprint: `sha256:${'a'.repeat(64)}` } as never,
                sealOwnDataKey: async () => randomBytes(105).toString('base64'), randomBytes: length => new Uint8Array(randomBytes(length)) });
            if (!sealed) throw new Error('Expected the preset content to be sealed');
            await db.$transaction([db.account.update({ where: { id: account.id }, data: { encryptionMode: 'e2ee' } }),
                db.managedMachine.update({ where: { id: row.id }, data: { launch: { contentEncryptionMode: 'e2ee', ...sealed } as never } })]);
        },
        close: async () => { restore(); await app.close(); } };
}

it.each(['control', 'everywhere, then reconnects', 'only in this browser, managing computer stays connected',
    'nobody signs out, the Account turns encryption on, managing computer stays connected',
    'nobody signs out, the second call fails once, managing computer stays connected',
    'nobody signs out, the answer to the second call is lost, managing computer stays connected',
    'control, while the managing computer looks at it at every step',
    'everywhere, then reconnects, made from a preset'] as const)(
    'deletes at the provider what the Home recorded, although something ended in between: %s', async course => {
    const home = await setUp(course.includes('preset') ? 'preset' : 'form');
    try {
        let computer = home.connect(await home.signIn());
        await computer.runtime.notifyChanged();
        const personToken = await home.signIn();
        const personSignIn = await db.accountSignIn.findFirstOrThrow({ where: { accountId: home.account.id }, orderBy: { createdAt: 'desc' } });
        home.requests.length = 0;
        // Every change of the row wakes the managing computer, also in the middle of the person's own request.
        if (course.includes('at every step')) home.onStep(path => { if (path !== 'policies') void computer.runtime.notifyChanged(); });
        home.onAdmitted(async () => {
            if (course.startsWith('control')) return;
            if (course.startsWith('everywhere')) await auth.signOutEverywhere(home.account.id);
            else if (course.includes('encryption')) await db.account.update({ where: { id: home.account.id }, data: { encryptionMode: 'e2ee' } });
            else if (course.includes('fails once')) home.failOnce('submit-intent');
            else if (course.includes('is lost')) home.failOnce('submit-intent', true);
            else expect(await inTx(tx => revokeAccountSignInInTx(tx, home.account.id, personSignIn.id))).toBe(true);
        });
        const outcome = await computer.personDeletes(personToken).then(() => 'ok', (error: unknown) => (error as { code?: string }).code ?? String(error));
        const recorded = await home.current();
        if (course.startsWith('everywhere')) {
            await computer.runtime.stop();
            computer = home.connect(await home.signIn());
        }
        // Its Home tells the computer that something about this machine changed, and on a new connection it looks at everything.
        await computer.runtime.notifyChanged();
        await vi.waitFor(async () => { expect((await home.read()).allocation).toBe('confirmed-absent'); }, 10_000).catch(() => {});
        await computer.runtime.notifyChanged();
        await computer.runtime.stop();
        expect(recorded).toMatchObject({ desired: 'delete', desiredWhen: 'now' });
        const ownSignInEnded = course.startsWith('everywhere') || course.includes('encryption');
        expect({ errors: computer.unavailableErrors, destroyed: home.vm.destroyed, vmExists: home.vm.exists, allocation: (await home.read()).allocation,
            cleanup: (await home.read()).cleanup })
            .toEqual({ errors: [], destroyed: 1, vmExists: false, allocation: 'confirmed-absent', cleanup: null });
        // Whose request it was still learns that it was accepted, and the Home gave the provider's Delete away once.
        if (!ownSignInEnded) expect(outcome).toBe('ok');
        expect(home.requests.filter(request => request.path === 'submit-intent' && request.status === 200))
            .toHaveLength(1);
    } finally { await home.close(); }
});

it.each(['while the Home does not answer the submit', 'between the recorded Delete and the submit'] as const)(
    'deletes nothing after somebody stopped their Delete %s', async course => {
    const home = await setUp();
    try {
        const computer = home.connect(await home.signIn());
        const stop = createStop();
        home.onAdmitted(async () => {
            if (course.startsWith('between')) { stop.press(); return; }
            home.goDown('submit-intent');
            home.onStep(path => { if (path === 'submit-intent' && !stop.signal.aborted) { stop.press(); setTimeout(() => home.goDown(), 50); } });
        });
        expect(await codeOf(computer.personDeletes(await home.signIn(), stop))).toBe('cancelled');
        await computer.wake();
        await computer.runtime.stop();
        expect({ destroyed: home.vm.destroyed, errors: computer.unavailableErrors, row: await home.current() })
            .toMatchObject({ destroyed: 0, errors: [], row: { desired: 'delete', allocation: 'bound', cleanup: { disposition: 'unavailable' } } });
        expect((await home.current()).submittedNativeEffect).toBeUndefined();
    } finally { await home.close(); }
});

it.each(['stopped by a person', 'stopped with the computer'] as const)("ends the managing computer's own Delete when it is %s", async course => {
    const home = await setUp();
    try {
        const stop = createStop();
        let computer = home.connect(await home.signIn(), stop.context);
        home.onAdmitted(() => auth.signOutEverywhere(home.account.id).then(() => {}));
        await codeOf(computer.personDeletes(await home.signIn()));
        await computer.runtime.stop();
        computer = home.connect(await home.signIn(), course.endsWith('person') ? stop.context : undefined);
        let stopping: Promise<void> | undefined;
        home.onStep(path => { if (path === 'admit-policy') {
            // A person's Stop is told before the work ends; the daemon's own end tells nobody.
            if (course.endsWith('person')) stop.press();
            stopping ??= computer.runtime.stop();
        } });
        await computer.runtime.notifyChanged();
        await vi.waitFor(() => { expect(stopping).toBeDefined(); });
        await stopping;
        home.onStep(() => {});
        expect(home.vm.destroyed).toBe(0);
        const next = home.connect(await home.signIn());
        await next.runtime.notifyChanged();
        await vi.waitFor(async () => { expect((await home.read()).allocation).toBe('confirmed-absent'); }, 5_000).catch(() => {});
        await next.runtime.stop();
        expect({ destroyed: home.vm.destroyed, cleanup: (await home.read()).cleanup })
            .toMatchObject(course.endsWith('person') ? { destroyed: 0, cleanup: { disposition: 'unavailable' } } : { destroyed: 1, cleanup: null });
    } finally { await home.close(); }
});

it('leaves a machine alone that somebody started again after a lost Delete', async () => {
    const home = await setUp();
    try {
        let computer = home.connect(await home.signIn());
        home.onAdmitted(() => auth.signOutEverywhere(home.account.id).then(() => {}));
        await codeOf(computer.personDeletes(await home.signIn()));
        await computer.runtime.stop();
        home.onAdmitted(async () => {});
        expect(await home.current()).toMatchObject({ desired: 'delete', cleanup: { disposition: 'pending' } });
        computer = home.connect(await home.signIn());
        await computer.personAsks(await home.signIn(), 'machines.managed.power.set', { intent: 'start' });
        await computer.wake();
        await computer.runtime.stop();
        expect({ destroyed: home.vm.destroyed, desired: (await home.current()).desired }).toEqual({ destroyed: 0, desired: 'start' });
    } finally { await home.close(); }
});

it('refuses a lost Delete to a computer that does not manage the machine', async () => {
    const home = await setUp();
    const other = await setUp();
    try {
        const computer = home.connect(await home.signIn());
        // Both share one Home; its answers pass through the second one's connection.
        other.onAdmitted(() => auth.signOutEverywhere(home.account.id).then(() => {}));
        await codeOf(computer.personDeletes(await home.signIn()));
        await computer.runtime.stop();
        const machine = await home.current();
        // The other computer signs with its own key, and even says that the machine is its own.
        const stranger = other.connect(await home.signIn());
        const { controller } = await other.current();
        const signal = new AbortController().signal;
        for (const claimed of [machine, { ...machine, controller }]) {
            const refused = await codeOf(stranger.driver.executePolicy(claimed, { kind: 'creation-cleanup' }, { requestId: randomUUID(), signal,
                context: { operationAcceptance: { operationId: randomUUID(), accept() {} }, operationOwnerUpdate: { update() {} }, signal } }));
            expect(refused).not.toBe('ok');
        }
        await stranger.runtime.stop();
        // The claim with its own name got as far as the Home, which refused it.
        expect(other.requests.filter(request => request.path === 'admit-policy').map(request => request.status)).toEqual([403]);
        expect({ destroyed: [home.vm.destroyed, other.vm.destroyed], row: await home.current() })
            .toMatchObject({ destroyed: [0, 0], row: { desired: 'delete', cleanup: { disposition: 'pending' } } });
    } finally { await other.close(); await home.close(); }
});

it.each([['form', 'unknown'], ['preset', 'unknown'], ['form', 'not found'], ['preset', 'not found']] as const)(
    'ends a lost Delete of a machine that never got an id: from a %s, the provider answers %s', async (from, answer) => {
    const home = await setUp(from, answer);
    try {
        let computer = home.connect(await home.signIn());
        home.onAdmitted(() => auth.signOutEverywhere(home.account.id).then(() => {}));
        await codeOf(computer.personDeletes(await home.signIn()));
        await computer.runtime.stop();
        home.onAdmitted(async () => {});
        home.vm.looks = 0;
        computer = home.connect(await home.signIn());
        home.onStep(path => { if (path !== 'policies') void computer.runtime.notifyChanged(); });
        await computer.runtime.notifyChanged();
        await vi.waitFor(async () => { expect((await home.current()).cleanup?.disposition).not.toBe('pending'); }, from === 'preset' ? 10_000 : 500).catch(() => {});
        // Later wakes don't look again.
        for (let count = 0; count < 3; count += 1) await computer.wake();
        const settled = answer === 'not found' ? { allocation: 'confirmed-absent' } : { allocation: 'may-exist', cleanup: { disposition: 'unavailable' } };
        // Made from the form it has nothing that its computer could prove it by: only a person's Delete looks for it by its name.
        expect({ looks: home.vm.looks, destroyed: home.vm.destroyed, row: await home.current() }).toMatchObject({ destroyed: 0,
            ...(from === 'preset' ? { looks: 1, row: settled } : { looks: 0, row: { allocation: 'may-exist', cleanup: { disposition: 'pending' } } }) });
        if (from === 'form' || answer === 'unknown') {
            home.vm.looks = 0;
            expect(await codeOf(computer.personDeletes(await home.signIn()))).toBe(answer === 'unknown' ? 'native_acquisition_unconfirmed' : 'ok');
            await computer.wake();
            expect({ looks: home.vm.looks, row: await home.current() }).toMatchObject({ looks: 1, row: settled });
        }
        expect((await home.current()).submittedNativeEffect).toBeUndefined();
        await computer.runtime.stop();
    } finally { await home.close(); }
});

it('ends the call that still holds the plain form when its Account turns encryption on between two tries', async () => {
    const home = await setUp('preset');
    try {
        const computer = home.connect(await home.signIn());
        const personToken = await home.signIn();
        home.requests.length = 0;
        let sealed: Promise<void> | undefined;
        home.onAdmitted(async () => {
            home.failOnce('submit-intent');
            home.onStep(path => { if (path === 'submit-intent') sealed ??= home.seal(); });
        });
        const outcome = await codeOf(computer.personDeletes(personToken));
        await sealed;
        // The switch ends what was allowed before it: the next try is refused for good, and nobody sent the plain form again.
        expect(outcome).toBe('invalid_token');
        expect(home.requests.map(({ path, status }) => [path, status])).toEqual([['execution-authorization', 200], ['admit-control', 200], ['submit-intent', 503], ['submit-intent', 401]]);
        // Nothing of that call is still at it, so the managing computer takes the Delete up at once. This one has no Account key to open the content with.
        await computer.wake();
        await computer.runtime.stop();
        expect(computer.unavailableErrors.map(error => (error as { code?: string }).code)).toContain('credential_unavailable');
        expect({ destroyed: home.vm.destroyed, row: await home.current() }).toMatchObject({ destroyed: 0, row: { desired: 'delete', cleanup: { disposition: 'pending' } } });
    } finally { await home.close(); }
});

it.each(['form', 'preset'] as const)('deletes on a new press when the computer ended between the recorded submit and the provider (%s)', async from => {
    const home = await setUp(from);
    try {
        const ended = home.connect(await home.signIn());
        const personToken = await home.signIn();
        const end = new AbortController();
        home.onAdmitted(async () => {
            home.failOnce('submit-intent', true);
            home.onStep(path => { if (path === 'submit-intent') end.abort(); });
        });
        await codeOf(ended.personDeletes(personToken, { signal: end.signal }));
        await ended.runtime.stop();
        home.onAdmitted(async () => {});
        const computer = home.connect(await home.signIn());
        await computer.wake();
        expect({ destroyed: home.vm.destroyed, submitted: (await home.current()).submittedNativeEffect?.intent }).toEqual({ destroyed: 0, submitted: 'delete' });
        const outcome = await codeOf(computer.personDeletes(personToken));
        await computer.runtime.stop();
        expect({ outcome, destroyed: home.vm.destroyed, allocation: (await home.read()).allocation })
            .toEqual({ outcome: 'ok', destroyed: 1, allocation: 'confirmed-absent' });
    } finally { await home.close(); }
});
