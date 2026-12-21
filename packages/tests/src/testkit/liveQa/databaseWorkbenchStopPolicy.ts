import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
    DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DatabaseTargetsConnectInputV1Schema,
    type DatabaseActionIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseDescriptorV1Schema } from '@happier-dev/plugin-sdk/database';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { decodeStoredCredentials } from '../../../../../apps/cli/src/persistence';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';
import type { TestAuth } from '../auth';
import { buildTestAccountCliAuthCredentials } from '../cliAuth';
import { assertDatabaseWorkbenchStopPolicy, assertStandaloneMcpStatement } from '../databaseWorkbenchCallers';
import type { CliTestLaunchSpec } from '../process/cliLaunchSpec';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor';

export async function replayStandaloneMcpDatabase(fixture: {
    journey: 'standalone-mcp-stop' | 'standalone-mcp-statement';
    homeUrl: string; serverId: string; machineId: string; accountId: string;
    auth: TestAuth; testDir: string; installationId: string; launchSpec: CliTestLaunchSpec;
    reviewed: (id: ActionId | DatabaseActionIdV1, input: object, addressed?: boolean, wait?: boolean) => Promise<unknown>;
    executeAsPerson: (id: ActionId, input: unknown) => Promise<ActionExecuteResult>;
    cli: (label: string, args: string[], stdin?: string) => Promise<unknown>;
    mounted: (exercise: (page: Page, open: (path: string) => Promise<void>) => Promise<void>) => Promise<void>;
    report: (step: string, fields?: object) => void;
}) {
    const { journey, auth, homeUrl, serverId, machineId, accountId, testDir, installationId, launchSpec, reviewed, report } = fixture;
    const credentials = decodeStoredCredentials(buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' }));
    assert(credentials, 'Expected signed Account credentials');
    const address = { serverId, machineId };
    const root = join(testDir, 'project');
    await mkdir(root, { recursive: true });
    const project = OpenProjectResultV1Schema.parse(await reviewed('projects.open', {
        ...address, source: { kind: 'folder', path: root }, materialization: { kind: 'attach' },
    }));
    assert(project.kind === 'opened' && project.facts?.projectKey);
    const postgres = await startDatabaseWorkbenchPostgres();
    let failed = false;
    try {
        const label = 'Standalone MCP Workbench fixture';
        const secretPolicy = { actionId: 'secrets.create', audience: 'cli', mode: 'allowed' } as const;
        assert.partialDeepStrictEqual(ActionPolicyOutputSchemas['actions.policy.set'].parse(
            await reviewed('actions.policy.set', secretPolicy, false)), secretPolicy);
        const secret = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
            await fixture.cli('create-statement-secret', ['secrets', 'create', label, '--kind', 'other', '--server-id', serverId],
                postgres.selectedDatabaseUrl + '\n'));
        const descriptor = DatabaseDescriptorV1Schema.parse(await reviewed(DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
            DatabaseTargetsConnectInputV1Schema.parse({
                scope: { kind: 'worktree', accountId, installationId, projectKey: project.facts.projectKey,
                    workspace: project.workspace },
                savedSecretRef: secret.secretRef, label,
            })));
        assert(descriptor.target.kind === 'connection');
        assert.equal(descriptor.target.ownerAccountId, accountId);
        assert.deepEqual({ ...descriptor.placement }, { ...address, accountId, installationId });
        const recovery = { sql: 'SELECT target FROM sentinel WHERE id = 1', value: 'dbw_selected' };
        const statement = {
            testDir, launchSpec,
            home: { actionServerApiUrl: homeUrl, serverId }, owner: { auth, credentials }, address,
            target: descriptor.target, executeAsPerson: fixture.executeAsPerson, recovery,
        };
        if (journey === 'standalone-mcp-statement') {
            await assertStandaloneMcpStatement(statement);
            report('standalone-mcp-statement-passed');
            return;
        }

        await fixture.mounted(async (page, open) => {
            await open(`/plugins/${DATABASE_PLUGIN_ID_V1}/${WORKBENCH_PAGE_VIEW_ID}/${encodeWorkbenchPageSubPath(descriptor)}`);
            await page.getByRole('button', { name: 'Console', exact: true }).click();
            await assertDatabaseWorkbenchStopPolicy({
                ...statement, sql: query => postgres.sql('dbw_selected', query),
                async setPolicy(mode) {
                    const target = { actionId: ACTION_OPERATION_CANCEL_ACTION_ID_V1, audience: 'mcp' } as const;
                    const policy = { ...target, mode };
                    assert.partialDeepStrictEqual(ActionPolicyOutputSchemas['actions.policy.set'].parse(
                        await reviewed('actions.policy.set', policy, false)), policy);
                    assert.partialDeepStrictEqual(ActionPolicyOutputSchemas['actions.policy.get'].parse(
                        await reviewed('actions.policy.get', target, false)), policy);
                },
            });
            await focusMonacoEditor(page.locator('body'));
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText(recovery.sql);
            await page.getByRole('button', { name: 'Run', exact: true }).click();
            await page.getByTestId('database-result').getByText(recovery.value, { exact: true }).waitFor();
        });
        report('standalone-mcp-stop-passed', { policies: ['ask_first', 'off', 'default'] });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try {
            await postgres.stop();
        } catch (error) {
            report('postgres-retired', { retired: false });
            if (!failed) throw error;
        }
    }
}
