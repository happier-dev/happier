import { expect, it } from 'vitest';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { openDeploymentReceiptForHost, readDeploymentReceiptForHost, readDeploymentReceiptHistoryHeadersForHost, readOwnServerDeploymentReceiptHistoryForHost, readRunningDeploymentForHost, readUnsettledOwnServerDeploymentReceiptHistoryForHost } from './readReceiptForHost';

it('reads the running deployment only while none is in progress, and finds one that settles meanwhile', async () => {
    const receipt = createDeploymentReceiptDetailV1();
    let active: string | undefined = 'before', inProgress: string[] = ['candidate'];
    const read = () => readRunningDeploymentForHost({
        async readInProgress() { const found = inProgress; if (!found.length) active = active && 'settled-meanwhile'; return found; },
        async readActiveDeploymentId() { return active; },
        async readReceipt(id) { return { ...receipt, deployment: { ...receipt.deployment, id } }; },
    });
    expect(await read()).toBeUndefined();
    inProgress = [];
    expect((await read())?.deployment.id).toBe('settled-meanwhile');
    active = undefined;
    expect(await read()).toBeNull();
});

it('refuses a foreign Environment receipt before yielding any row from its page', async () => {
    const { deployment } = createDeploymentReceiptDetailV1();
    const readPage = async () => ({ ok: true, items: [deployment, {
        ...deployment, id: 'foreign-receipt', environmentId: 'foreign-environment',
    }], nextCursor: null });
    const history = readDeploymentReceiptHistoryHeadersForHost({ environmentId: deployment.environmentId, readPage });
    await expect(history.next()).rejects.toMatchObject({ code: 'deployment_invalid' });
});

