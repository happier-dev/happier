import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } from '@happier-dev/protocol/automations/automationApiV3';
import { reloadConfiguration } from '@/configuration';
import { startAutomationWorker } from './automationWorker';
import { createWorkflowRunRecoveryReader } from '../workflows/recovery';
import { createWorkflowRunStorageClient, WORKFLOW_RUN_STORAGE_HTTP_PATH } from '../workflows/workflowRunStorageClient';

afterEach(() => { vi.unstubAllEnvs(); reloadConfiguration(); });

const machineId = 'recovery-machine';

async function startRecoveryWorker() {
    let storageResponse: ServerResponse | undefined;
    const storageOperations: unknown[] = [];
    const recoveryOutcomes: string[] = [];
    const server = createServer((request, response) => {
        response.setHeader('Content-Type', 'application/json');
        const url = new URL(request.url ?? '/', 'http://fixture');
        if (url.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
            storageResponse = response;
            let body = '';
            request.on('data', chunk => { body += String(chunk); });
            request.on('end', () => { storageOperations.push(JSON.parse(body)); });
        } else if (url.pathname === '/v3/automations/worker/assignments') {
            response.end(JSON.stringify({
                assignments: [],
                settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
                runLifecycleSources: [],
            }));
        } else if (url.pathname === '/v3/automations/runs/claim') {
            response.end(JSON.stringify({ run: null, automation: null, accountCurrentness: null }));
        } else {
            response.statusCode = 404;
            response.end('{}');
        }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback HTTP boundary');
    vi.stubEnv('HAPPIER_SERVER_URL', `http://127.0.0.1:${address.port}`);
    vi.stubEnv('HAPPIER_WEBAPP_URL', `http://127.0.0.1:${address.port}`);
    reloadConfiguration();
    const credentials = { token: 'recovery-test-credential', encryption: null };
    const recover = createWorkflowRunRecoveryReader({
        accountId: 'recovery-account', machineId,
        storage: createWorkflowRunStorageClient({ token: credentials.token, machineId }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        reconcileInvocation: async () => { throw new Error('Unexpected invocation in empty recovery page'); },
    });
    const worker = startAutomationWorker({
        credentials, token: credentials.token, machineId,
        recoverWorkflowRuns: async (runId, _requester, signal) => {
            try {
                await recover('control', signal, runId);
                recoveryOutcomes.push('completed');
            } catch {
                recoveryOutcomes.push(signal?.aborted ? 'cancelled' : 'failed');
            }
        },
    });
    await worker.resume();
    return {
        worker, storageOperations, recoveryOutcomes,
        storageClosed: () => storageResponse?.destroyed === true,
        releaseRecovery: () => storageResponse?.end(JSON.stringify({ candidates: [] })),
        async close() {
            await worker.stop();
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        },
    };
}

describe('Automation worker Workflow recovery', () => {
    it('observes exact same-Account terminal custody after a deletion recovery wake', async () => {
        const owner = await startRecoveryWorker();
        const wake = (runId: string, targetMachineId: string) => owner.worker.handleServerUpdate({ id: runId, seq: 1, createdAt: 1,
            body: { t: 'automation-run-updated', runId, automationId: null,
                state: 'outcome_uncertain', scheduledAt: 1, startedAt: 1, finishedAt: 2, updatedAt: 2,
                machineId, targetMachineId } });
        try {
            wake('another-machines-run', 'another-machine');
            wake('uncertain-run', machineId);
            await vi.waitFor(() => expect(owner.storageOperations).toEqual([
                expect.objectContaining({ operation: 'recovery.list', runId: 'uncertain-run' }),
            ]));
            owner.releaseRecovery();
            await vi.waitFor(() => expect(owner.recoveryOutcomes).toEqual(['completed']));
        } finally { await owner.close(); }
    });

    it('completes Workflow recovery and cancels an outstanding request on worker stop', async () => {
        const owner = await startRecoveryWorker();
        const requestRecovery = (id: string) => owner.worker.handleServerUpdate({ id, seq: 1, createdAt: 1,
            body: { t: 'automation-run-updated', runId: id, automationId: null, state: 'running', scheduledAt: 1,
                startedAt: 1, finishedAt: null, updatedAt: 1, machineId, targetMachineId: machineId,
                workflowControl: 'cancel_requested' } });
        try {
            requestRecovery('first-workflow-recovery');
            await vi.waitFor(() => expect(owner.storageOperations).toHaveLength(1));
            owner.releaseRecovery();
            await vi.waitFor(() => expect(owner.recoveryOutcomes).toEqual(['completed']));

            requestRecovery('second-workflow-recovery');
            await vi.waitFor(() => expect(owner.storageOperations).toHaveLength(2));
            await owner.worker.stop();
            await vi.waitFor(() => expect(owner.storageClosed()).toBe(true));
            await vi.waitFor(() => expect(owner.recoveryOutcomes).toEqual(['completed', 'cancelled']));
        } finally { await owner.close(); }
    });
});
