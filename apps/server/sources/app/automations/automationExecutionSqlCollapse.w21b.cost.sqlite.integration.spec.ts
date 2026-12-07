import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    serializeAutomationRunExecutionRecipeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import * as privacyKit from 'privacy-kit';

import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import * as presetPoolSelection from './automationPresetPoolSelection';
import {
    AutomationDefinitionCreateConflictError,
    createAutomation,
    setAutomationEnabled,
    updateAutomation,
} from './automationCrudService';
import { prepareWorkflowRunLifecyclePoolSelections } from './automationRunLifecycleAdmission';
import { succeedAutomationRun } from './automationRunService';
import { AutomationValidationError } from './automationValidation';

function createSignedPublisherHeader(params: Readonly<{
    keyPair: tweetnacl.SignKeyPair;
    machineId: string;
    installationId: string;
    path: string;
    body: unknown;
}>): string {
    const proof = {
        v: 1 as const,
        alg: 'ed25519-machine-installation-v1' as const,
        machineId: params.machineId,
        installationId: params.installationId,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: 'POST' as const,
        path: params.path,
        bodySha256Base64Url: createHash('sha256')
            .update(stringifyPluginInstallationManifestCanonicalJsonV1(params.body))
            .digest('base64url'),
        signatureBase64Url: '',
    };
    const signingInput = createPluginInstallationManifestPublisherSigningInputV1({
        proof: {
            v: proof.v,
            alg: proof.alg,
            machineId: proof.machineId,
            installationId: proof.installationId,
            issuedAt: proof.issuedAt,
            nonce: proof.nonce,
            method: proof.method,
            path: proof.path,
            bodySha256Base64Url: proof.bodySha256Base64Url,
        },
    });
    return Buffer.from(
        JSON.stringify({
            proof: {
                ...proof,
                signatureBase64Url: Buffer.from(
                    tweetnacl.sign.detached(signingInput, params.keyPair.secretKey),
                ).toString('base64url'),
            },
        }),
        'utf8',
    ).toString('base64url');
}

