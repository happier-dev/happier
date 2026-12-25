import { describe, expect, it } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createOwnServerDeploymentExecutor } from './ownServerDeploymentExecutor';

const context: ActionExecutorContext = {
    surface: 'cli',
    authority: 'present_user',
    actionCaller: { kind: 'host' },
};

describe('ownServerDeploymentExecutor fleet caps removal (ORCH-TOP 15:35 ruling)', () => {
    it('reviews all N fleet members concurrently without an artificial width cap of 4', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const memberCount = 8;
        const members = Array.from({ length: memberCount }, (_, index) => ({
            machineId: `machine-${index + 1}`,
            installationId: `install-${index + 1}`,
            state: 'active' as const,
        }));
        detail.targetLinks[0] = {
            ...detail.targetLinks[0]!,
            targetLink: {
                ...detail.targetLinks[0]!.targetLink,
                members,
            },
        };

        let inFlight = 0;
        let maxInFlight = 0;
        let releaseAll!: () => void;
        const allEntered = new Promise<void>(resolve => { releaseAll = resolve; });
        const gate = new Promise<void>(resolve => {
            void allEntered.then(resolve);
        });

        const executor = createOwnServerDeploymentExecutor({
            serverId: detail.environment.serverId,
            machineId: detail.environment.controllerMachineId,
            credentials: { token: 'test', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readReceipt: async () => { throw new Error('unused'); },
            writeTransition: async () => { throw new Error('unused'); },
            runtime: { async acquire() { throw new Error('unused'); } },
            reviewMember: async ({ machineId }) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (inFlight === memberCount) releaseAll();
                await gate;
                inFlight -= 1;
                return {
                    runtimePlatform: 'linux/amd64',
                    inputBasis: {
                        v: 1,
                        environmentId: detail.environment.id,
                        environmentRevision: detail.environment.revision,
                        targetLinkId: detail.targetLinks[0]!.targetLink.id,
                        targetLinkRevision: detail.targetLinks[0]!.targetLink.revision,
                        sourceIntent: {
                            kind: 'stored',
                            contentRevision: 1,
                            composeDigest: `sha256:${'c'.repeat(64)}`,
                            document: 'services:\n  web:\n    image: nginx:alpine\n',
                            profiles: [],
                            services: ['web'],
                        },
                        manifestFingerprint: 'a'.repeat(64),
                        configInputDigests: [],
                        physicalProjectName: 'proj-1',
                        toolVersion: '2.0.0',
                        services: ['web'],
                        profiles: [],
                        members: members.map(({ machineId: memberId, installationId }) => ({ machineId: memberId, installationId })),
                        bindings: [],
                        images: [],
                    },
                    reviewedEffect: {
                        inspection: 'complete',
                        services: [],
                        risks: [],
                        target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
                    },
                } as never;
            },
        });

        const result = await executor.review({
            actionId: 'deployments.deploy',
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                targetLinkId: detail.targetLinks[0]!.targetLink.id,
                expectedTargetLinkRevision: detail.targetLinks[0]!.targetLink.revision,
                requestKey: 'req-fleet-review',
            },
            environment: detail,
            context,
        } as never);

        expect(maxInFlight).toBe(memberCount);
        expect(result.inputBasis.runtimeProjections).toHaveLength(memberCount);
    });

    it('retries stageMember on deployment_conflict until all N concurrent member writers land while running, and exits outcome_unknown if settled', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const memberCount = 12;
        const machineIds = Array.from({ length: memberCount }, (_, index) => `machine-${index + 1}`);
        const base = createDeploymentReceiptDetailV1();
        let currentRevision = 1;
        let currentState: 'running' | 'failed' | 'outcome_unknown' = 'running';
        let homeRefuses = false;
        const lateEvidence: unknown[] = [];
        let currentContent = {
            ...base.content,
            machines: machineIds,
            machineResults: [] as typeof base.content.machineResults,
        };
        let conflictCount = 0;

        const makeExecutor = (machineId: string) => createOwnServerDeploymentExecutor({
            serverId: detail.environment.serverId,
            machineId,
            credentials: { token: 'test', encryption: null },
            serverHttpBaseUrl: 'https://home.test',
            readEnvironment: async () => detail,
            readReceipt: async () => ({
                ...base,
                deployment: { ...base.deployment, state: currentState, revision: currentRevision },
                content: structuredClone(currentContent),
            }) as never,
            writeTransition: async ({ expectedRevision, content, lateNativeEvidence }) => {
                // Force interleaving so all concurrent writers initially collide on the same revision.
                await Promise.resolve();
                if (homeRefuses || expectedRevision !== currentRevision) {
                    conflictCount += 1;
                    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                }
                currentRevision += 1;
                if (currentState === 'outcome_unknown') lateEvidence.push(lateNativeEvidence);
                currentContent = structuredClone(content) as typeof currentContent;
                return {
                    ok: true,
                    environmentId: detail.environment.id,
                    revision: detail.environment.revision,
                    deploymentId: base.deployment.id,
                    deploymentRevision: currentRevision,
                    state: currentState,
                };
            },
            runtime: { async acquire() { throw new Error('unused'); } },
        });

        const request = {
            actionId: 'deployments.deploy' as const,
            input: {
                serverId: detail.environment.serverId,
                environmentId: detail.environment.id,
                expectedRevision: detail.environment.revision,
                targetLinkId: detail.targetLinks[0]!.targetLink.id,
                expectedTargetLinkRevision: detail.targetLinks[0]!.targetLink.revision,
                requestKey: 'req-fleet-stage',
                contentArtifactId: base.deployment.contentArtifactId,
                contentHeaderVersion: base.deployment.contentHeaderVersion,
                contentBodyVersion: base.deployment.contentBodyVersion,
            },
            receipt: {
                environmentId: detail.environment.id,
                revision: detail.environment.revision,
                deploymentId: base.deployment.id,
                deploymentRevision: 1,
                state: 'running' as const,
            },
            context,
        };

        // Pass stale heldReceipt (revision 1) to all 12 concurrent writers so the last writer faces 11 conflicts (> Math.max(4, members+3) if any external write also landed).
        const initialReceipt = {
            ...base,
            deployment: { ...base.deployment, state: 'running' as const, revision: 1 },
            content: structuredClone(currentContent),
        } as never;

        const results = await Promise.all(machineIds.map(machineId =>
            (makeExecutor(machineId) as unknown as { stageMember: (...args: unknown[]) => Promise<{ ok: boolean; errorCode?: string }> }).stageMember(
                request,
                { machineId, state: 'succeeded', steps: [] },
                undefined,
                undefined,
                undefined,
                undefined,
                initialReceipt,
            ),
        ));

        expect(results.every(result => result.ok)).toBe(true);
        expect(conflictCount).toBeGreaterThanOrEqual(memberCount - 1);
        expect(currentContent.machineResults.map(row => row.machineId).sort()).toEqual([...machineIds].sort());

        // Home stopped waiting because the controller is out of reach: what this member did is still recorded.
        currentState = 'outcome_unknown';
        const stageLate = (machineId: string) => (makeExecutor(machineId) as unknown as { stageMember: (...args: unknown[]) => Promise<{ ok: boolean; errorCode?: string }> })
            .stageMember(request, { machineId, state: 'succeeded', steps: [] });
        expect(await stageLate('machine-away')).toMatchObject({ ok: true, state: 'outcome_unknown' });
        expect(lateEvidence).toEqual([true]);
        expect(currentContent.machineResults.map(row => row.machineId)).toContain('machine-away');
        // A Home that keeps refusing it ends the write instead of being asked forever.
        homeRefuses = true;
        expect(await stageLate('machine-refused')).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        homeRefuses = false;

        // Control: if the receipt is no longer running, stageMember exits with outcome_unknown instead of looping.
        currentState = 'failed';
        const afterSettled = await (makeExecutor('machine-late') as unknown as { stageMember: (...args: unknown[]) => Promise<{ ok: boolean; errorCode?: string }> }).stageMember(
            request,
            { machineId: 'machine-late', state: 'succeeded', steps: [] },
        );
        expect(afterSettled).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    });
});