it('carries the observed stopped incumbent through the canonical private receipt read until recovery', async () => {
    const fixture = createDeploymentReceiptDetailV1();
    const machine = { machineId: fixture.content.machines[0]!, installationId: 'installation',
        steps: [], activation: 'pending', health: 'unknown', incumbentStopped: true };
    const body = { ...fixture.content, machineResults: [machine] };
    let opens = 0;
    const read = () => openDeploymentReceiptForHost({ ...fixture.deployment, state: 'running' }, {}, {
        async open() { opens++; return { artifactId: fixture.deployment.contentArtifactId,
            revision: { headerVersion: fixture.deployment.contentHeaderVersion, bodyVersion: fixture.deployment.contentBodyVersion },
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Candidate' }, body: JSON.stringify(body) }; },
        async assertCurrent() {},
    });
    expect(await read()).toMatchObject({ cancellationConsequence: { kind: 'service-down-until-rollback' } });
    body.machineResults = [{ ...machine, incumbentStopped: false }];
    expect(await read()).not.toHaveProperty('cancellationConsequence');
    expect(opens).toBe(2);
});

it('reads a receipt again when a deploy saved its next step in between, and refuses content that never matches', async () => {
    const { deployment, content } = createDeploymentReceiptDetailV1();
    let saved = deployment.contentBodyVersion;
    let metadataReads = 0;
    const read = (saveWhileReading: () => void) => readDeploymentReceiptForHost({ environmentId: deployment.environmentId,
        deploymentId: deployment.id, context: {} }, {
        async readMetadata() { metadataReads++; return { ok: true, deployment: { ...deployment, state: 'running', contentBodyVersion: saved } }; },
        async open() { saveWhileReading(); return { artifactId: deployment.contentArtifactId,
            revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: saved },
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Candidate' }, body: JSON.stringify(content) }; },
        async assertCurrent() {},
    });
    let saves = 1;
    expect(await read(() => { if (saves-- > 0) saved++; })).toMatchObject({ deployment: { contentBodyVersion: saved } });
    expect(metadataReads).toBe(2);
    metadataReads = 0;
    const stale = readDeploymentReceiptForHost({ environmentId: deployment.environmentId, deploymentId: deployment.id, context: {} }, {
        async readMetadata() { metadataReads++; return { ok: true, deployment }; },
        async open() { return { artifactId: deployment.contentArtifactId,
            revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion + 1 },
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Candidate' }, body: JSON.stringify(content) }; },
        async assertCurrent() {},
    });
    await expect(stale).rejects.toMatchObject({ code: 'deployment_conflict' });
    expect(metadataReads).toBe(2);
});

it('distinguishes possible interruption during activation from the earlier build phase', async () => {
    const fixture = createDeploymentReceiptDetailV1();
    const body = { ...fixture.content, steps: [{ id: 'build', label: 'Build', state: 'running' }] };
    const read = () => openDeploymentReceiptForHost({ ...fixture.deployment, state: 'running', predecessorDeploymentId: 'incumbent' }, {}, {
        async open() { return { artifactId: fixture.deployment.contentArtifactId,
            revision: { headerVersion: fixture.deployment.contentHeaderVersion, bodyVersion: fixture.deployment.contentBodyVersion },
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Candidate' }, body: JSON.stringify(body) }; },
        async assertCurrent() {},
    });
    expect(await read()).not.toHaveProperty('cancellationConsequence');
    body.steps = [{ id: 'activate', label: 'Activate', state: 'running' }];
    expect(await read()).toMatchObject({ cancellationConsequence: { kind: 'may-leave-service-down-until-rollback' } });
});

it('opens settled attempts in one batch per page while keeping live attempts exact', async () => {
    const fixture = createDeploymentReceiptDetailV1();
    const retained = ['older', 'newer'].map(id => ({ ...fixture.deployment, id, contentArtifactId: id,
        state: 'succeeded' as const }));
    const live = { ...fixture.deployment, id: 'running', state: 'running' as const, settledAtMs: undefined };
    const calls: string[][] = [];
    const input = {
        environmentId: fixture.deployment.environmentId,
        async readPage(cursor?: string) {
            return { ok: true, items: cursor ? [live] : retained, nextCursor: cursor ? null : 'next' };
        },
        async readCurrent(id: string) { calls.push([id]); return { ...fixture, deployment: live }; },
        async open(deployment: typeof fixture.deployment) { calls.push([deployment.id]); return { ...fixture, deployment }; },
        async openSettledPage(deployments: readonly (typeof fixture.deployment)[]) {
            calls.push(deployments.map(deployment => deployment.id));
            return deployments.map(deployment => ({ status: 'fulfilled' as const, value: { ...fixture, deployment } }));
        },
    };
    const ids = [];
    for await (const receipt of readOwnServerDeploymentReceiptHistoryForHost(input)) ids.push(receipt.deployment.id);
    expect(ids).toEqual(['older', 'newer', 'running']);
    expect(calls).toEqual([['older', 'newer'], ['running']]);
});

it('stops at header boundaries before opening or decrypting settled receipts past the stop header', async () => {
    const fixture = createDeploymentReceiptDetailV1();
    const page = Array.from({ length: 50 }, (_, index) => ({
        ...fixture.deployment,
        id: `deploy-${index}`,
        contentArtifactId: `artifact-${index}`,
        state: 'succeeded' as const,
    }));
    const openedBatches: string[][] = [];
    let pagesRead = 0;
    const base = {
        environmentId: fixture.deployment.environmentId,
        async readPage(cursor?: string) {
            pagesRead += 1;
            return { ok: true, items: cursor ? [] : page, nextCursor: cursor ? null : 'page-2' };
        },
        async readCurrent(id: string) { throw new Error(`unexpected live read ${id}`); },
        async open(deployment: typeof fixture.deployment) { openedBatches.push([deployment.id]); return { ...fixture, deployment }; },
        async openSettledPage(deployments: readonly (typeof fixture.deployment)[]) {
            openedBatches.push(deployments.map(deployment => deployment.id));
            return deployments.map(deployment => ({ status: 'fulfilled' as const, value: { ...fixture, deployment } }));
        },
    };
    const zeroIds: string[] = [];
    for await (const receipt of readOwnServerDeploymentReceiptHistoryForHost({
        ...base,
        skip: header => header.id === 'deploy-0',
        stopBefore: header => header.id === 'deploy-1',
    } as Parameters<typeof readOwnServerDeploymentReceiptHistoryForHost>[0])) {
        zeroIds.push(receipt.deployment.id);
    }
    expect(zeroIds).toEqual([]);
    expect(openedBatches).toEqual([]);
    expect(pagesRead).toBe(1);

    const oneIds: string[] = [];
    for await (const receipt of readOwnServerDeploymentReceiptHistoryForHost({
        ...base,
        skip: header => header.id === 'deploy-0',
        stopAfter: header => header.id === 'deploy-1',
    } as Parameters<typeof readOwnServerDeploymentReceiptHistoryForHost>[0])) {
        oneIds.push(receipt.deployment.id);
    }
    expect(oneIds).toEqual(['deploy-1']);
    expect(openedBatches).toEqual([['deploy-1']]);
    expect(pagesRead).toBe(2);
});

it('[DN3]: queries only inProgressOnly and state=outcome_unknown slices in parallel without paging settled history', async () => {
    const fixture = createDeploymentReceiptDetailV1();
    const running = { ...fixture.deployment, id: 'dep-running', contentArtifactId: 'art-running', state: 'running' as const, settledAtMs: undefined };
    const unknown = { ...fixture.deployment, id: 'dep-unknown', contentArtifactId: 'art-unknown', state: 'outcome_unknown' as const };
    const byId = new Map([
        [running.id, { ...fixture, deployment: running }],
        [unknown.id, { ...fixture, deployment: unknown }],
    ]);
    let inProgressCalls = 0;
    let outcomeUnknownCalls = 0;
    let openedSettled = 0;
    const readCurrentIds: string[] = [];

    const results: string[] = [];
    for await (const receipt of readUnsettledOwnServerDeploymentReceiptHistoryForHost({
        environmentId: fixture.deployment.environmentId,
        async readInProgressPage() {
            inProgressCalls++;
            return { ok: true, items: [running], nextCursor: null };
        },
        async readOutcomeUnknownPage() {
            outcomeUnknownCalls++;
            return { ok: true, items: [unknown, running], nextCursor: null };
        },
        async readCurrent(id) {
            readCurrentIds.push(id);
            return byId.get(id)!;
        },
        async open() {
            openedSettled++;
            throw new Error('must not open settled receipts');
        },
    })) {
        results.push(receipt.deployment.id);
    }

    expect({ inProgressCalls, outcomeUnknownCalls, openedSettled }).toEqual({
        inProgressCalls: 1,
        outcomeUnknownCalls: 1,
        openedSettled: 0,
    });
    expect(results).toEqual(['dep-running', 'dep-unknown']);
    expect(readCurrentIds).toContain('dep-running');
    expect(readCurrentIds).toContain('dep-unknown');
});