describe('W21-B Automations & Workflow SQL/TX Collapse + 500 Envelope Fix', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w21b-auto-sql-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedAccountAndMachine() {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const machineId = `mach-w21b-${randomUUID()}`;
        const installationId = `inst-w21b-${randomUUID()}`;
        const keyPair = tweetnacl.sign.keyPair();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                installationPublicKey: new Uint8Array(keyPair.publicKey),
                metadata: encodePlainMachineStoredContent(
                    MachinePublishedMetadataV1Schema.parse({
                        host: 'w21b-host',
                        platform: 'linux',
                        happyCliVersion: '0.3.0-test',
                        homeDir: '/home/test',
                        happyHomeDir: '/home/test/.happier',
                    }),
                ),
                metadataVersion: 1,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });
        return { account, machineId, installationId, keyPair };
    }

    it('WF-04 createAutomation (v1 recipe) skips preset pool preflight, deduplicates rejoin/fence/reload reads, and preserves idempotent rejoin + 409 conflict', async () => {
        const { account, machineId } = await seedAccountAndMachine();
        const poolSpy = vi.spyOn(presetPoolSelection, 'resolveAutomationPresetPoolSelections');

        const automationId = randomUUID();
        const input = {
            automationId,
            name: 'W21B Action Rule',
            enabled: true,
            executionRecipe: {
                v: 1 as const,
                templateVersion: 1,
                triggerEvidence: null,
                target: { kind: 'contributedAction' as const, action: { pluginId: 'com.w21b.jobs', localId: 'run' } },
                template: { t: 'plain' as const, v: { v: 1 as const, prompt: '', actionInput: { kind: 'literal' as const, value: { ok: true } } } },
            },
            assignments: [{ machineId }],
            triggers: [],
        };

        const { result: created, summary } = await captureSqlTelemetry(async () =>
            await createAutomation({
                accountId: account.id,
                io: {} as never,
                forwardRpcForUser: vi.fn() as never,
                input,
            }),
        );

        console.info('W21B_SQLITE_WF04_CREATE', {
            sqlCount: summary?.sqlCount,
            ormCount: summary?.ormCount,
            txCount: summary?.txCount,
            poolPreflightCalls: poolSpy.mock.calls.length,
        });

        expect(created.id).toBe(automationId);
        expect(created.assignments).toHaveLength(1);
        expect(created.assignments[0]?.machineId).toBe(machineId);
        expect(created.triggers).toEqual([]);
        expect(poolSpy).toHaveBeenCalledTimes(0);
        expect(summary?.txCount).toBe(1);
        // Baseline SQLite: 27 SQL / 19 ORM / 1 TX (poolPreflightCalls=1 + duplicate lock/rejoin/fence + post-create loadAutomationTx + shared summary).
        // Optimized SQLite: 18 SQL / 12 ORM / 1 TX (poolPreflightCalls=0; -9 SQL / -7 ORM).
        expect(summary?.sqlCount ?? Infinity).toBeLessThanOrEqual(18);
        expect(summary?.ormCount ?? Infinity).toBeLessThanOrEqual(12);

        // Idempotent retry with the same automationId still rejoins cleanly.
        const rejoined = await createAutomation({
            accountId: account.id,
            io: {} as never,
            forwardRpcForUser: vi.fn() as never,
            input,
        });
        expect(rejoined.id).toBe(automationId);
        expect(rejoined.name).toBe('W21B Action Rule');

        // Conflicting create with the same automationId still fails closed with AutomationDefinitionCreateConflictError.
        await expect(
            createAutomation({
                accountId: account.id,
                io: {} as never,
                forwardRpcForUser: vi.fn() as never,
                input: { ...input, name: 'Different Name' },
            }),
        ).rejects.toBeInstanceOf(AutomationDefinitionCreateConflictError);
    });

    it('updateAutomation & setAutomationEnabled (pause) skip preset pool preflight, post-update reload, and shared summary lookup when unneeded', async () => {
        const { account, machineId } = await seedAccountAndMachine();
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W21B Pause Target',
                enabled: true,
                executionRecipe: {
                    v: 1 as const,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction' as const, action: { pluginId: 'com.w21b.jobs', localId: 'run' } },
                    template: { t: 'plain' as const, v: { v: 1 as const, prompt: '', actionInput: { kind: 'literal' as const, value: {} } } },
                },
                assignments: [{ machineId }],
                triggers: [],
            },
        });

        const poolSpy = vi.spyOn(presetPoolSelection, 'resolveAutomationPresetPoolSelections');

        const { result: paused, summary: pauseSummary } = await captureSqlTelemetry(async () =>
            await setAutomationEnabled({
                accountId: account.id,
                automationId: created.id,
                enabled: false,
                io: {} as never,
                forwardRpcForUser: vi.fn() as never,
            }),
        );

        console.info('W21B_SQLITE_PAUSE', {
            sqlCount: pauseSummary?.sqlCount,
            ormCount: pauseSummary?.ormCount,
            txCount: pauseSummary?.txCount,
            poolPreflightCalls: poolSpy.mock.calls.length,
        });

        expect(paused?.enabled).toBe(false);
        expect(poolSpy).toHaveBeenCalledTimes(0);
        expect(pauseSummary?.txCount).toBe(1);
        // Baseline SQLite: 18 SQL / 11 ORM / 1 TX (poolPreflightCalls=1 + post-update loadAutomationTx + shared summary).
        // Optimized SQLite: 13 SQL / 8 ORM / 1 TX (-5 SQL / -3 ORM).
        expect(pauseSummary?.sqlCount ?? Infinity).toBeLessThanOrEqual(13);
        expect(pauseSummary?.ormCount ?? Infinity).toBeLessThanOrEqual(8);

        const { result: renamed, summary: renameSummary } = await captureSqlTelemetry(async () =>
            await updateAutomation({
                accountId: account.id,
                automationId: created.id,
                io: {} as never,
                forwardRpcForUser: vi.fn() as never,
                input: {
                    name: 'W21B Renamed',
                    executionRecipe: {
                        v: 1 as const,
                        templateVersion: 2,
                        triggerEvidence: null,
                        target: { kind: 'contributedAction' as const, action: { pluginId: 'com.w21b.jobs', localId: 'run' } },
                        template: { t: 'plain' as const, v: { v: 1 as const, prompt: '', actionInput: { kind: 'literal' as const, value: { updated: true } } } },
                    },
                },
            }),
        );

        console.info('W21B_SQLITE_RENAME', {
            sqlCount: renameSummary?.sqlCount,
            ormCount: renameSummary?.ormCount,
            txCount: renameSummary?.txCount,
            poolPreflightCalls: poolSpy.mock.calls.length,
        });

        expect(renamed?.name).toBe('W21B Renamed');
        expect(renamed?.templateVersion).toBe(2);
        expect(poolSpy).toHaveBeenCalledTimes(0);
        expect(renameSummary?.txCount).toBe(1);
        expect(renameSummary?.sqlCount ?? Infinity).toBeLessThanOrEqual(14);
    });

    it('WF-11/WF-18 prepareWorkflowRunLifecyclePoolSelections opens 0 transactions when 0 runLifecycle watchers exist and skips preset lookup when watchers have no presetTarget', async () => {
        const { account, machineId } = await seedAccountAndMachine();
        const runId = randomUUID();

        const { result: emptyResult, summary: emptySummary } = await captureSqlTelemetry(async () =>
            await prepareWorkflowRunLifecyclePoolSelections({
                runId,
                io: {} as never,
                forwardRpcForUser: vi.fn() as never,
            }),
        );

        console.info('W21B_SQLITE_LIFECYCLE_PREFLIGHT_EMPTY', {
            sqlCount: emptySummary?.sqlCount,
            ormCount: emptySummary?.ormCount,
            txCount: emptySummary?.txCount,
        });

        expect(emptyResult.size).toBe(0);
        // Baseline: 1 TX (inReadSnapshot) + 3 SQL (BEGIN + SELECT + COMMIT).
        // Optimized: 0 TX + 1 SQL.
        expect(emptySummary?.txCount).toBe(0);
        expect(emptySummary?.sqlCount).toBe(1);

        // When a watcher exists with no presetTarget, still returns the readable owner account key without querying Automation again in resolveAutomationPresetPoolSelections.
        const source = await db.automationRun.create({
            data: {
                id: runId,
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'running',
                scheduledAt: new Date(),
                dueAt: new Date(),
                workflowCustodyState: 'pending',
                workflowAcceptedSnapshotEnvelope: '{}',
                revision: 1,
            },
        });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: {
                t: 'plain',
                v: {
                    workspace: { directory: '/repo' },
                    executionTarget: { kind: 'session' },
                    inlineDefinition: {
                        version: 1,
                        blocks: [{
                            kind: 'action',
                            id: 'notify',
                            actionId: 'notifications.notify_me',
                            input: { message: { kind: 'literal', value: 'done' } },
                        }],
                    },
                },
            },
        });
        if (recipe.kind !== 'available') throw new Error('Expected valid recipe');
        const auto = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Watcher',
                enabled: true,
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
                assignments: { create: [{ machineId, enabled: true }] },
            },
        });
        await db.automationTrigger.create({
            data: {
                automationId: auto.id,
                kind: 'runLifecycle',
                enabled: true,
                sourceRunId: source.id,
                remainingOccurrences: 1,
                runLifecycleConfigurationJson: JSON.stringify({
                    kind: 'runLifecycle',
                    source: { kind: 'workflow_run', runId: source.id },
                    condition: 'terminal',
                }),
            },
        });

        const poolSpy = vi.spyOn(presetPoolSelection, 'resolveAutomationPresetPoolSelections');
        const hitResult = await prepareWorkflowRunLifecyclePoolSelections({
            runId: source.id,
            io: {} as never,
            forwardRpcForUser: vi.fn() as never,
        });
        expect([...hitResult.keys()]).toEqual([account.id]);
        expect(poolSpy).toHaveBeenCalledTimes(0);
    });

    it('Bonus 500 fix: POST /v3/automations/runs/:runId/succeed returns typed HTTP 400 (not 500) on invalid resultEnvelope and opens 0 DB transactions', async () => {
        const { account, machineId, installationId, keyPair } = await seedAccountAndMachine();
        const recipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            triggerEvidence: null,
            target: { kind: 'contributedAction', action: { pluginId: 'com.w21b.jobs', localId: 'run' } },
            template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} } } },
            assignmentMachineIds: [machineId],
        });
        if (recipe.kind !== 'available') throw new Error('Expected valid recipe');

        const auto = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Succeed 400 test',
                enabled: true,
                targetType: 'execution_run',
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
            },
        });
        const now = new Date();
        const run = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: auto.id,
                originKind: 'automation',
                causeKind: 'manual',
                causeOccurredAt: now,
                state: 'running',
                scheduledAt: now,
                dueAt: now,
                claimedAt: now,
                startedAt: now,
                claimedByMachineId: machineId,
                leaseExpiresAt: new Date(now.getTime() + 60_000),
                attempt: 1,
                revision: 2,
                executionInputEnvelope: recipe.serialized,
            },
        });

        // 1. Direct service call fails fast with AutomationValidationError (statusCode 400) and 0 DB ops.
        for (const badEnvelope of ['{not-json', '{}', JSON.stringify({ t: 'legacySummaryCiphertext', c: 'abc' })]) {
            const { summary } = await captureSqlTelemetry(async () => {
                await expect(
                    succeedAutomationRun({
                        accountId: account.id,
                        runId: run.id,
                        machineId,
                        attempt: 1,
                        accountCurrentness: { mode: 'plain', version: account.seq, contentKeyFingerprint: null },
                        resultEnvelope: badEnvelope,
                    }),
                ).rejects.toSatisfy((error: unknown) =>
                    error instanceof AutomationValidationError
                    && error.message === 'Automation Run result envelope is invalid'
                    && error.statusCode === 400,
                );
            });
            expect(summary?.txCount ?? 0).toBe(0);
            expect(summary?.sqlCount ?? 0).toBe(0);
        }

        // 2. Real Fastify route + global error handler returns HTTP 400 instead of HTTP 500.
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => {
            request.userId = account.id;
        });
        enableErrorHandlers(app as any);
        registerAutomationV3Routes(app as any);
        await app.ready();

        try {
            const path = `/v3/automations/runs/${run.id}/succeed`;
            const body = {
                machineId,
                attempt: 1,
                accountCurrentness: { mode: 'plain', version: account.seq, contentKeyFingerprint: null },
                resultEnvelope: JSON.stringify({ invalid: true }),
            };
            const res = await app.inject({
                method: 'POST',
                url: path,
                headers: {
                    'content-type': 'application/json',
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        keyPair,
                        machineId,
                        installationId,
                        path,
                        body,
                    }),
                },
                payload: body,
            });
            expect(res.statusCode).toBe(400);
            expect(res.json()).toMatchObject({
                error: 'AutomationValidationError',
                message: 'Automation Run result envelope is invalid',
                statusCode: 400,
            });
        } finally {
            await app.close();
        }

        // Run state remains untouched in 'running'.
        const persisted = await db.automationRun.findUniqueOrThrow({
            where: { id: run.id },
            select: { state: true, revision: true },
        });
        expect(persisted).toEqual({ state: 'running', revision: 2 });
    });
});
