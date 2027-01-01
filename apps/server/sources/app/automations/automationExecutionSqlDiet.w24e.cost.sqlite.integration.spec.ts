import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    materializeWorkflowAcceptedSnapshotV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { createAutomation, runAutomationNow } from './automationCrudService';
import { claimAutomationRun } from './automationClaimService';
import { startAutomationRun, succeedAutomationRun } from './automationRunService';
import { admitWorkflowRunLifecycleAutomationRunsTx } from './automationRunLifecycleAdmission';

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countStatements(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter(entry => entry.verb === verb && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

function countWithStatements(summary: TelemetrySummary): number {
    return (summary.sqlFingerprints ?? [])
        .filter(entry => entry.verb === 'WITH')
        .reduce((acc, entry) => acc + entry.count, 0);
}

describe('W24-E Workflows & Automations Strictly Dialect-Neutral SQL Diet (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w24e-auto-sql-',
            initEncrypt: false,
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationWorkerClaimReceipt.deleteMany(),
            () => db.workflowRunInvocation.deleteMany(),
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
        const machineId = `mach-w24e-${randomUUID()}`;
        const installationId = `inst-w24e-${randomUUID()}`;
        const keyPair = installationKeyPairFixture();
        await db.machine.create({
            data: {
                id: machineId,
                accountId: account.id,
                installationId,
                installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                metadata: encodePlainMachineStoredContent(
                    MachinePublishedMetadataV1Schema.parse({
                        host: 'w24e-host',
                        platform: 'linux',
                        happyCliVersion: '0.3.0-test',
                        homeDir: '/home/w24e',
                        happyHomeDir: '/home/w24e/.happier',
                    }),
                ),
                metadataVersion: 1,
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            },
        });
        return { account, machineId, installationId, keyPair };
    }

    it('WF-05 runAutomationNow reads HomeConfig once (not twice) and reuses accountFence on workflow-v2', async () => {
        const { account, machineId } = await seedAccountAndMachine();
        const actionAutomation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W24E Action Rule',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [],
            },
        });

        const { result: run1, summary: actionSummary } = await captureSqlTelemetry(() => runAutomationNow({
            accountId: account.id,
            automationId: actionAutomation.id,
            idempotencyKey: `w24e-action-${randomUUID()}`,
        }));
        expect(run1).not.toBeNull();
        if (!actionSummary) throw new Error('Expected telemetry summary');
        const actionHomeSettings = countStatements(actionSummary, 'SELECT', 'HomeSettings');
        const actionHomePolicy = countStatements(actionSummary, 'SELECT', 'HomeGovernancePolicy');
        console.log('[W24-E SQLITE WF-05 action]', JSON.stringify({
            sqlCount: actionSummary.sqlCount,
            actionHomeSettings,
            actionHomePolicy,
        }));
        expect(actionHomeSettings).toBe(1);
        expect(actionHomePolicy).toBe(1);

        const workflowAutomation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W24E Workflow Rule',
                enabled: true,
                executionRecipe: createAutomationWorkflowRecipeFixture({
                    templateVersion: 1,
                    directory: '/workspace/w24e',
                    prompt: 'Run W24E workflow check',
                }),
                assignments: [{ machineId }],
                triggers: [],
            },
        });

        const { result: run2, summary: wfSummary } = await captureSqlTelemetry(() => runAutomationNow({
            accountId: account.id,
            automationId: workflowAutomation.id,
            idempotencyKey: `w24e-wf-${randomUUID()}`,
        }));
        expect(run2).not.toBeNull();
        if (!wfSummary) throw new Error('Expected telemetry summary');
        const wfHomeSettings = countStatements(wfSummary, 'SELECT', 'HomeSettings');
        const wfHomePolicy = countStatements(wfSummary, 'SELECT', 'HomeGovernancePolicy');
        const wfAccountSelects = countStatements(wfSummary, 'SELECT', 'Account');
        console.log('[W24-E SQLITE WF-05 workflow-v2]', JSON.stringify({
            sqlCount: wfSummary.sqlCount,
            wfHomeSettings,
            wfHomePolicy,
            wfAccountSelects,
        }));
        expect(wfHomeSettings).toBe(1);
        expect(wfHomePolicy).toBe(1);
        // Reused accountFence avoids a second acquireAccountEncryptionTransitionFenceInTx (Account SELECT + fence UPDATE)
        // inside insertPreparedAutomationRunTx (3 SELECTs: 1 fence + 1 machine-admission actor status + 1 SQLite markAccountChanged cursor read; down from 4).
        expect(wfAccountSelects).toBeLessThanOrEqual(3);
    });

    it('WF-19 succeedAutomationRun skips claim_exclusions wake CTE when maxConcurrentRuns is null and runs it when capped', async () => {
        const { account, machineId, installationId } = await seedAccountAndMachine();
        const uncapped = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W24E Uncapped Rule',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [],
            },
        });
        const run = await runAutomationNow({ accountId: account.id, automationId: uncapped.id });
        if (!run) throw new Error('Expected run');
        const claimed = await claimAutomationRun({
            accountId: account.id,
            machineId,
            leaseDurationMs: 60_000,
            scope: 'execution',
            verifiedMachine: { accountId: account.id, kind: 'persistent', installationId, encryptionMode: 'plain' },
        });
        if (!claimed.run || !claimed.accountCurrentness) throw new Error('Expected claimed run');
        const started = await startAutomationRun({
            accountId: account.id,
            runId: claimed.run.id,
            machineId,
            attempt: claimed.run.attempt,
            accountCurrentness: claimed.accountCurrentness,
        });
        if (!started) throw new Error('Expected started run');

        const { result: settled, summary: uncappedSummary } = await captureSqlTelemetry(() => succeedAutomationRun({
            accountId: account.id,
            runId: claimed.run!.id,
            machineId,
            attempt: claimed.run!.attempt,
            accountCurrentness: started.accountCurrentness,
            resultEnvelope: null,
        }));
        expect(settled?.state).toBe('succeeded');
        if (!uncappedSummary) throw new Error('Expected telemetry summary');
        const uncappedWakeCteCount = countWithStatements(uncappedSummary);
        console.log('[W24-E SQLITE WF-19 uncapped]', JSON.stringify({
            sqlCount: uncappedSummary.sqlCount,
            uncappedWakeCteCount,
        }));
        expect(uncappedWakeCteCount).toBe(0);

        // Capped rule (maxConcurrentRuns === 1) MUST still run the queued-rule wake CTE on terminal settlement.
        const capped = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W24E Capped Rule',
                enabled: true,
                maxConcurrentRuns: 1,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [],
            },
        });
        const cappedRun1 = await runAutomationNow({ accountId: account.id, automationId: capped.id });
        const cappedRun2 = await runAutomationNow({ accountId: account.id, automationId: capped.id });
        if (!cappedRun1 || !cappedRun2) throw new Error('Expected two capped runs');
        const cappedClaim = await claimAutomationRun({
            accountId: account.id,
            machineId,
            leaseDurationMs: 60_000,
            scope: 'execution',
            verifiedMachine: { accountId: account.id, kind: 'persistent', installationId, encryptionMode: 'plain' },
        });
        if (!cappedClaim.run || !cappedClaim.accountCurrentness) throw new Error('Expected capped claim');
        const cappedStart = await startAutomationRun({
            accountId: account.id,
            runId: cappedClaim.run.id,
            machineId,
            attempt: cappedClaim.run.attempt,
            accountCurrentness: cappedClaim.accountCurrentness,
        });
        if (!cappedStart) throw new Error('Expected capped start');

        const { result: cappedSettled, summary: cappedSummary } = await captureSqlTelemetry(() => succeedAutomationRun({
            accountId: account.id,
            runId: cappedClaim.run!.id,
            machineId,
            attempt: cappedClaim.run!.attempt,
            accountCurrentness: cappedStart.accountCurrentness,
            resultEnvelope: null,
        }));
        expect(cappedSettled?.state).toBe('succeeded');
        if (!cappedSummary) throw new Error('Expected telemetry summary');
        expect(countWithStatements(cappedSummary)).toBe(1);
    });

    it('admitWorkflowRunLifecycleAutomationRunsTx skips invocation attention read when all watchers only watch terminal', async () => {
        const { account, machineId } = await seedAccountAndMachine();
        const sourceRunId = randomUUID();
        const mat = await materializeWorkflowAcceptedSnapshotV1({
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{
                    kind: 'wait',
                    id: 'step-1',
                    document: { text: 'Wait', references: [], attachments: [] },
                    result: { kind: 'text' },
                }],
            },
            context: {
                source: { kind: 'inline' },
                inputs: {},
                machineId,
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/workspace/w24e', checkoutRootPath: '/workspace/w24e' } },
                origin: { kind: 'direct' },
                authorization: { principal: { kind: 'host' } },
            },
            admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true },
        });
        if (!mat.ok) throw new Error(mat.error.code);
        const sealedSnap = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId: sourceRunId },
                acceptedSnapshot: mat.snapshot,
            }),
        );
        await db.automationRun.create({
            data: {
                id: sourceRunId,
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'succeeded',
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: sealedSnap,
                scheduledAt: new Date(),
                dueAt: new Date(),
                finishedAt: new Date(),
            },
        });
        const watcherAutomation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: 'W24E Terminal Watcher',
                enabled: true,
                executionRecipe: {
                    v: 1,
                    templateVersion: 1,
                    triggerEvidence: null,
                    target: { kind: 'contributedAction', action: { pluginId: 'com.w24e.jobs', localId: 'run' } },
                    template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { ok: true } } } },
                },
                assignments: [{ machineId }],
                triggers: [],
            },
        });
        await db.automationTrigger.create({
            data: {
                id: randomUUID(),
                automationId: watcherAutomation.id,
                kind: 'runLifecycle',
                sourceRunId,
                sourceRunMachineId: null,
                remainingOccurrences: 1,
                enabled: true,
                runLifecycleConfigurationJson: JSON.stringify({
                    v: 1,
                    kind: 'runLifecycle',
                    source: { kind: 'workflow_run', runId: sourceRunId },
                    condition: 'terminal',
                }),
            },
        });

        const { summary } = await captureSqlTelemetry(() => inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, sourceRunId)));
        if (!summary) throw new Error('Expected telemetry summary');
        const invocationSelects = countStatements(summary, 'SELECT', 'WorkflowRunInvocation');
        console.log('[W24-E SQLITE LIFECYCLE]', JSON.stringify({
            sqlCount: summary.sqlCount,
            invocationSelects,
        }));
        expect(invocationSelects).toBe(0);
        const admittedRuns = await db.automationRun.findMany({ where: { automationId: watcherAutomation.id } });
        expect(admittedRuns).toHaveLength(1);
    });
});
