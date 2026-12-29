import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { createActionExecutor } from '@happier-dev/protocol/actions';
import { TEST_INBOX_ADDRESS_CREATE_ACTION_ID_V1, TEST_INBOX_CODE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { TestInboxCodeReadInputV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';

import { isWorkflowNotSetUpCodeV1 } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';

import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { DurableWorkflowCoordinatorStore } from '@/daemon/workflows/production';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';

import { readTestInboxCode } from './testInbox';

const binary = process.env.HAPPIER_TEST_MAILPIT_BINARY;
let mailpit: ChildProcess | undefined;
let baseUrl: string;

beforeAll(async () => {
    if (!binary) return;
    const port = await reserveEphemeralPort();
    const smtpPort = await reserveEphemeralPort();
    baseUrl = `http://127.0.0.1:${port}`;
    mailpit = spawn(binary, ['--disable-version-check', '--listen', `127.0.0.1:${port}`,
        '--smtp', `127.0.0.1:${smtpPort}`, '--smtp-disable-rdns'], { stdio: 'ignore' });
    expect(await waitForHttpReady(port)).toBe(true);
});

afterAll(async () => {
    if (mailpit?.exitCode === null && mailpit.signalCode === null) {
        const exited = once(mailpit, 'exit');
        mailpit.kill();
        await exited;
    }
});

async function send(address: string, text: string) {
    const response = await fetch(`${baseUrl}/api/v1/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ From: { Email: 'signup@example.test' }, To: [{ Email: address }], Subject: 'Sign up', Text: text }),
    });
    expect(response.ok).toBe(true);
}

const testAddress = () => `qa-${randomUUID()}@example.test`;

it.skipIf(!binary)('delivers the newest exact-recipient code to two parallel reads and a fresh retry', async () => {
    const first = testAddress();
    const second = testAddress();
    const retry = testAddress();
    const read = (address: string, pattern?: string) =>
        readTestInboxCode({ baseUrl, address, pattern, signal: AbortSignal.timeout(8_000) });

    await send(first, 'Verification code: 123451');
    await send(first, 'Verification code: 123452');
    await send(`unrelated-${first}`, 'Verification code: 987651');
    const parallel = Promise.all([read(first), read(second, 'Sign in with ([A-Z]+)')]);
    await send(second, 'Sign in with MATCH');
    const parallelResults = await parallel;
    expect(parallelResults[0] === '123452' && parallelResults[1] === 'MATCH').toBe(true);

    const repeated = read(retry);
    await send(retry, 'Sign in: https://app.example.test/sign-in?token=abc');
    expect(await repeated === 'https://app.example.test/sign-in?token=abc').toBe(true);
});

it.skipIf(!binary)('settles when the caller cancels without a matching message', async () => {
    const controller = new AbortController();
    const read = readTestInboxCode({ baseUrl, address: testAddress(), signal: controller.signal });
    controller.abort();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
});

it.skipIf(!binary)('binds a fresh Action address and its mailbox code in parallel Workflows and an encrypted rerun', async () => {
    const addresses = new Set<string>();
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const exercise = async (mode: 'plain' | 'e2ee') => {
        const runId = randomUUID();
        const accountId = 'test-account';
        const rootRecordId = 'root';
        const expectedCode = randomUUID();
        const runDataKey = randomBytes(32);
        const crypto = mode === 'e2ee' ? { mode, runDataKey, randomBytes } as const : { mode } as const;
        const storage = createWorkflowRunStorageTestkit({ accountId, runId, machineId: workspace.machineId,
            origin: { kind: 'direct' }, acceptedEnvelope: 'accepted' });
        await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: 'checkpoint',
            rootInvocation: { id: rootRecordId, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                ...crypto, binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: rootRecordId,
                    sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                    blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId },
            })) } });
        const encryption = mode === 'e2ee'
            ? { witness: { mode, version: 1, contentKeyFingerprint: 'a'.repeat(64) }, runCrypto: { mode, runDataKey } } as const
            : { witness: { mode, version: 1, contentKeyFingerprint: null }, runCrypto: { mode } } as const;
        const store = await DurableWorkflowCoordinatorStore.load({ accountId, runId, parentAttempt: 0, rootRecordId,
            storage, revision: storage.run().revision, encryption,
            checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
                frontier: { nextBlockOrdinal: 0, paused: false } } });
        const observedCode: boolean[] = [];
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            observeActionExecution: async observation => {
                if (observation.actionId === TEST_INBOX_CODE_READ_ACTION_ID_V1) {
                    observedCode.push(JSON.stringify(observation.result).includes(expectedCode));
                }
            },
            // The Machine transport is the system boundary. The delivered message and HTTP/WS read are real.
            projectAction: async ({ input, context }) => {
                const { address, pattern } = TestInboxCodeReadInputV1Schema.parse(input);
                expect(addresses.has(address)).toBe(false);
                addresses.add(address);
                await send(address, `Code: ${expectedCode}`);
                return { code: await readTestInboxCode({ baseUrl, address, pattern, signal: context.signal ?? AbortSignal.timeout(8_000) }) };
            },
        });
        const coordinator = createTestWorkflowCoordinator({ store, rootInvocationRecordId: rootRecordId,
            resolveWorkspace: async () => ({ ok: true, workspace }),
            executeStep: async () => { throw new Error('Inbox Workflows must not start an Agent'); },
            action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation', bypassApprovals: true,
                serverId: 'home', serverIdentityId: 'home', actionCaller: { kind: 'host' } }),
                observeRun: async () => { throw new Error('Inbox Actions have no separate Run'); } },
        });
        const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'action', id: 'address', actionId: TEST_INBOX_ADDRESS_CREATE_ACTION_ID_V1, input: {} },
            { kind: 'action', id: 'read', actionId: TEST_INBOX_CODE_READ_ACTION_ID_V1, timeoutMs: 8_000, input: {
                projectService: { kind: 'literal', value: { serverId: 'home', workspaceId: 'test-project',
                    machineId: workspace.machineId, rootPath: workspace.directory, serviceId: 'mailpit' } },
                address: { kind: 'result', producer: { blockId: 'address', scope: { kind: 'current' } }, path: ['address'] },
                pattern: { kind: 'literal', value: 'Code: ([a-f0-9-]+)' },
            } },
            { kind: 'if', id: 'verify-code', when: { kind: 'compare', operator: 'neq',
                left: { kind: 'result', producer: { blockId: 'read', scope: { kind: 'current' } }, path: ['code'] },
                right: { kind: 'literal', value: expectedCode } },
                then: [{ kind: 'finish', id: 'wrong-code', outcome: 'no_work' }], otherwise: [] },
        ] };
        const outcome = await coordinator.run({ runId, definition, inputs: {}, executionTarget: { kind: 'session' },
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } });
        expect(outcome).toMatchObject({ state: 'succeeded' });
        expect(observedCode).toEqual([false]);
        expect(storage.rows().some(row => row.contentEnvelope.includes(expectedCode))).toBe(mode === 'plain');
    };
    await Promise.all([exercise('plain'), exercise('e2ee')]);
    await exercise('e2ee');
    expect(addresses.size).toBe(3);
}, 30_000);

it.each([
    ['test_inbox_service_missing', 'workflow_not_set_up'],
    ['test_inbox_service_unavailable', 'workflow_not_set_up'],
    ['test_inbox_invalid_pattern', 'workflow_not_set_up'],
    ['code_step_timeout', 'workflow_tests_failed'],
])('settles an authored inbox test when the Machine reports %s', async (code, reason) => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
    const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        // The remote Machine reply is the transport boundary; the coordinator owns Run settlement.
        projectAction: async () => {
            if (code === 'code_step_timeout') return new Promise<never>(() => {});
            return { ok: false, error: 'Mailpit', errorCode: code, details: { serviceId: 'project-service:mailpit' } };
        },
    });
    const coordinator = createTestWorkflowCoordinator({ store,
        resolveWorkspace: async () => ({ ok: true, workspace }),
        executeStep: async () => { throw new Error('Inbox Workflows must not start an Agent'); },
        action: { executor, buildContext: async () => ({ surface: 'cli', authority: 'account_automation',
            bypassApprovals: true, serverId: 'home', serverIdentityId: 'home', actionCaller: { kind: 'host' } }),
            observeRun: async () => { throw new Error('Inbox Actions have no separate Run'); } },
    });
    const definition: WorkflowDefinitionV1 = { version: 1, purpose: 'test', inputs: [], defaults: {}, blocks: [
        { kind: 'action', id: 'read', actionId: TEST_INBOX_CODE_READ_ACTION_ID_V1, timeoutMs: 200, input: {
            projectService: { kind: 'literal', value: { serverId: 'home', workspaceId: 'test-project',
                machineId: workspace.machineId, rootPath: workspace.directory, serviceId: 'project-service:mailpit' } },
            address: { kind: 'literal', value: testAddress() },
        } },
    ] };
    const outcome = await coordinator.run({ runId: randomUUID(), definition, inputs: {}, executionTarget: { kind: 'session' },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } });
    expect(store.list().find(row => row.blockId === 'read')).toMatchObject({ lifecycle: 'failed', reason: code });
    expect(outcome).toMatchObject({ state: 'failed', reason,
        ...(reason === 'workflow_not_set_up' ? { reasonMessage: 'Mailpit' } : {}) });
    expect(isWorkflowNotSetUpCodeV1(code)).toBe(reason === 'workflow_not_set_up');
});
