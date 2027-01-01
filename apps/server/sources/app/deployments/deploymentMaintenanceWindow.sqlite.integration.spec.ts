import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    DeploymentReceiptResultV1Schema,
    encodePlainArtifactStoredContent,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { auth } from '@/app/auth/auth';
import { DEFAULT_MACHINE_MAINTENANCE_POLICY_V1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { evaluateStoredMachineMaintenanceWindow, setMachineMaintenancePolicyInTx } from '@/app/machines/machineMaintenancePolicy';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createDeploymentInTx } from './deploymentService';

describe('deployment maintenanceWindowV1 admission', () => {
    const serverId = `srv_${'m'.repeat(32)}`;
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-deployment-maintenance-window-',
            initEncrypt: true,
            initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    }, 180_000);

    afterEach(() => {
        vi.useRealTimers();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    const overnightSundayWindow = {
        v: 1 as const,
        schedule: {
            kind: 'weekly' as const,
            daysOfWeek: ['sun' as const],
            startTime: '23:00',
            endTime: '02:00',
            timeZone: 'UTC',
        },
    };

    const defaultGrants = {
        reboot: 'ask' as const,
        osUpdates: 'ask' as const,
        happierUpdates: 'ask' as const,
    };

    // 2026-12-06 is Sunday; 2026-12-07 01:00 UTC is inside Sun 23:00–02:00 UTC; 03:00 UTC is outside.
    const insideOvernightWindowMs = Date.parse('2026-12-07T01:00:00.000Z');
    const outsideOvernightWindowMs = Date.parse('2026-12-07T03:00:00.000Z');

    async function fixture(options: Readonly<{ separateTargetMachine?: boolean }> = {}) {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: crypto.randomUUID(),
            name: 'Maintenance window deployment',
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const createMachine = async (host: string) => {
            const keys = installationKeyPairFixture();
            const machineId = crypto.randomUUID();
            const installationId = crypto.randomUUID();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: owner.id,
                    installationId,
                    installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
                    metadata: encodePlainMachineStoredContent({
                        host,
                        platform: 'linux',
                        happyCliVersion: 'test',
                        homeDir: `/home/${host}`,
                        happyHomeDir: `/home/${host}/.happier`,
                    }),
                    dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                },
            });
            return { machineId, installationId };
        };

        const controller = await createMachine('controller');
        const targetMachine = options.separateTargetMachine ? await createMachine('target') : controller;

        const artifact = async (kind: string) => {
            const result = await createArtifact({
                actorUserId: owner.id,
                artifactId: crypto.randomUUID(),
                kind: `v1:other:${kind}`,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Maintenance test' })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: '{}' })),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!result.ok) throw new Error(result.error);
            return { contentArtifactId: result.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
        };

        const environment = await db.deploymentEnvironment.create({
            data: {
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                controllerMachineId: controller.machineId,
                buildMachineId: controller.machineId,
                protection: 'nonProduction',
                purpose: 'standard',
                deployerMode: 'managers',
                ...await artifact('deployment-environment.v1'),
            },
        });
        const link = await db.deploymentTargetLink.create({
            data: {
                environmentId: environment.id,
                createdByAccountId: owner.id,
                role: 'runtime',
                sourceKind: 'host',
                hostTargetId: 'own-server',
                targetKind: 'ownServer',
                state: 'configured',
                ...await artifact('deployment-target-link.v1'),
                machines: {
                    create: [{
                        machineId: targetMachine.machineId,
                        installationId: targetMachine.installationId,
                        position: 0,
                        state: 'active',
                    }],
                },
            },
        });
        await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { runtimeTargetLinkId: link.id } });

        const makeDeployInput = async () => ({
            serverId,
            environmentId: environment.id,
            expectedRevision: environment.revision,
            targetLinkId: link.id,
            expectedTargetLinkRevision: link.revision,
            requestKey: crypto.randomUUID(),
            actionOperationId: crypto.randomUUID(),
            ...await artifact('deployment-receipt.v1'),
        });

        const mintWorkflowBinding = async (input: Awaited<ReturnType<typeof makeDeployInput>>) => {
            const requestId = crypto.randomUUID();
            const target = { kind: 'machine' as const, machineId: controller.machineId };
            const authorization = await auth.mintExternalActionExecutionAuthorization({
                serverIdentityId: serverId,
                accountId: owner.id,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                actionId: 'deployments.deploy',
                machineId: controller.machineId,
                target,
                requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
            }, { input });
            return {
                ...authorization.binding,
                workflowActionOrigin: { runId: crypto.randomUUID(), requestId },
            };
        };

        return { owner, controller, targetMachine, environment, link, makeDeployInput, mintWorkflowBinding };
    }

    it('admits an automated deployment when the Machine is inside its configured maintenanceWindowV1', async () => {
        const f = await fixture();
        const saved = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: f.owner.id,
            machineId: f.controller.machineId,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }));
        expect(saved.ok).toBe(true);

        vi.useFakeTimers();
        vi.setSystemTime(insideOvernightWindowMs);

        const input = await f.makeDeployInput();
        const result = await inTx(tx => createDeploymentInTx(
            tx,
            f.owner.id,
            input,
            'deploy',
            { authenticationAuthority: 'account_automation' },
        ));
        expect(result).toMatchObject({ ok: true, state: 'queued', environmentId: f.environment.id });
    });

    it('refuses an automated deployment outside the configured maintenanceWindowV1 with the canonical outside_window diagnostic', async () => {
        const f = await fixture({ separateTargetMachine: true });
        const saved = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: f.owner.id,
            machineId: f.targetMachine.machineId,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }));
        expect(saved.ok).toBe(true);

        vi.useFakeTimers();
        vi.setSystemTime(outsideOvernightWindowMs);

        const input = await f.makeDeployInput();
        const result = await inTx(tx => createDeploymentInTx(
            tx,
            f.owner.id,
            input,
            'deploy',
            { authenticationAuthority: 'account_automation' },
        ));

        expect(DeploymentReceiptResultV1Schema.parse(result)).toEqual({
            ok: false,
            error: 'machine_unavailable',
            role: 'target',
            machineIds: [f.targetMachine.machineId],
            nextActions: ['start', 'removeFromEnvironment'],
            effectAttempted: false,
            diagnostic: {
                reason: 'outside_window',
                requiredFact: 'machine_maintenance_window',
                remedy: 'wait_for_maintenance_window',
                timeZone: 'UTC',
                localDate: '2026-12-07',
                localTime: '03:00',
            },
        });

        const recovery = readDeploymentFailureRecoveryV1('machine_unavailable', result);
        expect(recovery.remedy).toContain('maintenance window');
        expect(recovery.nextAction).toMatchObject({ kind: 'navigate', destination: 'machines' });
    });

    it('refuses a workflow-origin deployment outside the configured maintenanceWindowV1 even without account_automation auth authority', async () => {
        const f = await fixture();
        const saved = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: f.owner.id,
            machineId: f.controller.machineId,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }));
        expect(saved.ok).toBe(true);

        vi.useFakeTimers();
        vi.setSystemTime(outsideOvernightWindowMs);

        const input = await f.makeDeployInput();
        const binding = await f.mintWorkflowBinding(input);
        const result = await inTx(tx => createDeploymentInTx(
            tx,
            f.owner.id,
            input,
            'deploy',
            {},
            binding,
        ));

        expect(result).toMatchObject({
            ok: false,
            error: 'machine_unavailable',
            role: 'controller',
            machineIds: [f.controller.machineId],
            effectAttempted: false,
            diagnostic: {
                reason: 'outside_window',
                requiredFact: 'machine_maintenance_window',
                remedy: 'wait_for_maintenance_window',
                timeZone: 'UTC',
                localDate: '2026-12-07',
                localTime: '03:00',
            },
        });
    });

    it('leaves Machines without maintenancePolicyV1 and interactive present-user deployments completely unaffected', async () => {
        const fNoPolicy = await fixture();
        vi.useFakeTimers();
        vi.setSystemTime(outsideOvernightWindowMs);

        const autoInput = await fNoPolicy.makeDeployInput();
        const autoNoPolicy = await inTx(tx => createDeploymentInTx(
            tx,
            fNoPolicy.owner.id,
            autoInput,
            'deploy',
            { authenticationAuthority: 'account_automation' },
        ));
        expect(autoNoPolicy).toMatchObject({ ok: true, state: 'queued' });

        const fPresentUser = await fixture();
        const saved = await inTx(tx => setMachineMaintenancePolicyInTx(tx, {
            actorAccountId: fPresentUser.owner.id,
            machineId: fPresentUser.controller.machineId,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }));
        expect(saved.ok).toBe(true);

        const interactiveInput = await fPresentUser.makeDeployInput();
        const interactiveOutsideWindow = await inTx(tx => createDeploymentInTx(
            tx,
            fPresentUser.owner.id,
            interactiveInput,
            'deploy',
            { authenticationAuthority: 'present_user' },
        ));
        expect(interactiveOutsideWindow).toMatchObject({ ok: true, state: 'queued' });
    });

    it('evaluates stored maintenancePolicyV1 through the canonical owner including malformed JSON fallback', async () => {
        expect(evaluateStoredMachineMaintenanceWindow(null, outsideOvernightWindowMs)).toEqual({
            policy: DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
            evaluation: null,
        });
        expect(evaluateStoredMachineMaintenanceWindow({ v: 1, window: { broken: true } }, outsideOvernightWindowMs)).toEqual({
            policy: DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
            evaluation: null,
        });
        expect(evaluateStoredMachineMaintenanceWindow({
            v: 1,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }, insideOvernightWindowMs)).toMatchObject({
            evaluation: { inWindow: true, occurrenceStartDate: '2026-12-06', timeZone: 'UTC' },
        });
        expect(evaluateStoredMachineMaintenanceWindow({
            v: 1,
            window: overnightSundayWindow,
            grants: defaultGrants,
        }, outsideOvernightWindowMs)).toMatchObject({
            evaluation: { inWindow: false, reason: 'outside_window', timeZone: 'UTC', localDate: '2026-12-07', localTime: '03:00' },
        });

        const f = await fixture();
        await db.machine.update({
            where: { id: f.controller.machineId },
            data: { maintenancePolicyV1: { v: 1, window: { broken: true } } },
        });

        vi.useFakeTimers();
        vi.setSystemTime(outsideOvernightWindowMs);

        const input = await f.makeDeployInput();
        const result = await inTx(tx => createDeploymentInTx(
            tx,
            f.owner.id,
            input,
            'deploy',
            { authenticationAuthority: 'account_automation' },
        ));
        expect(result).toMatchObject({ ok: true, state: 'queued', environmentId: f.environment.id });
    });
});
