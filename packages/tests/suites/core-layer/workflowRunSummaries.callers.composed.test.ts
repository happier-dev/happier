import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFailed } from 'vitest';

import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, AccountApiTokensCreateActionOutputV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import {
    WorkflowDefinitionCreateRequestV1Schema, WorkflowDefinitionCreateResultV1Schema,
    WorkflowRunSourceSummariesResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunWaitResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { connect } from '../../../sdk/src/index';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { connectRemoteMcpClient, createRemoteMcpOutputRedaction, type RemoteBridgeConfig } from '../../../../apps/cli/src/mcp/bridges/connectRemoteMcpClient';
import { readJson, requestJson, withEncryptedMint, withExternalPatMcpClient } from '../../src/testkit/databaseWorkbenchCallers';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { waitFor } from '../../src/testkit/timing';

it('reads a settled Workflow Run summary over CLI, external MCP, SDK and HTTP after its Machine goes offline', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-workflow-summary-'));
    let home: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
    let stage = 'starting Home';
    onTestFailed(() => { console.error(`Workflow summary fixture stage: ${stage}`); });
    try {
        home = await startProjectDaemonFixture({
            testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
            serverEnv: {
                NODE_ENV: process.env.NODE_ENV, HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            },
        });
        const { actionServerApiUrl: endpoint, sourceOptions } = home;
        stage = 'saving the Workflow';
        const account = await home.createAccount('workflow-summary-owner');
        const definitionId = randomUUID();
        const definition = WorkflowDefinitionCreateRequestV1Schema.parse({
            definitionId,
            metadata: { title: 'Workflow summary fixture' },
            definition: {
                version: 1,
                blocks: [{
                    kind: 'action', id: 'list-machines', actionId: 'machines.list', input: {},
                }],
            },
        });
        const created = await account.executeAsPerson('workflow.definition.create', definition);
        if (!created.ok) throw new Error(`Fixture Workflow creation failed (${created.errorCode})`);
        const saved = WorkflowDefinitionCreateResultV1Schema.parse(created.result);
        expect(saved.definitionId).toBe(definitionId);
        stage = 'enrolling the Machine';
        const machine = await home.enrollDaemon(account);
        const { machineId } = machine.target;
        const paired = await account.actionsFromEnrolledCli(machine);
        stage = 'starting the saved Workflow Run';
        const started = await paired.execute('workflow.run.start', {
            runId: randomUUID(), source: { kind: 'saved', definitionId, revision: saved.revision },
            executionTarget: { kind: 'detached_run' },
        }, { externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } } });
        if (!started.ok) throw new Error(`Fixture Workflow start failed (${started.errorCode})`);
        const { run } = WorkflowRunStartResultV1Schema.parse(started.result);
        stage = `waiting for Run ${run.id} to settle`;
        const completed = await paired.execute('workflow.run.wait', { runId: run.id, conditions: ['terminal', 'attention'] });
        if (!completed.ok) throw new Error(`Fixture Workflow wait failed (${completed.errorCode})`);
        expect(WorkflowRunWaitResultV1Schema.parse(completed.result)).toMatchObject({
            observation: 'terminal', run: { id: run.id, state: 'succeeded' },
        });

        stage = `taking Machine ${machineId} offline after Run ${run.id} settled`;
        await machine.daemon.stop();
        await waitFor(async () => {
            const machines = await account.execute('machines.list', { refresh: true });
            expect(machines).toMatchObject({ ok: true, result: { items: [{ id: machineId, active: false }] } });
            return true;
        }, { context: 'the Home reports the enrolled Machine offline' });

        const input = { sourceArtifactIds: [definitionId], recent: 3 };
        const expected = WorkflowRunSourceSummariesResultV1Schema.parse(await readJson(endpoint, account.auth.token, WORKFLOW_RUN_STORAGE_HTTP_PATH, {
            operation: 'summaries', request: input, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        }));
        const settledRun = { runId: run.id, state: 'succeeded' };
        expect(expected).toMatchObject({
            summaries: [{ sourceArtifactId: definitionId, lastRun: settledRun, recent: [settledRun] }],
            remainingSourceArtifactIds: [],
        });

        stage = `reading settled Run ${run.id} through the Action surfaces`;
        const actionId = 'workflow.run.summaries';
        await expect.soft(account.execute(actionId, input), 'signed CLI without a Machine target').resolves.toEqual({
            ok: true, result: expected,
        });
        const accountId = readAccountIdFromToken(account.auth.token);
        if (!accountId) throw new Error('Missing fixture Account ID');
        const tokenId = randomUUID();
        const label = await prepareCliPrivateLabel({
            endpoint,
            token: account.auth.token,
            accountId,
            accountMode: 'e2ee',
            readXWingPublicKey: () => readOwnAccountXWingPublicKey(account.credentials),
            recipientCensusPath: PRIVATE_LABEL_RECIPIENT_CENSUS_PATH,
            binding: { entity: 'account_api_token', field: 'label', id: tokenId },
            value: 'Workflow summary reader',
        });
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } };
        const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
            endpoint, account.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, grant },
        ));
        const http = await requestJson(endpoint, token, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + actionId, {
            v: 1, requestId: randomUUID(), input,
        });
        expect(http, 'external HTTP with summary-only grant').toMatchObject({
            status: 200, data: { execution: { ok: true, result: expected } },
        });
        const hosted: RemoteBridgeConfig = {
            transport: 'http', url: new URL('/mcp', endpoint).href,
            headers: { authorization: `Bearer ${token}` }, redactionValues: [token],
        };
        const redaction = createRemoteMcpOutputRedaction(hosted);
        try {
            const client = await connectRemoteMcpClient(hosted, redaction);
            try {
                const call = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input } });
                expect.soft(parseMcpActionExecuteResult(call), 'hosted MCP with summary-only grant').toEqual({ ok: true, result: expected });
                const machineId = randomUUID();
                const addressed = parseMcpActionExecuteResult(await client.callTool({
                    name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input, machineId },
                }));
                if (addressed.ok) throw new Error('An addressed summary silently ran on the Home');
                expect.soft(parseMcpActionExecuteResult(await client.callTool({
                    name: 'workflow_run_summaries', arguments: { ...input, machineId },
                })), 'named tool preserves an explicit Machine').toMatchObject({ ok: false, errorCode: addressed.errorCode });
            } finally {
                await client.close();
            }
        } finally {
            redaction.close();
        }
        await withExternalPatMcpClient({ testDir, endpoint, sourceOptions, token }, async client => {
            const call = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input } });
            expect.soft(parseMcpActionExecuteResult(call), 'external MCP with summary-only grant').toEqual({ ok: true, result: expected });
        });

        await withEncryptedMint(home, account, async ({ tokenId, label, access, formatCredential }) => {
            const { token } = AccountApiTokensCreateActionOutputV1Schema.parse(await readJson(
                endpoint, account.auth.token, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId, label, encryption: { access } },
            ));
            const sdk = connect({ endpoint, token: formatCredential(token) });
            try {
                await expect.soft(sdk.actions.workflow.run.summaries(input), 'generated SDK with encrypted credential').resolves.toEqual(expected);
            } finally {
                await sdk.close();
            }
        });
    } finally {
        try { await home?.stop(); } finally { await rm(testDir, { recursive: true, force: true }); }
    }
}, 1_200_000);
