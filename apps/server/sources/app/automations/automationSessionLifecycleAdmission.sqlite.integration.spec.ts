import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";
import {
    admitAccountWritePolicy,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    sealWorkflowCheckpointStoredEnvelopeV1,
    AutomationRunCauseSchema,
    AutomationDefinitionCreateRequestSchema,
    deriveAutomationManualOccurrenceKeyV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    createCanonicalJsonSigningInput,
} from "@happier-dev/protocol";
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectAutomationSessionLifecycleStructuralTrigger, type AutomationSessionLifecycleTrigger } from "@happier-dev/protocol/automations/automationTriggerDefinition";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { updateSessionAgentState } from "@/app/session/sessionWriteService";
import { eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedPluginInstallationPublisherHeader } from "@/testkit/pluginInstallationPublisherTestkit";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerSessionCreateOrLoadRoute } from "@/app/api/routes/session/registerSessionCreateOrLoadRoute";
import { registerSessionArchiveRoutes } from "@/app/api/routes/session/registerSessionArchiveRoutes";
import { registerSessionPatchRoute } from "@/app/api/routes/session/registerSessionPatchRoute";
import { sessionUpdateHandler } from "@/app/api/socket/sessionUpdateHandler";
import { createFakeSocket, getSocketHandler } from "@/app/api/testkit/socketHarness";
import type { ClientConnection } from "@/app/events/eventRouter";
import type { Server } from "socket.io";
import { createPlainSessionOwnerMetadataEnvelopeV1, encodeSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { deleteOwnedSession } from "@/app/session/delete/deleteOwnedSession";
import { deleteWorkflowRun } from "@/app/workflows/workflowRunService";

import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { admitSessionLifecycleAutomationRunsTx, buildLifecycleCause } from "./automationSessionLifecycleAdmission";
import { automationRunCauseSelect } from "./automationPersistenceSelect";
import { encodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";
import { claimAutomationRun, toAutomationV3WorkerClaimResponse } from "./automationClaimService";
import { admitDueAutomationScheduleTriggerTx } from "./automationRunQueueService";
import { failAutomationRun } from "./automationRunService";
import { validateSessionLifecycleTriggerRegistrationTx } from "./automationSessionLifecycleRegistration";
import { decodeAutomationRunCause, encodeAutomationRunCause } from "./automationRunCauseCodec";
import { clearAutomationRunHistory, createAutomation, deleteAutomationTrigger, getAutomation, readAutomationAccountEncryptionMigrationInventoryInTx, updateAutomationTrigger } from "./automationCrudService";
import { isAutomationOriginRunPublisherTx, readAutomationOriginTriggerIdsTx } from "./automationTriggerCauseChain";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { loadAutomationSessionLifecycleStatusProjections } from "./automationSessionLifecycleStatusProjection";
import { prepareSessionLifecyclePoolSelections } from './automationSessionLifecycleAdmission';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { applyReleasedUiV021SessionEnd } from '@/app/session/compatibility/applyReleasedUiV021SessionEnd';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { reportManagedIntent } from '@/app/machines/managed/managedMutations';

import {
    applySessionTurnMutation,
    createSessionLifecycleTrigger as trigger,
    createSourceSession as source,
    sessionLifecycleTestAuthentication as authentication,
    sessionLifecycleTestServerId as serverId,
} from "./automationSessionLifecycleAdmission.testkit";

async function observeTurnReads(write: () => Promise<void>): Promise<unknown[]> {
    const reads: unknown[] = [];
    const stop = observeSqliteRequests({ before(request) {
        if (request.model === "SessionTurn" && request.action.startsWith("find")) reads.push(request.args);
    } });
    try {
        await write();
        return reads;
    } finally { stop(); }
}

function failRunCreate(automationId: string) {
    const mutable = db as any;
    const original = mutable.$transaction;
    mutable.$transaction = async (...args: unknown[]) => {
        const operation = args[0];
        if (typeof operation !== "function") return await Reflect.apply(original, mutable, args);
        return await Reflect.apply(original, mutable, [async (tx: any) => {
            const runs = new Proxy(tx.automationRun, {
                get(target, property, receiver) {
                    if (property !== "create") return Reflect.get(target, property, receiver);
                    return (...createArgs: unknown[]) => {
                        const query = createArgs[0] as { data?: { automationId?: unknown } } | undefined;
                        if (query?.data?.automationId === automationId) throw new Error("injected Run persistence crash");
                        return Reflect.apply(target.create, target, createArgs);
                    };
                },
            });
            return await operation(new Proxy(tx, {
                get(target, property, receiver) {
                    return property === "automationRun" ? runs : Reflect.get(target, property, receiver);
                },
            }));
        }, ...args.slice(1)]);
    };
    return () => { mutable.$transaction = original; };
}

/**
 * Injects one canonical occurrence-uniqueness collision on the first Run
 * insert for an Automation. The database unique constraint is the admission
 * concurrency owner, so a concurrent winner must restart the settlement
 * transaction and rejoin rather than failing terminal Session settlement.
 */
function failFirstRunCreateWithOccurrenceConflict(automationId: string) {
    const mutable = db as any;
    const original = mutable.$transaction;
    let injected = false;
    mutable.$transaction = async (...args: unknown[]) => {
        const operation = args[0];
        if (typeof operation !== "function") return await Reflect.apply(original, mutable, args);
        return await Reflect.apply(original, mutable, [async (tx: any) => {
            const runs = new Proxy(tx.automationRun, {
                get(target, property, receiver) {
                    if (property !== "create") return Reflect.get(target, property, receiver);
                    return (...createArgs: unknown[]) => {
                        const query = createArgs[0] as { data?: { automationId?: unknown } } | undefined;
                        if (!injected && query?.data?.automationId === automationId) {
                            injected = true;
                            throw Object.assign(new Error("Unique constraint failed"), {
                                code: "P2002",
                                meta: { target: ["automationId", "occurrenceKey"] },
                            });
                        }
                        return Reflect.apply(target.create, target, createArgs);
                    };
                },
            });
            return await operation(new Proxy(tx, {
                get(target, property, receiver) {
                    return property === "automationRun" ? runs : Reflect.get(target, property, receiver);
                },
            }));
        }, ...args.slice(1)]);
    };
    return {
        restore: () => { mutable.$transaction = original; },
        didInject: () => injected,
    } as const;
}

describe("Session lifecycle Automation admission on SQLite", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-lifecycle-admission-",
            sqliteConnectionLimit: 2,
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);
    beforeEach(() => harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: serverId }));
    afterAll(async () => await harness.close());

    async function attachAccountPoolPreset(accountId: string, automationId: string) {
        const controllerId = `controller-${randomUUID()}`;
        const installationId = randomUUID();
        await db.machine.create({ data: { id: controllerId, accountId,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId, installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, accountId,
            name: storedPlainPrivateLabel('Automation pool'),
            members: { create: [{ machineId: controllerId, priorityTier: 0 }] } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId: serverId,
            custodianAccountId: accountId, name: 'Sandbox',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', controllerPoolId: poolId,
                content: { t: 'plain', v: { v: 1, name: 'Sandbox', launch: { provider: {
                    pluginId: 'fixture.machine', localId: 'sandbox' }, schemaVersion: 1,
                    name: 'Sandbox', choices: {} } } }, recipients: [] }) } });
        const stored = await db.automation.findUniqueOrThrow({ where: { id: automationId },
            select: { templateCiphertext: true } });
        const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(stored.templateCiphertext);
        if (parsed.kind !== 'available') throw new Error('Expected workflow recipe');
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...parsed.recipe, presetTarget: { homeId: serverId, presetId: preset.id },
        });
        if (recipe.kind === 'contentInvalid') throw new Error('Expected stored workflow recipe');
        await db.automation.update({ where: { id: automationId },
            data: { templateCiphertext: recipe.serialized } });
        let presenceReads = 0;
        const io: MachineDaemonPresenceSocketServer = { in: () => ({ fetchSockets: async () => {
            presenceReads++;
            return [{ data: { clientType: 'machine-scoped', userId: accountId, machineId: controllerId } }];
        } }) };
        const poolTransport = { io };
        return { controllerId, installationId, poolTransport, presenceReadCount: () => presenceReads };
    }

    it('selects a live pool controller for a Session turn while the assigned source Machine is offline', async () => {
        const current = await source();
        const terminal = await trigger({ ...current, workflow: true, policy: { kind: 'firstMatch' } });
        const { controllerId, installationId, poolTransport, presenceReadCount } =
            await attachAccountPoolPreset(current.accountId, terminal.automationId);
        const selections = await prepareSessionLifecyclePoolSelections({ sessionId: current.sessionId,
            event: 'parentTurnCompleted', transport: poolTransport });
        expect(selections.get(current.accountId)?.get(terminal.automationId)).toMatchObject({
            kind: 'resolved', controllerMachineId: controllerId,
        });
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, poolTransport,
            mutation: { v: 1, sessionId: current.sessionId, turnId: current.turnId,
                action: 'complete', mutationId: `complete-${current.suffix}`, observedAt: Date.now() },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: terminal.id },
            select: { admittedPresetPlacement: true } });
        expect(run.admittedPresetPlacement).toMatchObject({ kind: 'controller',
            controllerMachineId: controllerId, controllerInstallationId: installationId });
        const intruder = await db.account.create({ data: { publicKey: `intruder-${randomUUID()}`, encryptionMode: 'plain' },
            select: { id: true } });
        const priorPresenceReads = presenceReadCount();
        await expect(applySessionTurnMutation({ actorUserId: intruder.id, poolTransport,
            mutation: { v: 1, sessionId: current.sessionId, turnId: current.turnId,
                action: 'complete', mutationId: `intruder-${current.suffix}`, observedAt: Date.now() },
        })).resolves.toMatchObject({ ok: false, error: 'forbidden' });
        expect(presenceReadCount()).toBe(priorPresenceReads);
    });

    it('prepares only the matching Attention preset before publishing a real Session request', async () => {
        const current = await source();
        const listen = (events: Parameters<typeof trigger>[0]['events'], attentionKind?: 'approval' | 'blocked') => trigger({
            ...current, workflow: true, events, policy: { kind: 'everyMatch' },
            ...(attentionKind ? { filter: { v: 1, all: [{ field: '/attentionKind', op: 'eq', value: attentionKind }] } } : {}),
        });
        const matching = await listen(['userActionRequired'], 'approval');
        const wrongKind = await listen(['userActionRequired'], 'blocked');
        const wrongEvent = await listen(['parentTurnCompleted']);
        const matchPool = await attachAccountPoolPreset(current.accountId, matching.automationId);
        await attachAccountPoolPreset(current.accountId, wrongKind.automationId);
        await attachAccountPoolPreset(current.accountId, wrongEvent.automationId);
        const session = await db.session.findUniqueOrThrow({ where: { id: current.sessionId }, select: { agentStateVersion: true } });
        const automationRecipesRead: string[] = [];
        let poolPresenceReads = 0;
        const stop = observeSqliteRequests({ after: ({ model, action, transactionId }, result) => {
            // The admitting transaction reads the current recipe independently of pool preflight.
            if (model !== 'Automation' || action !== 'findMany' || transactionId !== undefined || !Array.isArray(result)) return;
            for (const row of result) {
                if (row && typeof row === 'object' && 'templateCiphertext' in row && typeof row.id === 'string') {
                    automationRecipesRead.push(row.id);
                }
            }
        } });
        try {
            const write = (expectedVersion: number, kind: 'decision' | 'approval') => updateSessionAgentState({
                actorUserId: current.accountId, sessionId: current.sessionId, expectedVersion,
                agentStateCiphertext: JSON.stringify({ fixture: kind }),
                userActionRequiredOccurrences: [{
                    requestId: `d3-pool-${kind}`, sourceTurnId: current.turnId,
                    requestKind: kind === 'approval' ? 'permission' : 'user_action', occurredAt: Date.now(),
                    followEvent: { kind: 'needs_you', type: kind },
                }],
                poolTransport: { readMachinePresence: async () => {
                    poolPresenceReads++;
                    return { state: 'known', machineIds: new Set([matchPool.controllerId]) };
                } },
            });
            const noMatch = await write(session.agentStateVersion, 'decision');
            expect(noMatch).toMatchObject({ ok: true });
            if (!noMatch.ok) throw new Error('Expected the unmatched Session request to publish');
            await expect(db.automationRun.count({ where: { triggerId: { in: [matching.id, wrongKind.id, wrongEvent.id] } } })).resolves.toBe(0);
            expect(automationRecipesRead).toEqual([]);
            expect(poolPresenceReads).toBe(0);

            await expect(write(noMatch.version, 'approval')).resolves.toMatchObject({ ok: true });
            expect(automationRecipesRead).toEqual([matching.automationId]);
            expect(poolPresenceReads).toBe(1);
            await expect(db.automationRun.findMany({ where: { triggerId: { in: [matching.id, wrongKind.id, wrongEvent.id] } },
                select: { triggerId: true, admittedPresetPlacement: true } })).resolves.toMatchObject([{
                triggerId: matching.id,
                admittedPresetPlacement: { kind: 'controller', controllerMachineId: matchPool.controllerId },
            }]);
        } finally { stop(); }
    });

    it('places an Attention Run on the Pool controller when the native owner tuple PATCH publishes the request', async () => {
        const current = await source();
        const matching = await trigger({ ...current, workflow: true, events: ['userActionRequired'], policy: { kind: 'everyMatch' } });
        const { controllerId, poolTransport } = await attachAccountPoolPreset(current.accountId, matching.automationId);
        const ownerMetadata = createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
        await db.session.update({ where: { id: current.sessionId },
            data: { metadataLayoutVersion: 1, ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerMetadata) } });
        const requestId = `native-pool-${current.suffix}`;
        await withAuthenticatedTestApp(app => {
            app.decorate('machineDaemonPresence', poolTransport.io);
            registerSessionPatchRoute(app);
        }, async app => {
            const response = await app.inject({ method: 'PATCH', url: `/v2/sessions/${current.sessionId}`,
                headers: { 'x-test-user-id': current.accountId, 'x-happier-account-stored-content-protocol': '4' },
                payload: { mode: 'owner', metadataLayoutVersion: 1, expectedOwnerMetadata: ownerMetadata, ownerMetadata,
                    sharedMetadata: { ciphertext: '{"v":1}', expectedVersion: 0 },
                    agentState: { ciphertext: JSON.stringify({ requests: { [requestId]: { tool: 'Write', arguments: {}, createdAt: 150 } } }),
                        expectedVersion: 0 },
                    activitySummaryV1: { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
                        pendingRequestNewestCreatedAt: 150, newUserActionRequiredOccurrences: [{
                            sourceTurnId: current.turnId, requestId, requestKind: 'permission', occurredAt: 150,
                            followEvent: { kind: 'needs_you', type: 'approval' } }] } } });
            expect(response.statusCode, response.body).toBe(200);
        });
        await expect(db.automationRun.findMany({ where: { triggerId: matching.id },
            select: { admittedPresetPlacement: true } })).resolves.toMatchObject([{
            admittedPresetPlacement: { kind: 'controller', controllerMachineId: controllerId },
        }]);
    });

    it('places an Attention Run on the Pool controller when a restricted Session socket publishes the request', async () => {
        const current = await source();
        const matching = await trigger({ ...current, workflow: true, events: ['userActionRequired'], policy: { kind: 'everyMatch' } });
        const { controllerId, poolTransport } = await attachAccountPoolPreset(current.accountId, matching.automationId);
        const ownerMetadata = createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
        const session = await db.session.update({ where: { id: current.sessionId },
            data: { metadataLayoutVersion: 1, ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerMetadata) } });
        // Another person's Machine runs this Session: its restricted Session process holds the Session key only.
        const machineOwner = await db.account.create({ data: { publicKey: `m-${randomUUID()}`, encryptionMode: 'plain' } });
        const machineId = `machine-${randomUUID()}`;
        // The tuple path reads only Machine presence from the socket server.
        const socket = createFakeSocket({ nsp: { server: poolTransport.io as unknown as Server, sockets: new Map<string, never>() }, data: {
            authAuthority: 'session_runtime', userId: current.accountId, signedCredential: { accountId: machineOwner.id },
            sessionScopedBinding: { accountId: current.accountId, sessionId: current.sessionId, machineId, proof: 'machine-access-key' },
            ephemeralRunnerAdmission: { kind: 'restricted-session', sessionId: current.sessionId,
                scope: { kind: 'runtime-socket', accountId: current.accountId, homeId: serverId, machineId,
                    installationId: `installation-${randomUUID()}`, tag: session.tag }, binding: {} },
        } });
        const connection = { connectionType: 'session-scoped', socket, userId: current.accountId,
            sessionId: current.sessionId } as unknown as ClientConnection;
        sessionUpdateHandler(current.accountId, connection.socket, connection);
        const requestId = `restricted-pool-${current.suffix}`;
        const acks: unknown[] = [];
        await getSocketHandler(socket, 'update-state')({ sid: current.sessionId, patch: {
            mode: 'owner', metadataLayoutVersion: 1, expectedOwnerMetadata: ownerMetadata, ownerMetadata,
            sharedMetadata: { ciphertext: '{"v":1}', expectedVersion: 0 },
            agentState: { ciphertext: JSON.stringify({ requests: { [requestId]: { tool: 'Write', arguments: {}, createdAt: 150 } } }),
                expectedVersion: 0 },
            activitySummaryV1: { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
                pendingRequestNewestCreatedAt: 150, newUserActionRequiredOccurrences: [{
                    sourceTurnId: current.turnId, requestId, requestKind: 'permission', occurredAt: 150,
                    followEvent: { kind: 'needs_you', type: 'approval' } }] } } }, (ack: unknown) => acks.push(ack));
        expect(acks).toMatchObject([{ success: true }]);
        await expect(db.automationRun.findMany({ where: { triggerId: matching.id },
            select: { admittedPresetPlacement: true } })).resolves.toMatchObject([{
            admittedPresetPlacement: { kind: 'controller', controllerMachineId: controllerId },
        }]);
    });

    it.each([0, 2, 20])('admits one Session birth Run for a Team preset on the person’s own pool with %i decoys', async decoys => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        const requester = await db.account.create({ data: { publicKey: `requester-${randomUUID()}`, encryptionMode: 'plain' },
            select: { id: true } });
        const colleague = await db.account.create({ data: { publicKey: `colleague-${randomUUID()}`, encryptionMode: 'plain' },
            select: { id: true } });
        const team = await db.team.create({ data: { name: 'Session birth pool' }, select: { id: true } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: requester.id, role: 'admin' },
            { teamId: team.id, accountId: colleague.id, role: 'member' },
        ] });
        const colleagueMachineId = `colleague-${randomUUID()}`;
        await db.machine.create({ data: { id: colleagueMachineId, accountId: colleague.id, metadata: '{}' } });
        const sourceMachineId = `offline-${randomUUID()}`;
        await db.machine.create({ data: { id: sourceMachineId, accountId: requester.id, metadata: '{}' } });
        const controllerMachineId = `controller-${randomUUID()}`;
        const controllerInstallationId = randomUUID();
        await db.machine.create({ data: { id: controllerMachineId, accountId: requester.id,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: controllerInstallationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey) } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, accountId: requester.id, teamId: team.id,
            name: storedPlainPrivateLabel('Birth pool'),
            members: { create: [{ machineId: controllerMachineId, priorityTier: 0 }] } } });
        const preset = await db.managedMachinePreset.create({ data: { homeId: serverId, teamId: team.id,
            teamAcquireDelegated: true, name: 'Team birth preset',
            launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', controllerPoolId: poolId,
                content: { t: 'plain', v: { v: 1, name: 'Team birth preset', launch: { provider: {
                    pluginId: 'fixture.machine', localId: 'sandbox' }, schemaVersion: 1,
                    name: 'Team birth preset', choices: {} } } }, recipients: [] }) }, select: { id: true } });
        const automationId = `birth-${randomUUID()}`;
        const triggerId = AutomationTriggerIdSchema.parse(`${automationId}-start`);
        const initialTrigger = { automationId, name: 'Birth automation', enabled: true,
            assignments: [{ machineId: sourceMachineId, enabled: true, priority: 0 }],
            executionRecipe: { v: 2 as const, templateVersion: 1, triggerEvidence: null,
                presetTarget: { homeId: serverId, presetId: preset.id },
                workflow: { t: 'plain' as const, v: { workspace: { directory: '/repo' },
                    executionTarget: { kind: 'session' as const }, inlineDefinition: {
                        version: 1 as const, inputs: [],
                        defaults: { agentTarget: { kind: 'agent' as const, identity: {
                            pluginId: 'happier.agent.test', localId: 'test' } } },
                        blocks: [{ kind: 'step' as const, id: 'prepare',
                            document: { text: 'Prepare', references: [], attachments: [] },
                            input: [], result: { kind: 'text' as const } }],
                    } } } },
            triggers: [{ triggerId, trigger: { kind: 'sessionLifecycle' as const,
                enabled: true, events: ['sessionStarted' as const], policy: { kind: 'everyMatch' as const } } }],
        };
        if (decoys > 0) {
            const { presetTarget: _preset, ...recipeWithoutPreset } = initialTrigger.executionRecipe;
            await createAutomation({ accountId: requester.id, input: AutomationDefinitionCreateRequestSchema.parse(initialTrigger) });
            for (let index = 0; index < decoys; index++) {
                const decoyId = randomUUID();
                const kind = index % 4;
                const accountId = kind === 3 ? colleague.id : requester.id;
                await createAutomation({ accountId, input: AutomationDefinitionCreateRequestSchema.parse({
                    ...initialTrigger, automationId: decoyId, enabled: kind !== 0,
                    assignments: kind === 3
                        ? [{ machineId: colleagueMachineId, enabled: true, priority: 0 }]
                        : initialTrigger.assignments,
                    executionRecipe: kind === 3 ? recipeWithoutPreset : initialTrigger.executionRecipe,
                    triggers: [{ triggerId: `${decoyId}-decoy`, trigger: {
                        ...initialTrigger.triggers[0]!.trigger, enabled: kind !== 2,
                        events: [kind === 1 ? 'sessionArchived' : 'sessionStarted'],
                    } }],
                }) });
            }
        }
        let dispatches = 0;
        let duringPoolPreflight: (() => Promise<void>) | undefined;
        const io: MachineDaemonPresenceSocketServer = { in: () => ({ fetchSockets: async () => {
            dispatches++;
            await duringPoolPreflight?.();
            return [{ data: { clientType: 'machine-scoped', userId: requester.id, machineId: controllerMachineId } }];
        } }) };
        await withAuthenticatedTestApp(app => {
            app.decorate('machineDaemonPresence', io);
            registerSessionCreateOrLoadRoute(app);
        }, async app => {
            const payload = { tag: randomUUID(), metadataLayoutVersion: 1, encryptionMode: 'plain',
                sharedMetadata: { ciphertext: '{"v":1}' }, ownerMetadata: { t: 'plain', v: { v: 1 } },
                dataEncryptionKey: null, ...(decoys === 0 ? { initialTriggers: [initialTrigger] } : {}) };
            const send = (tag = payload.tag) => app.inject({ method: 'POST', url: '/v1/sessions', payload: { ...payload, tag },
                headers: { 'x-test-user-id': requester.id, 'x-happier-account-stored-content-protocol': '4' } });
            if (decoys === 2) {
                const stopFailure = observeSqliteRequests({ before: ({ model, action, transactionId }) => {
                    if (model === 'AutomationTrigger' && action === 'findMany' && transactionId === undefined) {
                        throw new Error('injected lifecycle preflight storage failure');
                    }
                } });
                const failed = await send().finally(stopFailure);
                expect(failed.statusCode, failed.body).toBe(500);
                await expect(db.session.count({ where: { accountId: requester.id, tag: payload.tag } })).resolves.toBe(0);
                await expect(db.automationRun.count({ where: { triggerId } })).resolves.toBe(0);
            }
            let queries = 0;
            let rows = 0;
            const stop = observeSqliteRequests({ after: ({ model, action, transactionId }, result) => {
                if (model === 'AutomationTrigger' && action === 'findMany' && transactionId === undefined && Array.isArray(result)) {
                    queries++;
                    rows += result.length;
                }
            } });
            const first = await send().finally(stop);
            expect(first.statusCode, first.body).toBe(200);
            const sessionId: string = first.json().session.id;
            const runs = () => db.automationRun.findMany({ where: { causeSourceSessionId: sessionId,
                causeSessionLifecycleEvent: 'sessionStarted' }, select: { triggerId: true, admittedPresetPlacement: true } });
            expect(await runs()).toMatchObject([{ triggerId, admittedPresetPlacement: { kind: 'controller',
                controllerMachineId, controllerInstallationId } }]);
            expect.soft({ queries, rows, dispatches }).toEqual({ queries: 1, rows: decoys === 0 ? 0 : 1, dispatches: 1 });

            const reopened = await send();
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json()).toMatchObject({ created: false, session: { id: sessionId } });
            expect(await runs()).toHaveLength(1);

            if (decoys === 2) {
                const { revision } = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId }, select: { revision: true } });
                let edited: Awaited<ReturnType<typeof updateAutomationTrigger>> | undefined;
                duringPoolPreflight = async () => {
                    duringPoolPreflight = undefined;
                    edited = await updateAutomationTrigger({ accountId: requester.id, automationId, triggerId,
                        expectedRevision: revision, enabled: false });
                };
                const afterEdit = await send(randomUUID());
                expect(afterEdit.statusCode, afterEdit.body).toBe(200);
                expect(edited).toBeTruthy();
                await expect(db.automationRun.count({ where: { causeSourceSessionId: afterEdit.json().session.id } })).resolves.toBe(0);
                await expect(db.automationRun.count({ where: { triggerId } })).resolves.toBe(1);
            }
        });
    });

    it('preflights the secondary provider-limit event and skips an unrelated pool target', async () => {
        const current = await source();
        const eligible = await trigger({ ...current, workflow: true, events: ['usageLimitOrAuthFailed'], policy: { kind: 'firstMatch' } });
        const wrongEvent = await trigger({ ...current, workflow: true, events: ['parentTurnCompleted'], policy: { kind: 'firstMatch' } });
        const { controllerId, installationId, poolTransport, presenceReadCount } =
            await attachAccountPoolPreset(current.accountId, eligible.automationId);
        // Share the recipe so both targets would dispatch against the same live controller without event narrowing.
        const { templateCiphertext } = await db.automation.findUniqueOrThrow({
            where: { id: eligible.automationId }, select: { templateCiphertext: true },
        });
        await db.automation.update({ where: { id: wrongEvent.automationId }, data: { templateCiphertext } });
        const before = presenceReadCount();
        expect((await prepareSessionLifecyclePoolSelections({ sessionId: current.sessionId,
            event: 'sessionArchived', transport: poolTransport })).size).toBe(0);
        expect(presenceReadCount()).toBe(before);

        const observedAt = Date.now();
        const mutation = { v: 1, sessionId: current.sessionId, turnId: current.turnId, action: 'fail',
            mutationId: `provider-pool-${current.suffix}`, observedAt,
            issue: { v: 1, scope: 'primary_session', status: 'failed', code: 'provider_rate_limit',
                source: 'agent_session_error', occurredAt: observedAt,
                failureCause: { phase: 'turn', failureReason: 'rate_limit' } } } as const;
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, poolTransport, mutation }))
            .resolves.toMatchObject({ ok: true, didApply: true });
        expect(presenceReadCount() - before).toBe(1);
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, poolTransport, mutation }))
            .resolves.toMatchObject({ ok: true, didApply: false });
        const runs = await db.automationRun.findMany({ where: { causeSourceSessionId: current.sessionId },
            select: { triggerId: true, causeSessionLifecycleEvent: true, admittedPresetPlacement: true } });
        expect(runs).toMatchObject([{ triggerId: eligible.id, causeSessionLifecycleEvent: 'usageLimitOrAuthFailed',
            admittedPresetPlacement: { kind: 'controller', controllerMachineId: controllerId,
                controllerInstallationId: installationId } }]);
    });

    it('uses pool placement for a released UI Stop that settles the current Turn', async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true, events: ['parentTurnCancelled'] });
        const { controllerId, installationId, poolTransport } =
            await attachAccountPoolPreset(current.accountId, attached.automationId);
        await db.session.update({ where: { id: current.sessionId }, data: { active: true } });
        await expect(applyReleasedUiV021SessionEnd({ accountId: current.accountId,
            sessionId: current.sessionId, observedAt: Date.now() + 1_000,
            poolTransport })).resolves.toMatchObject({ status: 'applied' });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id },
            select: { admittedPresetPlacement: true } });
        expect(run.admittedPresetPlacement).toMatchObject({ kind: 'controller',
            controllerMachineId: controllerId, controllerInstallationId: installationId });
    });

    it('uses pool placement when publisher close settles the current Turn', async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true, events: ['parentTurnCancelled'] });
        const { controllerId, installationId, poolTransport } =
            await attachAccountPoolPreset(current.accountId, attached.automationId);
        const sourceMachineId = `source-${randomUUID()}`;
        await db.machine.create({ data: { id: sourceMachineId, accountId: current.accountId,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.accessKey.create({ data: { accountId: current.accountId, machineId: sourceMachineId,
            sessionId: current.sessionId, data: 'encrypted' } });
        const presence = createSessionPublisherPresence({ poolTransport: () => poolTransport });
        const socket = {};
        const registered = await presence.registerPublisher({ socket,
            binding: { accountId: current.accountId, machineId: sourceMachineId, sessionId: current.sessionId },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
        expect(registered.status).toBe('registered');
        await expect(presence.closePublisher({ socket })).resolves.toMatchObject({ status: 'closed' });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id },
            select: { admittedPresetPlacement: true } });
        expect(run.admittedPresetPlacement).toMatchObject({ kind: 'controller',
            controllerMachineId: controllerId, controllerInstallationId: installationId });
    });

    it('uses pool placement when a native Delete report closes the installed publisher', async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true, events: ['parentTurnCancelled'] });
        const { controllerId, installationId, poolTransport } =
            await attachAccountPoolPreset(current.accountId, attached.automationId);
        const sourceMachineId = `managed-guest-${randomUUID()}`;
        const sourceInstallationId = randomUUID();
        await db.machine.create({ data: { id: sourceMachineId, accountId: current.accountId,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: sourceInstallationId } });
        await db.session.update({ where: { id: current.sessionId }, data: { runtimeMachineTarget: {
            homeId: serverId, machineId: sourceMachineId, installationId: sourceInstallationId,
        } } });
        await db.accessKey.create({ data: { accountId: current.accountId, machineId: sourceMachineId,
            sessionId: current.sessionId, data: 'encrypted' } });
        const presence = createSessionPublisherPresence();
        const socket = {};
        const registered = await presence.registerPublisher({ socket,
            binding: { accountId: current.accountId, machineId: sourceMachineId, sessionId: current.sessionId },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
        expect(registered.status).toBe('registered');
        const nativeControllerId = `native-controller-${randomUUID()}`;
        const nativeInstallationId = randomUUID();
        await db.machine.create({ data: { id: nativeControllerId, accountId: current.accountId,
            metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: nativeInstallationId } });
        const managed = await db.managedMachine.create({ data: { homeId: serverId,
            custodianAccountId: current.accountId, controllerMachineId: nativeControllerId,
            controllerInstallationId: nativeInstallationId, admittedActionRequestId: `create-${current.suffix}`,
            admittedInput: {}, launch: { provider: { pluginId: 'fixture.machine', localId: 'sandbox' },
                schemaVersion: 1, name: 'Sandbox', choices: {} },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            allocation: 'bound', enrolledMachineId: sourceMachineId } });
        const report = { homeId: serverId, managedId: managed.id, expectedIntentRevision: 0,
            requestId: `delete-${current.suffix}`,
            controller: { machineId: nativeControllerId, installationId: nativeInstallationId } };
        await db.managedMachine.update({ where: { id: managed.id }, data: { admittedInput: {
            submittedEffect: { ...report, intent: 'delete' },
        } } });
        await expect(reportManagedIntent({ ...report, result: { kind: 'confirmed' },
            observation: { observedAt: 1, availability: 'absent' } }, poolTransport))
            .resolves.toMatchObject({ machine: { allocation: 'confirmed-absent' } });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id },
            select: { admittedPresetPlacement: true } });
        expect(run.admittedPresetPlacement).toMatchObject({ kind: 'controller',
            controllerMachineId: controllerId, controllerInstallationId: installationId });
    });

    it.each(["user", "agent_session", "host", "workflow"] as const)(
        "publishes an accepted %s turn start once, preserving its initiator through replay, re-begin and touch",
        async (initiator) => {
            const current = await source();
            const attached = await trigger({ ...current, events: ["parentTurnStarted"], policy: { kind: "everyMatch" } });
            const turnId = `accepted-${current.suffix}`;
            const observedAt = Date.now();
            const mutation = {
                v: 1 as const, sessionId: current.sessionId, turnId, action: "begin" as const,
                mutationId: `accepted-begin-${current.suffix}`, observedAt, initiator, workDepth: 2,
                ...(initiator === "workflow" ? {
                    workflowInvocation: { runId: `run-${current.suffix}`, invocationRecordId: `invocation-${current.suffix}` },
                } : {}),
            };
            const reads = await observeTurnReads(async () => {
                await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
                    .resolves.toMatchObject({ ok: true, didApply: true });
            });
            const fires = initiator === "user" || initiator === "agent_session";
            const runs = await db.automationRun.findMany({ where: { triggerId: attached.id } });
            expect(runs).toHaveLength(fires ? 1 : 0);
            // Mutation lookup and input reconciliation still read the new Turn.
            expect(reads).toHaveLength(2);
            expect(reads).not.toContainEqual(expect.objectContaining({ select: { initiator: true } }));
            if (fires) {
                expect(decodeAutomationRunCause(runs[0]!)).toMatchObject({
                    kind: "trigger", triggerKind: "sessionLifecycle", triggerId: attached.id,
                    occurredAt: observedAt, evidence: { event: "parentTurnStarted",
                        sourceSessionId: current.sessionId, sourceTurnId: turnId, policy: { kind: "everyMatch" } },
                });
            }
            await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
                .resolves.toMatchObject({ ok: true, didApply: false });
            await expect(applySessionTurnMutation({ actorUserId: current.accountId,
                mutation: { ...mutation, mutationId: `rebegin-${current.suffix}`, observedAt: observedAt + 1,
                    initiator: "user", workflowInvocation: undefined } }))
                .resolves.toMatchObject({ ok: true, didApply: true });
            await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
                v: 1, sessionId: current.sessionId, turnId, action: "touch_active",
                mutationId: `touch-${current.suffix}`, observedAt: observedAt + 2,
            } })).resolves.toMatchObject({ ok: true, didApply: true });
            expect(await db.sessionTurn.findUniqueOrThrow({
                where: { sessionId_turnId: { sessionId: current.sessionId, turnId } },
                select: { initiator: true, workDepth: true },
            })).toEqual({ initiator, workDepth: 2 });
            expect(await db.automationRun.count({ where: { triggerId: attached.id } })).toBe(fires ? 1 : 0);
        },
    );

    it("starts a next-time Turn starts trigger once, on the next Turn after saving", async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true, events: ["parentTurnStarted"],
            policy: { kind: "firstMatch" } });
        const observedAt = Date.now();
        const begin = async (turnId: string, offset: number) => await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, turnId, action: "begin", initiator: "user", workDepth: 0,
                mutationId: `begin-${turnId}`, observedAt: observedAt + offset },
        });
        const complete = async (turnId: string, offset: number) => await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, turnId, action: "complete",
                mutationId: `complete-${turnId}`, observedAt: observedAt + offset },
        });
        const runs = () => db.automationRun.findMany({ where: { triggerId: attached.id } });
        await expect(runs()).resolves.toHaveLength(0);
        await expect(complete(current.turnId, 0)).resolves.toMatchObject({ ok: true, didApply: true });
        const nextTurnId = `next-${current.suffix}`;
        await expect(begin(nextTurnId, 1)).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(complete(nextTurnId, 2)).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(begin(`later-${current.suffix}`, 3)).resolves.toMatchObject({ ok: true, didApply: true });
        const started = await runs();
        expect(started).toHaveLength(1);
        expect(decodeAutomationRunCause(started[0]!)).toMatchObject({
            kind: "trigger", triggerKind: "sessionLifecycle",
            evidence: { event: "parentTurnStarted", sourceTurnId: nextTurnId },
        });
    });

    it.each(["user", "agent_session", "host", "workflow"] as const)(
        "admits needs-you for %s turns but reserves turn-end occurrences only for user and agent-session turns",
        async (initiator) => {
            const current = await source({ initiator });
            const terminal = await trigger({ ...current, policy: { kind: "firstMatch" } });
            const needsYou = await trigger({ ...current, events: ["userActionRequired"], policy: { kind: "everyMatch" } });
            const reads = await observeTurnReads(async () => {
                await expect(updateSessionAgentState({
                    actorUserId: current.accountId, sessionId: current.sessionId,
                    expectedVersion: 0, agentStateCiphertext: "{}",
                    userActionRequiredOccurrences: [{ sourceTurnId: current.turnId,
                        requestId: `request-${current.suffix}`, requestKind: "permission", occurredAt: Date.now() }],
                })).resolves.toMatchObject({ ok: true });
            });
            await expect(db.automationRun.count({ where: { triggerId: needsYou.id } })).resolves.toBe(1);
            expect(reads).toEqual([expect.objectContaining({
                where: { sessionId_turnId: { sessionId: current.sessionId, turnId: current.turnId } },
                select: { status: true, initiator: true, workDepth: true, workflowInvocationJson: true },
            })]);
            await expect(applySessionTurnMutation({
                actorUserId: current.accountId,
                mutation: { v: 1, sessionId: current.sessionId, turnId: current.turnId,
                    action: "complete", mutationId: `complete-${current.suffix}`, observedAt: Date.now() },
            })).resolves.toMatchObject({ ok: true, didApply: true });
            const fires = initiator === "user" || initiator === "agent_session";
            await expect(db.automationRun.count({ where: { triggerId: terminal.id } })).resolves.toBe(fires ? 1 : 0);
            await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: terminal.id } }))
                .resolves.toMatchObject({ remainingOccurrences: fires ? 0 : 1 });
        },
    );

    it("admits a typed provider failure before expiring matching current-turn triggers", async () => {
        const current = await source();
        const exact = await trigger({ ...current, scoped: true, events: ["usageLimitOrAuthFailed"] });
        const first = await trigger({ ...current, events: ["usageLimitOrAuthFailed"], policy: { kind: "firstMatch" } });
        const ordinary = await trigger({ ...current, events: ["parentTurnFailed"], policy: { kind: "everyMatch" } });
        const observedAt = Date.now();
        const mutation = {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, action: "fail",
            mutationId: `provider-limit-${current.suffix}`, observedAt,
            issue: { v: 1, scope: "primary_session", status: "failed", code: "provider_rate_limit",
                source: "agent_session_error", occurredAt: observedAt,
                failureCause: { phase: "turn", failureReason: "rate_limit" } },
        } as const;
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
            .resolves.toMatchObject({ ok: true, didApply: true });
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
            .resolves.toMatchObject({ ok: true, didApply: false });
        const runs = await db.automationRun.findMany({ where: { accountId: current.accountId },
            select: { triggerId: true, causeSessionLifecycleEvent: true, causeSourceTurnId: true } });
        expect(runs).toHaveLength(3);
        expect(runs).toEqual(expect.arrayContaining([
            { triggerId: exact.id, causeSessionLifecycleEvent: "usageLimitOrAuthFailed", causeSourceTurnId: current.turnId },
            { triggerId: first.id, causeSessionLifecycleEvent: "usageLimitOrAuthFailed", causeSourceTurnId: current.turnId },
            { triggerId: ordinary.id, causeSessionLifecycleEvent: "parentTurnFailed", causeSourceTurnId: current.turnId },
        ]));
        await expect(db.automationTrigger.findUniqueOrThrow({ where: { id: first.id } }))
            .resolves.toMatchObject({ remainingOccurrences: 0 });
    });

    it("suppresses produced usage-limit recursion and preserves match policies on a later user turn", async () => {
        const current = await source();
        const first = await trigger({ ...current, workflow: true, events: ["usageLimitOrAuthFailed"], policy: { kind: "firstMatch" } });
        const every = await trigger({ ...current, workflow: true, events: ["usageLimitOrAuthFailed"], policy: { kind: "everyMatch" } });
        const observedAt = Date.now();
        const fail = async (turnId: string, offset: number) => {
            const mutation = { v: 1, sessionId: current.sessionId, turnId, action: "fail",
                mutationId: `usage-failure-${turnId}`, observedAt: observedAt + offset,
                issue: { v: 1, scope: "primary_session", status: "failed", code: "provider_rate_limit",
                    source: "agent_session_error", occurredAt: observedAt + offset,
                    failureCause: { phase: "turn", failureReason: "rate_limit" } } } as const;
            await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
                .resolves.toMatchObject({ ok: true, didApply: true });
            await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation }))
                .resolves.toMatchObject({ ok: true, didApply: false });
        };
        await fail(current.turnId, 0);
        const rootRun = await db.automationRun.findFirstOrThrow({ where: { triggerId: every.id } });
        const childTurnId = `usage-child-${current.suffix}`;
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: childTurnId, action: "begin",
            mutationId: `begin-${childTurnId}`, observedAt: observedAt + 10,
            initiator: "workflow", workDepth: 2,
            workflowInvocation: { runId: rootRun.id, invocationRecordId: `usage-invocation-${current.suffix}` },
        } })).resolves.toMatchObject({ ok: true, didApply: true });
        await fail(childTurnId, 20);
        // The real failed-turn producer follows its parent Run's cause. It must
        // not recursively admit the same everyMatch trigger or spend a budget.
        expect(await db.automationRun.count({ where: { triggerId: every.id } })).toBe(1);
        expect(await db.automationRun.count({ where: { triggerId: first.id } })).toBe(1);
        const laterTurnId = `usage-later-user-${current.suffix}`;
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: laterTurnId, action: "begin",
            mutationId: `begin-${laterTurnId}`, observedAt: observedAt + 30,
            initiator: "user", workDepth: 2,
        } })).resolves.toMatchObject({ ok: true, didApply: true });
        await fail(laterTurnId, 40);
        expect(await db.automationRun.findMany({ where: { triggerId: every.id },
            orderBy: { causeOccurredAt: "asc" }, select: { causeSourceTurnId: true, causeSessionLifecycleEvent: true } }))
            .toEqual([current.turnId, laterTurnId].map(causeSourceTurnId => ({
                causeSourceTurnId, causeSessionLifecycleEvent: "usageLimitOrAuthFailed",
            })));
        expect(await db.automationRun.count({ where: { triggerId: first.id } })).toBe(1);
        expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: first.id } }))
            .toMatchObject({ remainingOccurrences: 0 });
        expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: every.id } }))
            .toMatchObject({ remainingOccurrences: null });
    });

    it("creates one Run per trigger and replay creates none additional", async () => {
        const current = await source();
        const first = await trigger(current);
        const second = await trigger({ ...current, suffix: `${current.suffix}-2` });
        const completedAt = Date.now();
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, mutationId: `complete-${current.suffix}`, action: "complete", turnId: current.turnId, observedAt: completedAt },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.automationRun.count({ where: { triggerId: { in: [first.id, second.id] } } })).resolves.toBe(2);
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, mutationId: `replay-${current.suffix}`, action: "complete", turnId: current.turnId, observedAt: completedAt + 1 },
        })).resolves.toMatchObject({ ok: true, didApply: false });
        await expect(db.automationRun.count({ where: { triggerId: { in: [first.id, second.id] } } })).resolves.toBe(2);
    });

    it("keeps a completed source's review-parked Workflow Run active in lifecycle trigger HTTP status", async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true });
        const noRun = await trigger({ ...current, workflow: true, triggerEnabled: false });
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, action: "complete",
            mutationId: `complete-${current.suffix}`, observedAt: Date.now(),
        } })).resolves.toMatchObject({ ok: true, didApply: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
        expect(run).toMatchObject({ workflowCustodyState: "pending", causeSourceTurnId: current.turnId });
        expect(await db.automationRun.count({ where: { triggerId: noRun.id } })).toBe(0);
        await db.automationRun.update({ where: { id: run.id }, data: { state: "waiting_for_review" } });

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": current.accountId };
            const readStatus = async (automationId: string, triggerId: string) => {
                const detail = await app.inject({ method: "GET", url: `/v3/automations/${automationId}`, headers });
                expect(detail.statusCode, detail.body).toBe(200);
                const list = await app.inject({ method: "GET", url: "/v3/automations", headers });
                expect(list.statusCode, list.body).toBe(200);
                const definition = list.json().automations.find((item: { id: string }) => item.id === automationId);
                const status = detail.json().triggers.find((item: { id: string }) => item.id === triggerId).status;
                expect(definition.triggers.find((item: { id: string }) => item.id === triggerId).status).toEqual(status);
                return status;
            };
            expect(await readStatus(attached.automationId, attached.id)).toEqual({ state: "running", runId: run.id });
            expect(await readStatus(noRun.automationId, noRun.id)).toEqual({ state: "finished", runId: null });
            expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).state).toBe("waiting_for_review");
            await db.automationRun.update({ where: { id: run.id }, data: { state: "succeeded", workflowCustodyState: "settled" } });
            expect(await readStatus(attached.automationId, attached.id)).toEqual({ state: "finished", runId: run.id });
        });
    });

    it("reads only the latest applicable lifecycle Run per demanded trigger regardless of retained history", async () => {
        const current = await source();
        const exact = await trigger(current);
        const recurring = await trigger({ ...current, workflow: true, policy: { kind: "everyMatch" } });
        const noRun = await trigger({ ...current, triggerEnabled: false });
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, action: "complete",
            mutationId: `complete-${current.suffix}`, observedAt: Date.now(),
        } })).resolves.toMatchObject({ ok: true, didApply: true });
        const exactRun = await db.automationRun.findFirstOrThrow({ where: { triggerId: exact.id } });
        const recurringRun = await db.automationRun.findFirstOrThrow({ where: { triggerId: recurring.id } });
        const latestAt = new Date(Date.now() + 1_000);
        const parkedId = `z-${randomUUID()}`;
        await db.automationRun.update({ where: { id: exactRun.id }, data: { state: "succeeded" } });
        await db.automationRun.createMany({ data: [
            ...[exactRun, recurringRun].flatMap(run => Array.from({ length: 40 }, (_, index) => ({
                ...run, id: randomUUID(), occurrenceKey: `history-${randomUUID()}`,
                createdAt: new Date(run.createdAt.getTime() - index - 1), state: "succeeded" as const,
            }))),
            // Exact-turn selection must happen before choosing the latest row.
            { ...exactRun, id: randomUUID(), occurrenceKey: `other-turn-${randomUUID()}`,
                createdAt: latestAt, causeSourceTurnId: `other-${current.turnId}`, state: "running" },
            { ...recurringRun, id: `a-${randomUUID()}`, occurrenceKey: `tie-${randomUUID()}`,
                createdAt: latestAt, state: "succeeded" },
            { ...recurringRun, id: parkedId, occurrenceKey: `parked-${randomUUID()}`,
                createdAt: latestAt, state: "waiting_for_review" },
        ] });
        const automations = await Promise.all([exact.automationId, recurring.automationId, noRun.automationId].map(async automationId => {
            const automation = await getAutomation({ accountId: current.accountId, automationId });
            if (!automation) throw new Error("Expected lifecycle Automation fixture");
            return automation;
        }));
        let returnedRunRows = 0;
        let runReads = 0;
        const read = async () => {
            returnedRunRows = 0;
            runReads = 0;
            const stop = observeSqliteRequests({ after(request, rows) {
                if (request.model === "AutomationRun" && request.action === "findMany"
                    || request.model === undefined && request.action === "queryRaw") {
                    runReads += 1;
                    if (Array.isArray(rows)) returnedRunRows += rows.length;
                }
            } });
            try {
                return await loadAutomationSessionLifecycleStatusProjections({ automations });
            } finally { stop(); }
        };
        const statuses = await read();
        expect(statuses.get(exact.automationId)?.get(exact.id)).toEqual({ state: "finished", runId: exactRun.id });
        expect(statuses.get(recurring.automationId)?.get(recurring.id)).toEqual({ state: "running", runId: parkedId });
        expect(statuses.get(noRun.automationId)?.get(noRun.id)).toEqual({ state: "finished", runId: null });
        expect({ runReads, returnedRunRows }).toEqual({ runReads: 1, returnedRunRows: 2 });

        const newestId = randomUUID();
        await db.automationRun.create({ data: { ...recurringRun, id: newestId,
            occurrenceKey: `newest-${randomUUID()}`, createdAt: new Date(latestAt.getTime() + 1), state: "queued" } });
        expect((await read()).get(recurring.automationId)?.get(recurring.id))
            .toEqual({ state: "triggered", runId: newestId });
        expect({ runReads, returnedRunRows }).toEqual({ runReads: 1, returnedRunRows: 2 });
    });

    it.each([false, true, "deleteRun"] as const)("suppresses an ancestor trigger's own needs-you event before consuming its budget, while unrelated and later user events still fire (clear history: %s)", async (clearHistory) => {
        const current = await source();
        const origin = await trigger({ ...current, events: ["userActionRequired"], policy: { kind: "firstMatch" } });
        const unrelated = await trigger({ ...current, events: ["userActionRequired"], policy: { kind: "everyMatch" } });
        // The accepted Run predates the trigger's edit to firstMatch; identity, not revision, prevents the loop.
        await db.automationTrigger.update({ where: { id: origin.id }, data: { revision: 2 } });
        const parent = await db.automationRun.create({ data: {
            accountId: current.accountId, automationId: origin.automationId,
            scheduledAt: new Date(), dueAt: new Date(), state: "running",
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: "sessionLifecycle", triggerId: origin.id, triggerRevision: 1,
                occurrenceKey: deriveAutomationManualOccurrenceKeyV1({ automationId: origin.automationId, idempotencyKey: `origin-${current.suffix}` }), occurredAt: Date.now(), evidence: {
                    event: "userActionRequired", sourceSessionId: current.sessionId, sourceTurnId: current.turnId,
                    requestId: "initial-request", requestKind: "permission", policy: { kind: "everyMatch" },
                },
            })),
        } });
        const bridge = await db.automationTrigger.create({ data: {
            automationId: origin.automationId, kind: "runLifecycle", sourceRunId: parent.id,
            remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify({ kind: "runLifecycle",
                source: { kind: "workflow_run", runId: parent.id }, condition: "terminal" }),
        } });
        const descendant = await db.automationRun.create({ data: {
            accountId: current.accountId, automationId: origin.automationId,
            scheduledAt: new Date(), dueAt: new Date(), state: "running",
            workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}",
            ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: "runLifecycle", triggerId: bridge.id, triggerRevision: 1,
                occurrenceKey: deriveAutomationManualOccurrenceKeyV1({ automationId: origin.automationId, idempotencyKey: `descendant-${current.suffix}` }), occurredAt: Date.now(),
                evidence: { source: { kind: "workflow_run", runId: parent.id }, condition: "terminal", sourceRevision: 0 },
            })),
        } });
        await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, action: "complete",
            mutationId: `complete-${current.suffix}`, observedAt: Date.now(),
        } });
        const workflowTurnId = `workflow-${current.suffix}`;
        await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: workflowTurnId, action: "begin",
            mutationId: `begin-workflow-${current.suffix}`, observedAt: Date.now(), initiator: "workflow", workDepth: 2,
            workflowInvocation: { runId: descendant.id, invocationRecordId: "step" },
        } });
        if (clearHistory) {
            await db.automationRun.update({ where: { id: parent.id },
                data: { state: "succeeded", workflowCustodyState: "settled" } });
            if (clearHistory === "deleteRun") {
                // The explicit Run delete owner must preserve the same live ancestry as history clear.
                await expect(deleteWorkflowRun({ accountId: current.accountId, runId: parent.id, expectedRevision: 0 }))
                    .rejects.toMatchObject({ code: "custody_pending" });
                expect(await db.automationRun.findUnique({ where: { id: parent.id } })).not.toBeNull();
            } else {
                await expect(clearAutomationRunHistory({ accountId: current.accountId, automationId: origin.automationId }))
                    .resolves.toMatchObject({ status: "cleared" });
            }
        }
        const fire = (requestId: string, turnId: string) => inTx(tx => admitSessionLifecycleAutomationRunsTx({ tx, accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId], sourceLatestTurnId: turnId,
            occurrence: { v: 1, kind: "sessionLifecycle", event: "userActionRequired", sourceSessionId: current.sessionId,
                sourceTurnId: turnId, requestId, requestKind: "permission", occurredAt: Date.now() } }));
        await fire("workflow-request", workflowTurnId);
        expect(await db.automationRun.count({ where: { triggerId: origin.id } })).toBe(1);
        expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: origin.id } })).remainingOccurrences).toBe(1);
        // Under OD-D3-1, all userActionRequired -> userActionRequired cascades across different triggers are suppressed.
        expect(await db.automationRun.count({ where: { triggerId: unrelated.id } })).toBe(0);
        await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: workflowTurnId, action: "complete",
            mutationId: `complete-workflow-${current.suffix}`, observedAt: Date.now(),
        } });
        const userTurnId = `user-${current.suffix}`;
        await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: userTurnId, action: "begin",
            mutationId: `begin-user-${current.suffix}`, observedAt: Date.now(), initiator: "user", workDepth: 0,
        } });
        await fire("user-request", userTurnId);
        expect(await db.automationRun.count({ where: { triggerId: origin.id } })).toBe(2);
        expect(await db.automationRun.count({ where: { triggerId: unrelated.id } })).toBe(1);
        if (clearHistory === true) {
            await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
                v: 1, sessionId: current.sessionId, turnId: userTurnId, action: "complete",
                mutationId: `settle-user-${current.suffix}`, observedAt: Date.now(),
            } });
            // The external execution boundary has settled every actual descendant;
            // retained ancestry is no longer live and must not become permanent history.
            await db.automationRun.updateMany({ where: { accountId: current.accountId },
                data: { state: "succeeded", workflowCustodyState: "settled" } });
            await expect(clearAutomationRunHistory({ accountId: current.accountId, automationId: origin.automationId }))
                .resolves.toMatchObject({ status: "cleared" });
            expect(await db.automationRun.findUnique({ where: { id: parent.id } })).toBeNull();
        }
    });

    it.each([1, 2])("preserves or replaces scoped queued work under a concurrent Run allowance of %i", async allowance => {
        vi.stubEnv("HAPPIER_AUTOMATIONS__CONCURRENT_RUNS_MAX", "2");
        vi.stubEnv("HAPPIER_PLANS__AUTOMATION_RUNS_ROLLOUT_MODE", "enforce");
        const current = await source();
        const attached = await trigger({ ...current, scoped: true, policy: { kind: "nextMatches", count: 2 } });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: attached.automationId } });
        const complete = async (turnId: string, observedAt: number) => {
            await expect(applySessionTurnMutation({ actorUserId: current.accountId,
                mutation: { v: 1, sessionId: current.sessionId, turnId, action: "complete",
                    mutationId: `complete-${turnId}`, observedAt },
            })).resolves.toMatchObject({ ok: true, didApply: true });
        };
        const at = Date.now();
        await complete(current.turnId, at);
        const active = await claimAutomationRun({ accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000 });
        expect(active.run?.triggerId).toBe(attached.id);
        for (const [index, name] of ["B", "C"].entries()) {
            if (name === "C") vi.stubEnv("HAPPIER_AUTOMATIONS__CONCURRENT_RUNS_MAX", String(allowance));
            const turnId = `${name}-${current.suffix}`;
            await expect(applySessionTurnMutation({ actorUserId: current.accountId,
                mutation: { v: 1, sessionId: current.sessionId, turnId, action: "begin", initiator: "user", workDepth: 0,
                    mutationId: `begin-${turnId}`, observedAt: at + index * 2 + 1 },
            })).resolves.toMatchObject({ ok: true, didApply: true });
            await complete(turnId, at + index * 2 + 2);
        }
        const rows = await db.automationRun.findMany({ where: { triggerId: attached.id } });
        if (allowance === 1) {
            expect(rows).toHaveLength(2);
            expect(rows.find(row => row.causeSourceTurnId === `B-${current.suffix}`))
                .toMatchObject({ state: "queued", errorCode: null });
            expect(rows.find(row => row.id === active.run?.id)?.state).toBe("claimed");
            return;
        }
        expect(rows).toHaveLength(3);
        expect(rows.find((row) => row.causeSourceTurnId === `B-${current.suffix}`))
            .toMatchObject({ state: "skipped", errorCode: "superseded_by_newer_occurrence" });
        const newest = rows.find((row) => row.causeSourceTurnId === `C-${current.suffix}`)!;
        expect(newest.state).toBe("queued");
        expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: attached.id } })).remainingOccurrences).toBe(0);
        // Make queued work due; occurrence timestamps above are deliberately monotonic test data.
        await db.automationRun.update({ where: { id: newest.id }, data: { dueAt: new Date(0) } });
        expect((await claimAutomationRun({ accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000 })).run).toBeNull();
        // The external execution boundary settles the incumbent; no later turn is needed to release C.
        const checkpointEnvelope = JSON.stringify(sealWorkflowCheckpointStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId: current.accountId, runId: active.run!.id },
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'review-root', nextSequence: '1',
                frontier: { nextBlockOrdinal: 0, paused: false } },
        }));
        await db.automationRun.update({ where: { id: active.run!.id }, data: {
            state: "succeeded", finishedAt: new Date(), workflowCheckpointEnvelope: checkpointEnvelope,
        } });
        const machineInstallationId = randomUUID();
        await db.machine.update({ where: { id: assignment.machineId }, data: { installationId: machineInstallationId } });
        const claimParams = { accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000,
            claimRequest: { machineInstallationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } };
        const next = await claimAutomationRun(claimParams);
        expect(next.run?.id).toBe(newest.id);
        expect(next.run).toMatchObject({ lastSucceededRun: { runId: active.run!.id, checkpointEnvelope } });
        const receipt = await db.automationWorkerClaimReceipt.findFirstOrThrow({ where: { accountId: current.accountId } });
        expect(JSON.parse(receipt.claimResultJson).run.lastSucceededRun)
            .toEqual({ runId: active.run!.id, checkpointEnvelope: null });
        expect((await claimAutomationRun(claimParams)).receiptReplay?.run)
            .toMatchObject({ id: newest.id, lastSucceededRun: { runId: active.run!.id, checkpointEnvelope } });
    });

    it("suppresses signed host archive origin, retains ancestry, and refuses unverified origins", async () => {
        const current = await source();
        const own = await trigger({ ...current, workflow: true, policy: { kind: "firstMatch" } });
        const unrelated = await trigger({ ...current, workflow: true, policy: { kind: "firstMatch" } });
        await db.automationTrigger.updateMany({ where: { id: { in: [own.id, unrelated.id] } },
            data: { sessionLifecycleEventsJson: '["sessionArchived"]' } });
        const root = await db.automationRun.create({ data: { accountId: current.accountId, automationId: own.automationId,
            state: "running", scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
            workflowAcceptedSnapshotEnvelope: "{}", ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                kind: "trigger", triggerKind: "schedule", triggerId: own.id, triggerRevision: 1, occurredAt: 100,
                evidence: { scheduledFor: 100 }, occurrenceKey: deriveAutomationManualOccurrenceKeyV1({
                    automationId: own.automationId, idempotencyKey: randomUUID(),
                }),
            })) } });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: own.automationId } });
        const keyPair = installationKeyPairFixture();
        const installationId = randomUUID();
        await db.machine.update({ where: { id: assignment.machineId },
            data: { installationId, installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        await db.automationRunAssignment.create({ data: { runId: root.id, machineId: assignment.machineId } });
        await withAuthenticatedTestApp(registerSessionArchiveRoutes, async (app) => {
            const url = `/v2/sessions/${current.sessionId}/archive`;
            const body = { originRunId: root.id };
            const headers = { "x-test-user-id": current.accountId };
            expect((await app.inject({ method: "POST", url, payload: body, headers })).statusCode).toBe(403);
            const misbound = createSignedPluginInstallationPublisherHeader({ keyPair, machineId: assignment.machineId,
                installationId, path: url, body: { originRunId: "another-run" } });
            expect((await app.inject({ method: "POST", url, payload: body,
                headers: { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: misbound } })).statusCode).toBe(403);
            const foreign = await source();
            const foreignTrigger = await trigger({ ...foreign, workflow: true });
            const foreignRun = await db.automationRun.create({ data: { accountId: foreign.accountId,
                automationId: foreignTrigger.automationId, state: "running", scheduledAt: new Date(), dueAt: new Date(),
                workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}", ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
                    kind: "trigger", triggerKind: "schedule", triggerId: foreignTrigger.id, triggerRevision: 1,
                    occurredAt: 100, evidence: { scheduledFor: 100 }, occurrenceKey: deriveAutomationManualOccurrenceKeyV1({
                        automationId: foreignTrigger.automationId, idempotencyKey: randomUUID(),
                    }),
                })) } });
            await db.automationRunAssignment.create({ data: { runId: foreignRun.id, machineId: assignment.machineId } });
            for (const originRunId of [foreignRun.id, randomUUID()]) {
                const payload = { originRunId };
                const signed = createSignedPluginInstallationPublisherHeader({ keyPair, machineId: assignment.machineId,
                    installationId, path: url, body: payload });
                expect((await app.inject({ method: "POST", url, payload,
                    headers: { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signed } })).statusCode).toBe(403);
            }
            await db.automationRunAssignment.deleteMany({ where: { runId: root.id } });
            const unassigned = createSignedPluginInstallationPublisherHeader({ keyPair, machineId: assignment.machineId,
                installationId, path: url, body });
            expect((await app.inject({ method: "POST", url, payload: body,
                headers: { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: unassigned } })).statusCode).toBe(403);
            await db.automationRunAssignment.create({ data: { runId: root.id, machineId: assignment.machineId } });
            expect((await db.session.findUniqueOrThrow({ where: { id: current.sessionId } })).archivedAt).toBeNull();
            const signed = createSignedPluginInstallationPublisherHeader({ keyPair, machineId: assignment.machineId,
                installationId, path: url, body });
            expect((await app.inject({ method: "POST", url, payload: body,
                headers: { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signed } })).statusCode).toBe(200);
            expect(await db.automationRun.count({ where: { triggerId: own.id } })).toBe(1);
            expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: own.id } })).remainingOccurrences).toBe(1);
            const descendant = await db.automationRun.findFirstOrThrow({ where: { triggerId: unrelated.id } });
            expect(decodeAutomationRunCause(descendant)).toMatchObject({
                kind: "trigger", triggerKind: "sessionLifecycle",
                evidence: { event: "sessionArchived", originRunId: root.id },
            });
            expect(descendant.triggerEvidenceEnvelope).toBeNull();
            expect(await inTx((tx) => readAutomationOriginTriggerIdsTx(tx, {
                v: 1, kind: "sessionLifecycle", event: "sessionArchived", sourceSessionId: current.sessionId,
                occurredAt: Date.now(), originRunId: descendant.id,
            }))).toEqual(new Set([unrelated.id, own.id]));
            const repeatSigned = createSignedPluginInstallationPublisherHeader({ keyPair, machineId: assignment.machineId,
                installationId, path: url, body });
            expect((await app.inject({ method: "POST", url, payload: body,
                headers: { ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: repeatSigned } })).statusCode).toBe(200);
            expect(await db.automationRun.count({ where: { triggerId: { in: [own.id, unrelated.id] } } })).toBe(2);
        });
    });

    it("admits archive triggers only on archive transitions through the HTTP owner and rolls back archive when admission fails", async () => {
        const current = await source();
        const attached = await trigger({ ...current, scoped: true, policy: { kind: "everyMatch" } });
        await db.automationTrigger.update({ where: { id: attached.id }, data: { sessionLifecycleEventsJson: '["sessionArchived"]' } });
        await withAuthenticatedTestApp(registerSessionArchiveRoutes, async (app) => {
            const post = (action: string) => app.inject({ method: "POST", url: `/v2/sessions/${current.sessionId}/${action}`,
                ...(action === "archive" ? { payload: {} } : {}),
                headers: { "x-test-user-id": current.accountId } });
            const restore = failRunCreate(attached.automationId);
            try {
                expect((await post("archive")).statusCode).toBe(500);
                expect((await db.session.findUniqueOrThrow({ where: { id: current.sessionId } })).archivedAt).toBeNull();
            } finally { restore(); }
            expect((await post("archive")).statusCode).toBe(200);
            const admitted = await db.automationRun.findMany({ where: { triggerId: attached.id } });
            expect(admitted).toHaveLength(1);
            expect(admitted[0]).toMatchObject({ causeSessionLifecycleEvent: "sessionArchived", causeSourceTurnId: null });
            expect((await post("archive")).statusCode).toBe(200);
            expect((await post("unarchive")).statusCode).toBe(200);
            expect(await db.automationRun.count({ where: { triggerId: attached.id } })).toBe(1);
        });
    });

    it("retires an accepted managed scope effect on unarchive, trigger clear or revision change through FIN source currentness", async () => {
        const current = await source();
        const attached = await trigger({ ...current, workflow: true, scoped: true, policy: { kind: "everyMatch" } });
        await db.automationTrigger.update({ where: { id: attached.id }, data: { sessionLifecycleEventsJson: '["sessionArchived"]' } });
        await withAuthenticatedTestApp(registerSessionArchiveRoutes, async app => {
            const post = (action: string) => app.inject({ method: "POST", url: `/v2/sessions/${current.sessionId}/${action}`,
                headers: { "x-test-user-id": current.accountId } });
            expect((await post("archive")).statusCode).toBe(200);
            const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
            const assignment = await db.automationRunAssignment.findFirstOrThrow({ where: { runId: run.id } });
            // The FIN Action leaf has settled its accepted intent, while the
            // same controller operation is still waiting for guest idle.
            await db.automationRun.update({ where: { id: run.id }, data: {
                state: "succeeded", workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            } });
            const isCurrent = () => inTx(tx => isAutomationOriginRunPublisherTx(tx, {
                accountId: current.accountId, machineId: assignment.machineId, runId: run.id,
                requireCurrentScopeEnd: true,
            }));
            expect(await isCurrent()).toBe(true);
            expect((await post("unarchive")).statusCode).toBe(200);
            expect(await isCurrent()).toBe(false);
            // Re-archiving is a new occurrence; it cannot revive the old effect.
            await db.session.update({ where: { id: current.sessionId }, data: { archivedAt: new Date(run.causeOccurredAt!.getTime() + 1) } });
            expect(await isCurrent()).toBe(false);
            await db.session.update({ where: { id: current.sessionId }, data: { archivedAt: run.causeOccurredAt } });
            await db.automationTrigger.update({ where: { id: attached.id }, data: { revision: { increment: 1 } } });
            expect(await isCurrent()).toBe(false);
            await db.automationTrigger.update({ where: { id: attached.id }, data: { revision: run.causeTriggerRevision! } });
            expect(await deleteAutomationTrigger({ accountId: current.accountId, automationId: attached.automationId,
                triggerId: attached.id, expectedRevision: run.causeTriggerRevision! })).not.toBeNull();
            expect(await isCurrent()).toBe(false);
        });
    });

    it.each(['plain', 'e2ee'] as const)("retires an accepted managed scope effect when its exact %s recipe envelope is replaced without changing the trigger revision", async mode => {
        const current = await source();
        if (mode === 'e2ee') await db.account.update({ where: { id: current.accountId },
            data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const attached = await trigger({ ...current, workflow: true, scoped: true, policy: { kind: 'everyMatch' } });
        await db.automationTrigger.update({ where: { id: attached.id }, data: { sessionLifecycleEventsJson: '["sessionArchived"]' } });
        const recipe = (templateVersion: number, afterMs: number) => {
            const payload = { workspace: { directory: '~' }, executionTarget: { kind: 'detached_run' }, inputs: {},
                inlineDefinition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'managed-scope-end',
                    actionId: 'machines.managed.power.set', input: { homeId: { kind: 'literal', value: 'home' },
                        managedId: { kind: 'literal', value: 'managed' }, intent: { kind: 'literal', value: 'stop' },
                        when: { kind: 'literal', value: 'after-idle' }, afterMs: { kind: 'literal', value: afterMs } } }] } };
            const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion, triggerEvidence: null,
                workflow: mode === 'plain' ? { t: 'plain', v: payload } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    kind: 'automation_template_payload', material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(9) },
                    payload, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
                }) } });
            if (serialized.kind !== 'available') throw new Error('Scope recipe unavailable');
            return serialized;
        };
        const original = recipe(1, 10);
        await db.automation.update({ where: { id: attached.automationId }, data: { templateCiphertext: original.serialized } });
        await withAuthenticatedTestApp(registerSessionArchiveRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: `/v2/sessions/${current.sessionId}/archive`,
                headers: { 'x-test-user-id': current.accountId } })).statusCode).toBe(200);
            const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
            const assignment = await db.automationRunAssignment.findFirstOrThrow({ where: { runId: run.id } });
            // Admission copies this exact stored envelope; Home neither opens it
            // nor claims that independently resealed ciphertext is equivalent.
            expect(run.executionInputEnvelope).toBe(createCanonicalJsonSigningInput(original.recipe.workflow));
            await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded', workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}' } });
            const isCurrent = () => inTx(tx => isAutomationOriginRunPublisherTx(tx, { accountId: current.accountId,
                machineId: assignment.machineId, runId: run.id, requireCurrentScopeEnd: true }));
            expect(await isCurrent()).toBe(true);
            const revised = recipe(2, 20);
            await db.automation.update({ where: { id: attached.automationId }, data: { templateVersion: 2, templateCiphertext: revised.serialized } });
            expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: attached.id } })).revision).toBe(run.causeTriggerRevision);
            expect(await isCurrent()).toBe(false);
            expect(await inTx(tx => isAutomationOriginRunPublisherTx(tx, { accountId: current.accountId,
                machineId: assignment.machineId, runId: run.id }))).toBe(true);
        });
    });

    it.each(["e2ee", "plain"] as const)("carries the admitted lifecycle trigger definition on the %s claim and its receipt replay", async mode => {
        const current = await source();
        if (mode === "e2ee") {
            await db.account.update({ where: { id: current.accountId },
                data: { encryptionMode: mode, ...createSignedAccountContentBinding() } });
        }
        const attached = await trigger({ ...current, workflow: true, policy: { kind: "everyMatch" } });
        const material = { type: "dataKey" as const, machineKey: new Uint8Array(32).fill(9) };
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null });
        const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
        const payload = { workspace: { directory: "/tmp/exact-turn" }, executionTarget: { kind: "session" } };
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: mode === "e2ee"
                ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                    writePolicy, kind: "automation_template_payload", material, randomBytes, payload,
                }) }
                : { t: "plain", v: payload },
        });
        if (recipe.kind !== "available") throw new Error("Workflow recipe unavailable");
        await db.automation.update({ where: { id: attached.automationId }, data: { templateCiphertext: recipe.serialized } });
        const { revision } = await db.automationTrigger.findUniqueOrThrow({ where: { id: attached.id }, select: { revision: true } });
        const binding = { v: 1, automationId: attached.automationId, triggerId: AutomationTriggerIdSchema.parse(attached.id),
            triggerRevision: revision, triggerKind: "sessionLifecycle" } as const;
        const definition = { kind: "sessionLifecycle", subject: { kind: "session", serverId, sessionId: current.sessionId },
            events: ["parentTurnCompleted"], policy: { kind: "everyMatch" } } satisfies AutomationSessionLifecycleTrigger;
        const triggerDefinitionEnvelope = JSON.stringify(mode === "e2ee"
            ? sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode, writePolicy, material, randomBytes, binding, definition })
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode, binding, definition }));
        await db.automationTrigger.update({ where: { id: attached.id }, data: { definitionEnvelope: triggerDefinitionEnvelope } });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: attached.automationId } });
        const machineInstallationId = randomUUID();
        await db.machine.update({ where: { id: assignment.machineId }, data: { installationId: machineInstallationId } });
        const result = await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, mutationId: `complete-${current.suffix}`,
            action: "complete", observedAt: Date.now(),
        } });
        expect(result).toMatchObject({ ok: true, didApply: true });
        const queued = await db.automationRun.findFirstOrThrow({ where: { automationId: attached.automationId, state: "queued" } });
        const request = { accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000,
            scope: "workflow" as const,
            claimRequest: { machineInstallationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } };
        expect.soft(toAutomationV3WorkerClaimResponse(await claimAutomationRun(request))).toMatchObject({ run: {
            id: queued.id, triggerDefinitionEnvelope,
        } });
        expect(toAutomationV3WorkerClaimResponse(await claimAutomationRun(request))).toMatchObject({ run: {
            id: queued.id, attempt: 1, triggerDefinitionEnvelope,
        } });
        const inventory = await inTx(tx => readAutomationAccountEncryptionMigrationInventoryInTx({ tx, accountId: current.accountId }));
        expect(inventory.runs.find(run => run.runId === queued.id)).toMatchObject({ triggerDefinitionEnvelope });
    });

    it("settles a claimed workflow refusal as skipped without starting custody or producing effects", async () => {
        const current = await source();
        const attached = await trigger({ ...current, scoped: true });
        await applySessionTurnMutation({ actorUserId: current.accountId, mutation: {
            v: 1, sessionId: current.sessionId, turnId: current.turnId, mutationId: `complete-${current.suffix}`,
            action: "complete", observedAt: Date.now(),
        } });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: attached.automationId } });
        const claimed = await claimAutomationRun({ accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000 });
        expect(claimed.run).not.toBeNull();
        // The database boundary supplies the workflow custody shape; the real refusal settlement remains under test.
        await db.automationRun.update({ where: { id: claimed.run!.id }, data: { workflowCustodyState: "pending" } });
        const settled = await failAutomationRun({ accountId: current.accountId, machineId: assignment.machineId,
            runId: claimed.run!.id, attempt: claimed.run!.attempt, accountCurrentness: claimed.accountCurrentness!,
            terminalState: "skipped", errorCode: "diff_unchanged",
        });
        expect(settled).toMatchObject({ state: "skipped", workflowCustodyState: "settled", startedAt: null,
            producedSessionId: null, workflowAcceptedSnapshotEnvelope: null, errorCode: "diff_unchanged" });
        expect(await db.automationRunEvent.count({ where: { runId: claimed.run!.id, type: "run_skipped" } })).toBe(1);
    });

    it("refuses late sessionStarted registration at the canonical server owner", async () => {
        const current = await source();
        await expect(inTx((tx) => validateSessionLifecycleTriggerRegistrationTx({
            tx, accountId: current.accountId, automationTargetType: "new_session", serverIdentityId: serverId,
            input: { ...projectAutomationSessionLifecycleStructuralTrigger({ kind: "sessionLifecycle",
                subject: { kind: "session", serverId, sessionId: current.sessionId },
                events: ["sessionStarted"], policy: { kind: "firstMatch" } }), enabled: true },
        }))).rejects.toMatchObject({ code: "session_already_started" });
    });

    it.each([
        { scoped: true, workflow: false, noTurn: false },
        { scoped: true, workflow: true, noTurn: true },
        { scoped: false, workflow: false, noTurn: true },
        { scoped: false, workflow: true, noTurn: false },
    ])("settles deleted-source queued work at claim without effects (scoped=$scoped, workflow=$workflow, noTurn=$noTurn)", async ({ scoped, workflow, noTurn }) => {
        const current = await source();
        const attached = await trigger({ ...current, scoped, workflow, policy: { kind: "everyMatch" } });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: attached.automationId } });
        if (noTurn) {
            await db.automationTrigger.update({ where: { id: attached.id }, data: { sessionLifecycleEventsJson: '["sessionArchived"]' } });
            await inTx((tx) => admitSessionLifecycleAutomationRunsTx({ tx, accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
                occurrence: { v: 1, kind: "sessionLifecycle", event: "sessionArchived",
                    sourceSessionId: current.sessionId, occurredAt: Date.now() },
            }));
        } else await applySessionTurnMutation({ actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, turnId: current.turnId, action: "complete",
                mutationId: `complete-delete-${current.suffix}`, observedAt: Date.now() } });
        const admitted = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
        await expect(deleteOwnedSession({ sessionId: current.sessionId, ownerAccountId: current.accountId, reason: "user_request" }))
            .resolves.toEqual({ ok: true });
        const retired = await db.automation.findUniqueOrThrow({ where: { id: attached.automationId } });
        expect(retired.deletedAt !== null).toBe(scoped);
        expect(retired.enabled).toBe(!scoped);
        expect(await db.automationRun.count({ where: { triggerId: attached.id } })).toBe(1);
        // Deletion retires the definition, but queued history is disposed only at claim.
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id } }))
            .toMatchObject({ state: "queued", errorCode: null, attempt: 0,
                workflowCustodyState: workflow ? "pending" : null });
        const machineInstallationId = randomUUID();
        await db.machine.update({ where: { id: assignment.machineId }, data: { installationId: machineInstallationId } });
        const claimParams = { accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000,
            claimRequest: { machineInstallationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) } };
        await expect(claimAutomationRun(claimParams)).resolves.toMatchObject({ run: null });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.id } }))
            .toMatchObject({ state: "failed", errorCode: "source_unavailable", attempt: 0,
                workflowCustodyState: workflow ? "settled" : null, startedAt: null, claimedAt: null,
                producedSessionId: null, workflowAcceptedSnapshotEnvelope: null });
        expect(await db.automationRunEvent.findMany({ where: { runId: admitted.id, type: "run_failed" } }))
            .toMatchObject([{ payload: { errorCode: "source_unavailable" } }]);
        // The signed no-work result and terminal event remain exact on retry.
        await expect(claimAutomationRun(claimParams)).resolves.toMatchObject({ run: null });
        expect(await db.automationRunEvent.count({ where: { runId: admitted.id, type: "run_failed" } })).toBe(1);
    });

    it("settles queued scoped schedule work when its session disappears, without guessing a lifecycle depth", async () => {
        const current = await source();
        const attached = await trigger({ ...current, scoped: true, workflow: true });
        const assignment = await db.automationAssignment.findFirstOrThrow({ where: { automationId: attached.automationId } });
        const now = new Date();
        const schedule = await db.automationTrigger.create({ data: { automationId: attached.automationId,
            kind: "schedule", enabled: true, revision: 1, scheduleKind: "interval", everyMs: 60_000, nextRunAt: now } });
        const admitted = await inTx((tx) => admitDueAutomationScheduleTriggerTx({ tx, triggerId: schedule.id,
            expectedRevision: schedule.revision, expectedNextRunAt: now, now }));
        if (admitted?.kind !== "admitted") throw new Error("Expected the due schedule to admit");
        await expect(deleteOwnedSession({ sessionId: current.sessionId, ownerAccountId: current.accountId, reason: "user_request" }))
            .resolves.toEqual({ ok: true });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id } })).toMatchObject({ state: "queued" });
        await expect(claimAutomationRun({ accountId: current.accountId, machineId: assignment.machineId, leaseDurationMs: 60_000 }))
            .resolves.toMatchObject({ run: null });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted!.run.id } }))
            .toMatchObject({ state: "failed", errorCode: "source_unavailable", workflowCustodyState: "settled",
                attempt: 0, startedAt: null, producedSessionId: null, workflowAcceptedSnapshotEnvelope: null });
    });

    it("selects exact-turn candidates from the settled Session Account only", async () => {
        const current = await source();
        const foreign = await source();
        await trigger({
            ...foreign,
            sessionId: current.sessionId,
            turnId: current.turnId,
        });

        await expect(inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "parentTurnCompleted",
                sourceSessionId: current.sessionId,
                sourceTurnId: current.turnId,
                occurredAt: Date.now(),
            },
        }))).resolves.toEqual([]);
    });

    it("fans out more than the portable SQL bind ceiling of exact-turn matches in the settlement transaction", async () => {
        const current = await source();
        const matchCount = 520;
        const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "Exact turn fan-out" } },
            triggerEvidence: null,
            target: {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: `server-${current.suffix}`, machineId: `machine-${current.suffix}` },
                    directory: { kind: "path", path: "/tmp/exact-turn" },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
            },
        });
        if (recipe.kind !== "available") throw new Error("Recipe unavailable");
        const now = new Date();
        const automationRows = Array.from({ length: matchCount }, (_, index) => ({
            id: `fan-out-automation-${index}-${current.suffix}`,
            accountId: current.accountId,
            name: `Exact turn fan-out ${index}`,
            enabled: true,
            targetType: "new_session" as const,
            templateCiphertext: recipe.serialized,
            templateVersion: 1,
            updatedAt: now,
        }));
        for (const chunk of automationPortableQueryChunks({ values: automationRows, bindingsPerValue: 9 })) {
            await db.automation.createMany({ data: [...chunk] });
        }
        const definition: AutomationSessionLifecycleTrigger = {
            kind: "sessionLifecycle", subject: { kind: "session", serverId, sessionId: current.sessionId },
            events: ["parentTurnCompleted"], policy: { kind: "currentTurn", sourceTurnId: current.turnId },
        };
        const lifecycle = encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(definition));
        const triggerRows = automationRows.map((automation) => ({
            id: `fan-out-trigger-${automation.id}`,
            automationId: automation.id,
            kind: "sessionLifecycle" as const,
            enabled: true,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, automationId: automation.id, triggerId: AutomationTriggerIdSchema.parse(`fan-out-trigger-${automation.id}`), triggerRevision: 1, triggerKind: "sessionLifecycle" },
                definition,
            })),
            ...lifecycle,
            updatedAt: now,
        }));
        for (const chunk of automationPortableQueryChunks({ values: triggerRows, bindingsPerValue: 9 })) {
            await db.automationTrigger.createMany({ data: [...chunk] });
        }
        // Assignments reference real Account machines. The production schema
        // enforces this FK, so seed the fan-out machines before inserting the
        // assignment rows used by this bind-ceiling regression.
        const fanOutMachines = automationRows.map((automation) => ({
            id: `fan-out-execution-${automation.id}`,
            accountId: current.accountId,
            metadata: "{}",
        }));
        for (const chunk of automationPortableQueryChunks({ values: fanOutMachines, bindingsPerValue: 9 })) {
            await db.machine.createMany({ data: [...chunk] });
        }
        const fanOutAssignmentRows = automationRows.map((automation) => ({
            automationId: automation.id,
            machineId: `fan-out-execution-${automation.id}`,
            enabled: true,
        }));
        for (const chunk of automationPortableQueryChunks({ values: fanOutAssignmentRows, bindingsPerValue: 9 })) {
            await db.automationAssignment.createMany({ data: [...chunk] });
        }

        // Observe the genuine DB boundary so a sanitized HTTP-owner failure retains its deciding diagnostic.
        const transactionBoundary = db as unknown as { $transaction: (...args: unknown[]) => Promise<unknown> };
        const originalTransaction = transactionBoundary.$transaction;
        let transactionFailure: unknown;
        transactionBoundary.$transaction = async (...args) => {
            try { return await Reflect.apply(originalTransaction, db, args); }
            catch (error) { transactionFailure = error; throw error; }
        };
        let fanOutResult;
        try { fanOutResult = await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `complete-fan-out-${current.suffix}`,
                action: "complete",
                turnId: current.turnId,
                observedAt: now.getTime(),
            },
        }); } finally { transactionBoundary.$transaction = originalTransaction; }
        expect(fanOutResult, transactionFailure instanceof Error
            ? `${transactionFailure.stack}\n${JSON.stringify(transactionFailure)}`
            : String(transactionFailure))
            .toMatchObject({ ok: true, didApply: true });

        await expect(db.automationRun.count({
            where: { triggerId: { in: triggerRows.map((trigger) => trigger.id) } },
        })).resolves.toBe(matchCount);
    });

    it("admits every eligible exact-turn sibling alongside unrelated Conversation work", async () => {
        const current = await source();
        const triggers = [
            await trigger(current),
            await trigger({ ...current, suffix: `${current.suffix}-2` }),
        ].sort((left, right) => left.id.localeCompare(right.id));
        const now = new Date();
        const occupiedRuns = Array.from(
            { length: 1 },
            (_, index) => ({
                id: `exact-turn-capacity-${index}`,
                automationId: triggers[0]!.automationId,
                accountId: current.accountId,
                state: "queued" as const,
                causeKind: "conversation" as const,
                causeOccurredAt: now,
                occurrenceKey: `exact-turn-capacity-occurrence-${index}`,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                executionInputEnvelope: "{}",
                replyContextEnvelope: "{}",
                replyHandoffActionPluginId: "happier.channels",
                replyHandoffActionLocalId: "automation-result-deliver-v1",
                replyHandoffTargetMachineId: "capacity-machine",
                replyHandoffTargetMachineInstallationId: "capacity-installation",
                replyHandoffTargetMaterializationId: "capacity-materialization",
                replyHandoffId: `exact-turn-capacity-handoff-${index}`,
                replyHandoffState: "awaitingResult" as const,
                scheduledAt: now,
                dueAt: now,
            }),
        );
        for (const chunk of automationPortableQueryChunks({
            values: occupiedRuns,
            bindingsPerValue: 20,
        })) {
            await db.automationRun.createMany({ data: [...chunk] });
        }

        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `complete-capacity-${current.suffix}`,
                action: "complete",
                turnId: current.turnId,
                observedAt: now.getTime(),
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });

        await expect(db.automationRun.findMany({
            where: { triggerId: { in: triggers.map((item) => item.id) } },
            orderBy: { triggerId: "asc" },
            select: { triggerId: true, state: true, errorCode: true, executionDispatchState: true },
        })).resolves.toEqual([
            {
                triggerId: triggers[0]!.id,
                state: "queued",
                errorCode: null,
                executionDispatchState: null,
            },
            {
                triggerId: triggers[1]!.id,
                state: "queued",
                errorCode: null,
                executionDispatchState: null,
            },
        ]);
    });

    it("rolls back settlement on Run persistence crash and admits once on retry", async () => {
        const current = await source();
        const created = await trigger(current);
        const mutation = { v: 1 as const, sessionId: current.sessionId, mutationId: `complete-${current.suffix}`, action: "complete" as const, turnId: current.turnId, observedAt: Date.now() };
        const restore = failRunCreate(created.automationId);
        try {
            await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation })).resolves.toEqual({ ok: false, error: "internal" });
        } finally { restore(); }
        await expect(db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: current.sessionId, turnId: current.turnId } },
            select: { status: true },
        })).resolves.toEqual({ status: "in_progress" });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
        await expect(applySessionTurnMutation({ actorUserId: current.accountId, mutation })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);
    });

    it.each(["fail", "cancel", "end_session"] as const)("%s creates no Run", async (action) => {
        const current = await source();
        const created = await trigger(current);
        const observedAt = Date.now();
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `${action}-${current.suffix}`,
                action,
                turnId: current.turnId,
                observedAt,
                ...(action === "fail" ? { issue: {
                    v: 1 as const,
                    scope: "primary_session" as const,
                    status: "failed" as const,
                    code: "opencode_prompt_submission_failed" as const,
                    source: "agent_session_error" as const,
                    occurredAt: observedAt,
                    provider: "opencode",
                    sanitizedPreview: "test",
                } } : {}),
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: created.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 0 });
    });

    it.each([
        { action: "fail" as const, event: "parentTurnFailed" as const },
        { action: "cancel" as const, event: "parentTurnCancelled" as const },
        { action: "end_session" as const, event: "parentTurnCancelled" as const },
        { action: "complete" as const, event: "parentTurnCompleted" as const },
    ])("rejoins a concurrent occurrence winner instead of failing $action settlement", async ({ action, event }) => {
        const current = await source();
        const created = await trigger({ ...current, events: [event] });
        const observedAt = Date.now();
        const injection = failFirstRunCreateWithOccurrenceConflict(created.automationId);
        try {
            await expect(applySessionTurnMutation({
                actorUserId: current.accountId,
                mutation: {
                    v: 1,
                    sessionId: current.sessionId,
                    mutationId: `${action}-occurrence-race-${current.suffix}`,
                    action,
                    turnId: current.turnId,
                    observedAt,
                    ...(action === "fail" ? { issue: {
                        v: 1 as const,
                        scope: "primary_session" as const,
                        status: "failed" as const,
                        code: "opencode_prompt_submission_failed" as const,
                        source: "agent_session_error" as const,
                        occurredAt: observedAt,
                        provider: "opencode",
                        sanitizedPreview: "test",
                    } } : {}),
                },
            })).resolves.toMatchObject({ ok: true, didApply: true });
        } finally { injection.restore(); }

        expect(injection.didInject()).toBe(true);
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);
        await expect(db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: current.sessionId, turnId: current.turnId } },
            select: { status: true },
        })).resolves.toEqual({
            status: action === "complete"
                ? "completed"
                : action === "fail" ? "failed" : "cancelled",
        });
    });

    it.each(["fail", "cancel", "end_session"] as const)(
        "publishes one content-free Automation invalidation when %s consumes the budget without a Run",
        async (action) => {
            const current = await source();
            const created = await trigger(current);
            const emitUpdate = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
            const observedAt = Date.now();
            try {
                await expect(applySessionTurnMutation({
                    actorUserId: current.accountId,
                    mutation: {
                        v: 1,
                        sessionId: current.sessionId,
                        mutationId: `${action}-invalidate-${current.suffix}`,
                        action,
                        turnId: current.turnId,
                        observedAt,
                        ...(action === "fail" ? { issue: {
                            v: 1 as const,
                            scope: "primary_session" as const,
                            status: "failed" as const,
                            code: "opencode_prompt_submission_failed" as const,
                            source: "agent_session_error" as const,
                            occurredAt: observedAt,
                            provider: "opencode",
                            sanitizedPreview: "test",
                        } } : {}),
                    },
                })).resolves.toMatchObject({ ok: true, didApply: true });

                await expect(db.automationTrigger.findUniqueOrThrow({
                    where: { id: created.id },
                    select: { remainingOccurrences: true },
                })).resolves.toEqual({ remainingOccurrences: 0 });
                await expect(db.automationRun.count({
                    where: { triggerId: created.id },
                })).resolves.toBe(0);

                const invalidations = emitUpdate.mock.calls.filter(([update]) => (
                    update.payload.body.t === "automation-source-status-updated"
                ));
                expect(invalidations).toHaveLength(1);
                expect(invalidations[0]?.[0]).toEqual(expect.objectContaining({
                    userId: current.accountId,
                    payload: expect.objectContaining({
                        body: { t: "automation-source-status-updated" },
                    }),
                    recipientFilter: { type: "user-scoped-only" },
                }));
            } finally { emitUpdate.mockRestore(); }

            await expect(db.accountChange.findUnique({
                where: {
                    accountId_kind_entityId: {
                        accountId: current.accountId,
                        kind: "automation",
                        entityId: created.automationId,
                    },
                },
                select: { entityId: true },
            })).resolves.toEqual({ entityId: created.automationId });
        },
    );

    it.each([
        { action: "fail" as const, event: "parentTurnFailed" as const },
        { action: "cancel" as const, event: "parentTurnCancelled" as const },
        { action: "end_session" as const, event: "parentTurnCancelled" as const },
    ])("admits the selected $event terminal occurrence", async ({ action, event }) => {
        const current = await source();
        const created = await trigger({ ...current, events: [event] });
        const observedAt = Date.now();
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `${action}-selected-${current.suffix}`,
                action,
                turnId: current.turnId,
                observedAt,
                ...(action === "fail" ? { issue: {
                    v: 1 as const,
                    scope: "primary_session" as const,
                    status: "failed" as const,
                    code: "opencode_prompt_submission_failed" as const,
                    source: "agent_session_error" as const,
                    occurredAt: observedAt,
                    provider: "opencode",
                    sanitizedPreview: "test",
                } } : {}),
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.automationRun.findFirstOrThrow({
            where: { triggerId: created.id },
            select: { causeSessionLifecycleEvent: true },
        })).resolves.toEqual({ causeSessionLifecycleEvent: event });
    });

    it("shares one bounded budget across selected Events and never decrements a replay twice", async () => {
        const current = await source();
        const created = await trigger({
            ...current,
            events: ["parentTurnCompleted", "parentTurnFailed"],
            policy: { kind: "nextMatches", count: 2 },
        });
        const first = {
            v: 1 as const,
            kind: "sessionLifecycle" as const,
            event: "parentTurnCompleted" as const,
            sourceSessionId: current.sessionId,
            sourceTurnId: `${current.turnId}-1`,
            occurredAt: Date.now(),
        };
        // Model the committed Turns whose immutable facts the write owner supplies.
        await db.sessionTurn.createMany({ data: [1, 2, 3].map((index) => ({
            sessionId: current.sessionId, turnId: `${current.turnId}-${index}`,
            initiator: "user" as const, workDepth: 0, status: "completed" as const,
            startedAt: BigInt(first.occurredAt), updatedAt: BigInt(first.occurredAt),
        })) });
        await inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: first,
        }));
        await inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: first,
        }));
        const secondOccurrence = {
            ...first,
            event: "parentTurnFailed" as const,
            sourceTurnId: `${current.turnId}-2`,
            occurredAt: first.occurredAt + 2,
        };
        await inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: secondOccurrence,
        }));
        await expect(inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: secondOccurrence,
        }))).resolves.toMatchObject([{ triggerId: created.id, result: { kind: "rejoined" } }]);
        await inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceTurnFacts: { initiator: "user", workDepth: 0 },
            occurrence: {
                ...first,
                sourceTurnId: `${current.turnId}-3`,
                occurredAt: first.occurredAt + 3,
            },
        }));
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(2);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: created.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 0 });
    });

    it("reads attention Turn facts only after a trigger selects the committed occurrence", async () => {
        const current = await source();
        const readSourceFacts = async (version: number, requests: number) => {
            let turnReads = 0;
            let latestTurnReads = 0;
            const stop = observeSqliteRequests({ before(request) {
                if (request.action !== "findUnique") return;
                const args = request.args as { select?: Record<string, unknown> };
                if (request.model === "SessionTurn" && args.select?.workflowInvocationJson === true) turnReads += 1;
                if (request.model === "Session" && args.select?.latestTurnId === true
                    && Object.keys(args.select).length === 1) latestTurnReads += 1;
            } });
            try {
                await expect(updateSessionAgentState({ actorUserId: current.accountId,
                    sessionId: current.sessionId, expectedVersion: version, agentStateCiphertext: JSON.stringify({ version }),
                    userActionRequiredOccurrences: Array.from({ length: requests }, (_, i) => ({
                        sourceTurnId: current.turnId, requestId: `${current.suffix}-${version}-${i}`,
                        requestKind: "permission", occurredAt: Date.now(),
                    })),
                })).resolves.toMatchObject({ ok: true, version: version + 1 });
                return { turnReads, latestTurnReads };
            } finally { stop(); }
        };

        expect.soft(await readSourceFacts(0, 2)).toEqual({ turnReads: 0, latestTurnReads: 0 });
        const other = await trigger({ ...current, events: ["parentTurnStarted"], policy: { kind: "everyMatch" } });
        expect.soft(await readSourceFacts(1, 2)).toEqual({ turnReads: 0, latestTurnReads: 0 });
        const selected = await trigger({ ...current, events: ["userActionRequired"], policy: { kind: "everyMatch" } });
        expect.soft(await readSourceFacts(2, 1)).toEqual({ turnReads: 1, latestTurnReads: 0 });
        expect(await db.automationRun.count({ where: { triggerId: selected.id } })).toBe(1);
        expect(await db.automationRun.count({ where: { triggerId: other.id } })).toBe(0);
    });

    it("admits one content-free main-turn attention occurrence and rejects an unknown turn", async () => {
        const current = await source();
        const created = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "firstMatch" },
        });
        const occurredAt = Date.now();
        const admitted = await inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceLatestTurnId: current.turnId,
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "userActionRequired",
                sourceSessionId: current.sessionId,
                sourceTurnId: current.turnId,
                requestId: "request-1",
                requestKind: "user_action",
                occurredAt,
            },
        }));
        expect(admitted).toHaveLength(1);
        await expect(db.automationRun.findFirstOrThrow({
            where: { triggerId: created.id },
            select: {
                causeSessionLifecycleEvent: true,
                causeSessionLifecycleRequestId: true,
                causeSessionLifecycleRequestKind: true,
                causeOccurredAt: true,
            },
        })).resolves.toEqual({
            causeSessionLifecycleEvent: "userActionRequired",
            causeSessionLifecycleRequestId: "request-1",
            causeSessionLifecycleRequestKind: "user_action",
            causeOccurredAt: new Date(occurredAt),
        });

        await expect(inTx(async (tx) => await admitSessionLifecycleAutomationRunsTx({
            tx,
            accountId: current.accountId, sourceSession: current.sourceSession, recipientAccountIds: [current.accountId],
            sourceLatestTurnId: current.turnId,
            occurrence: {
                v: 1,
                kind: "sessionLifecycle",
                event: "userActionRequired",
                sourceSessionId: current.sessionId,
                sourceTurnId: "unknown-turn",
                requestId: "request-2",
                requestKind: "permission",
                occurredAt: occurredAt + 1,
            },
        }))).resolves.toEqual([]);
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);
    });

    it("never admits a main-turn attention occurrence for a superseded or terminalized turn", async () => {
        const current = await source();
        const created = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
        });
        const publishRequest = (expectedVersion: number, sourceTurnId: string, requestId: string, occurredAt: number) => updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion,
            agentStateCiphertext: JSON.stringify({ requestId }),
            userActionRequiredOccurrences: [{ sourceTurnId, requestId, requestKind: "permission", occurredAt }],
        });
        const occurredAt = Date.now();

        // Control: the live parent turn still admits its attention occurrence.
        await expect(publishRequest(0, current.turnId, "request-live", occurredAt))
            .resolves.toMatchObject({ ok: true, version: 1 });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);

        // Superseded: a newer parent turn is the Session's current turn, so a
        // late publisher's occurrence for the previous turn binds to nothing.
        const supersedingTurnId = `${current.turnId}-next`;
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `begin-next-${current.suffix}`,
                action: "begin",
                turnId: supersedingTurnId,
                observedAt: occurredAt + 1,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(db.sessionTurn.findFirstOrThrow({
            where: { sessionId: current.sessionId, turnId: current.turnId },
            select: { status: true },
        })).resolves.toEqual({ status: "in_progress" });
        await expect(publishRequest(1, current.turnId, "request-superseded", occurredAt + 2))
            .resolves.toMatchObject({ ok: true, version: 2 });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);

        // Terminalized: the exact turn is the Session's current turn but has
        // already settled, so its pending request cannot still be awaiting a user.
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `complete-next-${current.suffix}`,
                action: "complete",
                turnId: supersedingTurnId,
                observedAt: occurredAt + 3,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });
        await expect(publishRequest(2, supersedingTurnId, "request-terminal", occurredAt + 4))
            .resolves.toMatchObject({ ok: true, version: 3 });

        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(1);
    });

    it("keeps a failed exact turn terminal and never admits it", async () => {
        const current = await source();
        const created = await trigger(current);
        const failedAt = Date.now();
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `fail-${current.suffix}`,
                action: "fail",
                turnId: current.turnId,
                observedAt: failedAt,
                issue: {
                    v: 1,
                    scope: "primary_session",
                    status: "failed",
                    code: "opencode_prompt_submission_failed",
                    source: "agent_session_error",
                    occurredAt: failedAt,
                    provider: "opencode",
                    sanitizedPreview: "test",
                },
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });

        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `recover-begin-${current.suffix}`,
                action: "begin",
                turnId: current.turnId,
                observedAt: failedAt + 1,
            },
        })).resolves.toMatchObject({ ok: true, didApply: false });
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `recover-complete-${current.suffix}`,
                action: "complete",
                turnId: current.turnId,
                observedAt: failedAt + 2,
            },
        })).resolves.toMatchObject({ ok: true, didApply: false });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
    });

    it.each([
        { action: "fail" as const },
        { action: "cancel" as const },
        { action: "end_session" as const },
    ])("fails closed before settling a $action turn for a non-current Account", async ({ action }) => {
        const current = await source({ inconsistentE2ee: true });
        const created = await trigger({
            ...current,
            events: ["parentTurnCompleted", "parentTurnFailed", "parentTurnCancelled"],
        });
        const observedAt = Date.now();
        const base = {
            v: 1 as const,
            sessionId: current.sessionId,
            mutationId: `${action}-${current.suffix}`,
            turnId: current.turnId,
            observedAt,
        };
        await expect(applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: action === "fail"
                ? {
                    ...base,
                    action,
                    issue: {
                        v: 1,
                        scope: "primary_session",
                        status: "failed",
                        code: "opencode_prompt_submission_failed",
                        source: "agent_session_error",
                        occurredAt: observedAt,
                        provider: "opencode",
                        sanitizedPreview: "test",
                    },
                }
                : { ...base, action },
        })).resolves.toEqual({ ok: false, error: "internal" });

        // Terminal settlement is the exact-turn admission transaction, so it
        // must not commit the turn without its eligible Run.
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
        await expect(db.sessionTurn.findFirstOrThrow({
            where: { sessionId: current.sessionId, turnId: current.turnId },
            select: { status: true },
        })).resolves.toEqual({ status: "in_progress" });
    });

    it("fails closed before settling a main-turn attention occurrence for a non-current Account", async () => {
        const current = await source({ inconsistentE2ee: true });
        const created = await trigger({
            ...current,
            events: ["userActionRequired"],
        });
        const session = await db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        });

        await expect(updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: session.agentStateVersion,
            agentStateCiphertext: "{}",
            userActionRequiredOccurrences: [{
                requestId: "request-non-current-account",
                sourceTurnId: current.turnId,
                requestKind: "permission",
                occurredAt: Date.now(),
            }],
        })).resolves.toEqual({ ok: false, error: "internal" });

        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
        await expect(db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        })).resolves.toEqual({ agentStateVersion: session.agentStateVersion });
    });

    it("keeps an exact-turn trigger inert when its selected occurrence cannot admit a Run", async () => {
        const current = await source();
        const created = await trigger(current);
        // Removing every execution assignment makes admission permanently
        // ineligible for this occurrence without changing the occurrence.
        await db.automationAssignment.deleteMany({ where: { automationId: created.automationId } });
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});

        try {
            await expect(applySessionTurnMutation({
                actorUserId: current.accountId,
                mutation: {
                    v: 1,
                    sessionId: current.sessionId,
                    mutationId: `complete-${current.suffix}`,
                    action: "complete",
                    turnId: current.turnId,
                    observedAt: Date.now(),
                },
            })).resolves.toMatchObject({ ok: true, didApply: true });

            await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
            await expect(db.automationTrigger.findUniqueOrThrow({
                where: { id: created.id },
                select: { remainingOccurrences: true },
            })).resolves.toEqual({ remainingOccurrences: 0 });
            // The consumed budget changed the projected trigger status without
            // producing a Run, so the canonical invalidation still fires.
            expect(emitUpdate.mock.calls.filter(([update]) => (
                update.payload.body.t === "automation-source-status-updated"
            ))).toHaveLength(1);
        } finally { emitUpdate.mockRestore(); }
    });

    it.each([
        { enabled: false, triggerEnabled: true, deleted: false },
        { enabled: true, triggerEnabled: false, deleted: false },
        { enabled: true, triggerEnabled: true, deleted: true },
    ])("never backfills membership missed at terminal commit", async (state) => {
        const current = await source();
        const created = await trigger({ ...current, ...state });
        const observedAt = Date.now();
        await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, mutationId: `complete-${current.suffix}`, action: "complete", turnId: current.turnId, observedAt },
        });
        await db.automation.update({ where: { id: created.automationId }, data: { enabled: true } });
        if (!state.deleted) {
            await db.automationTrigger.update({ where: { id: created.id }, data: { enabled: true } });
        }
        await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: { v: 1, sessionId: current.sessionId, mutationId: `replay-${current.suffix}`, action: "complete", turnId: current.turnId, observedAt: observedAt + 1 },
        });
        await expect(db.automationRun.count({ where: { triggerId: created.id } })).resolves.toBe(0);
    });

    it("filters userActionRequired occurrences by projected attentionKind without consuming budget on non-matches", async () => {
        const current = await source();
        const blockedTrigger = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "nextMatches", count: 1 },
            filter: { v: 1, all: [{ field: "/attentionKind", op: "eq", value: "blocked" }] },
        });
        const decisionTrigger = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
            filter: { v: 1, all: [{ field: "/attentionKind", op: "eq", value: "decision" }] },
        });
        const anyTrigger = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
        });
        const sessionBefore = await db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        });

        const permissionWrite = await updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: sessionBefore.agentStateVersion,
            agentStateCiphertext: "{}",
            userActionRequiredOccurrences: [{
                requestId: "req-approval-1",
                sourceTurnId: current.turnId,
                requestKind: "permission",
                occurredAt: Date.now(),
                followEvent: { kind: "needs_you", type: "approval" },
            }],
        });
        expect(permissionWrite).toMatchObject({ ok: true });
        if (!permissionWrite.ok) throw new Error("Expected permission agentState write to succeed");

        await expect(db.automationRun.count({ where: { triggerId: blockedTrigger.id } })).resolves.toBe(0);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: blockedTrigger.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 1 });
        await expect(db.automationRun.count({ where: { triggerId: decisionTrigger.id } })).resolves.toBe(0);
        await expect(db.automationRun.count({ where: { triggerId: anyTrigger.id } })).resolves.toBe(1);

        const blockedWrite = await updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: permissionWrite.version,
            agentStateCiphertext: '{"blocked":true}',
            userActionRequiredOccurrences: [{
                requestId: "req-blocked-1",
                sourceTurnId: current.turnId,
                requestKind: "user_action",
                occurredAt: Date.now() + 1,
                followEvent: { kind: "needs_you", type: "blocked" },
            }],
        });
        expect(blockedWrite).toMatchObject({ ok: true });

        await expect(db.automationRun.count({ where: { triggerId: blockedTrigger.id } })).resolves.toBe(1);
        const persistedBlockedRun = await db.automationRun.findFirstOrThrow({
            where: { triggerId: blockedTrigger.id },
            select: automationRunCauseSelect,
        });
        const decodedBlockedCause = decodeAutomationRunCause(persistedBlockedRun);
        expect(decodedBlockedCause).toMatchObject({
            kind: "trigger",
            triggerKind: "sessionLifecycle",
            evidence: {
                event: "userActionRequired",
                sourceSessionId: current.sessionId,
                sourceTurnId: current.turnId,
                requestId: "req-blocked-1",
                requestKind: "user_action",
                attentionKind: "blocked",
            },
        });
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: blockedTrigger.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 0 });
        await expect(db.automationRun.count({ where: { triggerId: decisionTrigger.id } })).resolves.toBe(0);
        await expect(db.automationRun.count({ where: { triggerId: anyTrigger.id } })).resolves.toBe(2);
    });

    it("shows a spent exact-turn trigger as finished after clearing its Run history", async () => {
        const current = await source();
        const attached = await trigger({ ...current, events: ["userActionRequired"] });
        const session = await db.session.findUniqueOrThrow({ where: { id: current.sessionId } });
        await expect(updateSessionAgentState({
            actorUserId: current.accountId, sessionId: current.sessionId, expectedVersion: session.agentStateVersion,
            agentStateCiphertext: "{}", userActionRequiredOccurrences: [{
                requestId: `approval-${current.suffix}`, sourceTurnId: current.turnId,
                requestKind: "permission", occurredAt: Date.now(),
                followEvent: { kind: "needs_you", type: "approval" },
            }],
        })).resolves.toMatchObject({ ok: true });
        const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
        await db.automationRun.update({ where: { id: run.id }, data: { state: "succeeded" } });

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": current.accountId };
            const url = `/v3/automations/${attached.automationId}`;
            const status = async () => {
                const response = await app.inject({ method: "GET", url, headers });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().triggers.find((item: { id: string }) => item.id === attached.id).status;
            };
            expect(await status()).toEqual({ state: "finished", runId: run.id });
            const clear = await app.inject({ method: "POST", url: `${url}/runs/clear-history`, headers });
            expect(clear.statusCode, clear.body).toBe(200);
            expect(await status()).toEqual({ state: "finished", runId: null });
        });
    });

    it("keeps filtered attention quiet and refreshes the admitted trigger without writes", async () => {
        const current = await source();
        const attached = await trigger({ ...current, events: ["userActionRequired"],
            policy: { kind: "nextMatches", count: 1 },
            filter: { v: 1, all: [{ field: "/attentionKind", op: "eq", value: "blocked" }] },
        });
        // The socket publication boundary observes the real admission publisher.
        const publication = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        const machineWakes = () => publication.mock.calls.filter(([update]) =>
            update.recipientFilter?.type === "machine-only"
            && update.payload.body.t === "automation-run-updated");
        try {
            await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
                const headers = { "x-test-user-id": current.accountId };
                const refresh = async () => {
                    const writes: string[] = [];
                    const stop = observeSqliteRequests({ before(request) {
                        if (/^(create|update|delete|upsert|executeRaw)/.test(request.action)) {
                            writes.push(`${request.model ?? "raw"}:${request.action}`);
                        }
                    } });
                    const before = publication.mock.calls.length;
                    try {
                        const detail = await app.inject({ method: "GET", url: `/v3/automations/${attached.automationId}`, headers });
                        expect(detail.statusCode, detail.body).toBe(200);
                        const list = await app.inject({ method: "GET", url: "/v3/automations", headers });
                        expect(list.statusCode, list.body).toBe(200);
                        const saved = detail.json().triggers.find((item: { id: string }) => item.id === attached.id);
                        const listed = list.json().automations.find((item: { id: string }) => item.id === attached.automationId);
                        expect(listed.triggers.find((item: { id: string }) => item.id === attached.id).status).toEqual(saved.status);
                        expect(writes).toEqual([]);
                        expect(publication.mock.calls.length).toBe(before);
                        return saved.status;
                    } finally { stop(); }
                };
                const waiting = await refresh();
                expect(await refresh()).toEqual(waiting);
                const before = await db.session.findUniqueOrThrow({ where: { id: current.sessionId } });
                const approval = await updateSessionAgentState({ actorUserId: current.accountId,
                    sessionId: current.sessionId, expectedVersion: before.agentStateVersion,
                    agentStateCiphertext: "{}", userActionRequiredOccurrences: [{
                        requestId: `approval-${current.suffix}`, sourceTurnId: current.turnId,
                        requestKind: "permission", occurredAt: Date.now(),
                        followEvent: { kind: "needs_you", type: "approval" },
                    }],
                });
                expect(approval).toMatchObject({ ok: true });
                if (!approval.ok) throw new Error("Expected permission occurrence publication");
                expect(await db.automationRun.count({ where: { triggerId: attached.id } })).toBe(0);
                expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: attached.id } })).remainingOccurrences).toBe(1);
                expect(machineWakes()).toHaveLength(0);
                expect(await refresh()).toEqual(waiting);

                const blocked = await updateSessionAgentState({ actorUserId: current.accountId,
                    sessionId: current.sessionId, expectedVersion: approval.version,
                    agentStateCiphertext: '{"blocked":true}', userActionRequiredOccurrences: [{
                        requestId: `blocked-${current.suffix}`, sourceTurnId: current.turnId,
                        requestKind: "user_action", occurredAt: Date.now() + 1,
                        followEvent: { kind: "needs_you", type: "blocked" },
                    }],
                });
                expect(blocked).toMatchObject({ ok: true });
                const run = await db.automationRun.findFirstOrThrow({ where: { triggerId: attached.id } });
                expect(await db.automationRun.count({ where: { triggerId: attached.id } })).toBe(1);
                expect(machineWakes()).toHaveLength(1);
                expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: attached.id } })).remainingOccurrences).toBe(0);
                expect(await refresh()).toEqual({ state: "triggered", runId: run.id });
                expect(await refresh()).toEqual({ state: "triggered", runId: run.id });
            });
        } finally { publication.mockRestore(); }
    });

    it.each(["userActionRequired", "planProposed"] as const)("admits a second %s on one tool call without spending its budget on replay", async event => {
        const current = await source();
        const attached = await trigger({
            ...current,
            events: [event],
            policy: { kind: "nextMatches", count: 2 },
        });
        const session = await db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        });
        const firstOfferedAt = Date.now();
        const secondOfferedAt = firstOfferedAt + 1;
        const publish = (expectedVersion: number, occurredAt: number) => updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion,
            // An encrypted republish can have different bytes for the same occurrence.
            agentStateCiphertext: JSON.stringify({ occurredAt, publicationVersion: expectedVersion }),
            userActionRequiredOccurrences: [{
                requestId: "staged-tool-call",
                sourceTurnId: current.turnId,
                requestKind: "permission",
                planProposed: true,
                occurredAt,
                followEvent: { kind: "needs_you", type: "approval" },
            }],
        });

        const first = await publish(session.agentStateVersion, firstOfferedAt);
        if (!first.ok) throw new Error("Expected first approval write to succeed");
        const replay = await publish(first.version, firstOfferedAt);
        if (!replay.ok) throw new Error("Expected replay write to succeed");
        await expect(db.automationRun.count({ where: { triggerId: attached.id } })).resolves.toBe(1);
        const second = await publish(replay.version, secondOfferedAt);
        if (!second.ok) throw new Error("Expected replacement approval write to succeed");
        await expect(publish(second.version, secondOfferedAt)).resolves.toMatchObject({ ok: true });
        await expect(db.automationRun.count({ where: { triggerId: attached.id } })).resolves.toBe(2);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: attached.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 0 });
    });

    it("suppresses transitive userActionRequired cascades across different triggers (OD-D3-1)", async () => {
        const current = await source();
        const triggerA = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "everyMatch" },
        });
        const triggerB = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "nextMatches", count: 1 },
        });

        // First userActionRequired occurrence on a user-initiated turn admits Run A and Run B.
        const initialSession = await db.session.findUniqueOrThrow({
            where: { id: current.sessionId },
            select: { agentStateVersion: true },
        });
        const firstWrite = await updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: initialSession.agentStateVersion,
            agentStateCiphertext: "{}",
            userActionRequiredOccurrences: [{
                requestId: "req-root-1",
                sourceTurnId: current.turnId,
                requestKind: "user_action",
                occurredAt: Date.now(),
                followEvent: { kind: "needs_you", type: "decision" },
            }],
        });
        expect(firstWrite).toMatchObject({ ok: true });
        if (!firstWrite.ok) throw new Error("Expected initial agentState write to succeed");

        const runA = await db.automationRun.findFirstOrThrow({
            where: { triggerId: triggerA.id },
            select: { id: true },
        });
        // Add a fresh third userActionRequired trigger C that was NOT in Run A's triggerIds.
        const triggerC = await trigger({
            ...current,
            events: ["userActionRequired"],
            policy: { kind: "nextMatches", count: 1 },
        });

        // Now Run A initiates a child workflow turn in the same session, and that turn raises a new userActionRequired.
        const childTurnId = `turn-child-${current.suffix}`;
        const childTurnStart = await applySessionTurnMutation({
            actorUserId: current.accountId,
            mutation: {
                v: 1,
                sessionId: current.sessionId,
                mutationId: `start-child-${current.suffix}`,
                action: "begin",
                turnId: childTurnId,
                observedAt: Date.now() + 10,
                initiator: "workflow",
                workDepth: 2,
                workflowInvocation: {
                    runId: runA.id,
                    invocationRecordId: `invocation-${current.suffix}`,
                },
            },
        });
        expect(childTurnStart).toMatchObject({ ok: true, didApply: true });

        const cascadeWrite = await updateSessionAgentState({
            actorUserId: current.accountId,
            sessionId: current.sessionId,
            expectedVersion: firstWrite.version,
            agentStateCiphertext: '{"request":"req-cascade-2"}',
            userActionRequiredOccurrences: [{
                requestId: "req-cascade-2",
                sourceTurnId: childTurnId,
                requestKind: "permission",
                occurredAt: Date.now() + 20,
                followEvent: { kind: "needs_you", type: "approval" },
            }],
        });
        expect(cascadeWrite).toMatchObject({ ok: true });

        // Trigger A (cycle A -> A) AND Trigger C (cross-trigger A -> C) must both be suppressed with 0 budget consumed.
        await expect(db.automationRun.count({ where: { triggerId: triggerA.id } })).resolves.toBe(1);
        await expect(db.automationRun.count({ where: { triggerId: triggerC.id } })).resolves.toBe(0);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: triggerC.id },
            select: { remainingOccurrences: true },
        })).resolves.toEqual({ remainingOccurrences: 1 });
        // Trigger B also remains at its single initial run.
        await expect(db.automationRun.count({ where: { triggerId: triggerB.id } })).resolves.toBe(1);
    });
});
