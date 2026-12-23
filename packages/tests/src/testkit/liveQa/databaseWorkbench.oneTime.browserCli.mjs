import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DATABASE_ROWS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { readDaemonState } from '../daemon/daemon.ts';
import { startSessionMcpAgent } from '../sessionMcpAgent.ts';
import { waitFor } from '../timing.ts';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { decodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { isOneTimeConnectionTarget } from '../../../../plugins/database-workbench/src/targetIdentity.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { fillSecretField } from '../uiE2e/fillSecretField.ts';

const run = promisify(execFile);
const tableName = 'dbw_p1p2_once';
const config = databaseWorkbenchConfiguration({ journey: { type: 'string' } });
const journey = config.values.journey;
assert(['r1', 'r1-write', 'r3'].includes(journey), 'Select --journey=r1, --journey=r1-write, or --journey=r3');
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
const report = step => console.log(JSON.stringify({ step }));

async function replay(resources) {
    const { accountId, home, homeId, signed, testDir, action, reviewed, browserStep, env } = resources;
    const workspace = join(testDir, 'project');
    await mkdir(workspace);
    const openProject = { serverId: homeId, machineId: signed.machineId, source: { kind: 'folder', path: workspace },
        materialization: { kind: 'attach' } };
    const opened = OpenProjectResultV1Schema.parse(await reviewed('projects.open',
        action('projects.open', openProject, { change: true }).then(unwrap), args => args?.machineId === signed.machineId));
    assert.equal(opened.kind, 'opened');
    const projectPath = '/projects/' + encodeURIComponent(opened.workspace.workspaceId) + '/services';
    const password = randomUUID();
    const name = 'dbw-one-time-' + randomUUID();
    const { stdout } = await run('docker', ['run', '--detach', '--rm', '--name', name, '-p', '127.0.0.1::5432',
        '-e', 'POSTGRES_USER=dbw', '-e', 'POSTGRES_DB=dbw', '-e', 'POSTGRES_PASSWORD', 'postgres:17'],
    { env: { ...process.env, POSTGRES_PASSWORD: password } });
    const container = stdout.trim();
    assert.match(container, /^[a-f0-9]{64}$/u);
    const psql = async sql => (await run('docker', ['exec', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
        '-U', 'dbw', '-d', 'dbw', '-c', sql])).stdout.trim();
    let failed = false;
    try {
        await waitFor(async () => await psql('SELECT 1').catch(() => '') === '1',
            { timeoutMs: 45000, context: 'disposable PostgreSQL accepts a native query' });
        await psql(`CREATE TABLE ${tableName} (id int PRIMARY KEY, note text); INSERT INTO ${tableName} VALUES (1, 'before'), (2, 'neighbor');`);
        const address = (await run('docker', ['port', container, '5432/tcp'])).stdout.trim();
        assert.match(address, /^127\.0\.0\.1:[0-9]+$/u);
        const databaseUrl = 'postgresql://dbw:' + password + '@' + address + '/dbw';
        const executeAsPerson = async (id, input) => ({ ok: true,
            result: unwrap(await action(id, input, { onMachine: false, change: true })) });
        await browserStep(async (page, open) => {
            const id = name => page.getByTestId(name).filter({ visible: true }).last();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const connect = id('database.panel.connect');
            const availabilityUnknown = id('project-services-page-availability-unknown');
            const routeReady = () => connect.or(availabilityUnknown).first().waitFor();
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile', { timeout: 420_000 }),
                open(projectPath, {}, routeReady),
            ]);
            assert.equal((await profile.json()).id, accountId);
            report('signed browser Profile confirmed on exact Home');
            const replaceSql = async (statement) => {
                await focusMonacoEditor(page.locator('body'));
                await page.keyboard.press('ControlOrMeta+a');
                await page.keyboard.insertText(statement);
            };
            let step = 'R1 connect once and browse native row';
            if (await availabilityUnknown.isVisible() && !await connect.isVisible()) {
                await availabilityUnknown.getByRole('button', { name: 'Check again', exact: true }).click();
            }
            try {
                await connect.click();
                await id('database-connect-source:once').click();
            } catch (error) {
                console.log(JSON.stringify({ step: 'Dev servers readiness', visibleTestIds: await page
                    .locator('[data-testid^="project-services-page"]:visible')
                    .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid'))) }));
                throw error;
            }
            await fillSecretField(page.getByLabel('Connection string', { exact: true }), databaseUrl, 'the connection string');
            await button('Connect once').click();
            const table = () => page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('dbw_p1p2_once', { exact: true });
            const data = id('database-data');
            await table().click();
            await data.getByText('before', { exact: true }).waitFor();
            const select = 'SELECT note FROM public.dbw_p1p2_once WHERE id=1';
            if (journey === 'r3') {
                step = 'R3 stale draft refuses Apply and disables retry';
                const edit = async text => {
                    const input = page.getByRole('textbox', { name: 'note', exact: true }).filter({ visible: true }).last();
                    await input.fill(text);
                    await input.press('Enter');
                };
                await data.getByText('before', { exact: true }).click();
                await edit('stale-review');
                await data.getByText('neighbor', { exact: true }).click();
                await edit('neighbor-edit');
                await psql("UPDATE public.dbw_p1p2_once SET note='from-other-writer' WHERE id=1");
                await button('Review').click();
                const apply = button('Apply 2 changes');
                const conflict = page.getByTestId('database-workbench-review-row').filter({ hasText: /someone changed a row after you loaded it/i });
                const approval = page.getByRole('dialog', { name: 'Apply these database changes?', exact: true });
                const approve = approval.getByTestId('actions.confirmation-review.decision-approve')
                    .or(approval.getByTestId('app-shell-confirmation-confirm')).or(approval.getByTestId('web-modal-confirm')).filter({ visible: true }).first();
                await apply.click();
                try {
                    await conflict.or(approve).first().waitFor();
                    if (await approve.isVisible()) {
                        assert.equal(await psql(select), 'from-other-writer');
                        assert.equal(await psql('SELECT note FROM public.dbw_p1p2_once WHERE id=2'), 'neighbor');
                        await approve.click();
                    }
                    await conflict.waitFor();
                } catch (error) {
                    const rows = page.getByTestId('database-workbench-review-row');
                    console.log(JSON.stringify({ step, reviewRows: await rows.count(), applyDisabled: await apply.isDisabled().catch(() => null),
                        nativeOriginalProtected: await psql(select) === 'from-other-writer',
                        nativeNeighborUnchanged: await psql('SELECT note FROM public.dbw_p1p2_once WHERE id=2') === 'neighbor',
                        confirms: await page.getByRole('dialog').getByTestId('actions.confirmation-review.decision-approve').count(),
                        reload: await rows.getByRole('button', { name: 'Reload', exact: true }).count() }));
                    throw error;
                }
                assert.equal(await psql(select), 'from-other-writer');
                assert.equal(await apply.isDisabled(), true);
                assert.equal(await psql('SELECT note FROM public.dbw_p1p2_once WHERE id=2'), 'neighbor');
                report(step);
                await conflict.getByRole('button', { name: /^Take back / }).click();
                step = 'R3 resolves the conflict and applies the retained change';
                const retry = button('Apply 1 change');
                assert.equal(await retry.isEnabled(), true);
                await retry.click();
                await waitFor(async () => {
                    if (await approve.isVisible()) await approve.click();
                    return await psql('SELECT note FROM public.dbw_p1p2_once WHERE id=2') === 'neighbor-edit';
                }, { timeoutMs: 20000, context: 'nonconflicting row after Take back' });
                assert.equal(await psql(select), 'from-other-writer');
                report(step);
                return;
            }
            const disposableRoute = page.url();
            await button('Console').click();
            if (journey === 'r1') {
                report(step);
                await replaceSql('SELECT note FROM public.dbw_p1p2_once WHERE id = 1');
                await button('Run').click();
                await id('database-result').getByText('before', { exact: true }).waitFor();
                report('R1 read through SQL Console');
            }

            step = 'R1 approve a Console write against the same one-time connection';
            await page.getByRole('radio', { name: 'Write', exact: true }).click();
            await replaceSql("UPDATE public.dbw_p1p2_once SET note='person-write' WHERE id=1");
            await button('Run').click();
            const approval = page.getByRole('dialog', { name: 'Run these database changes?', exact: true });
            await approval.waitFor();
            assert.equal(await psql(select), 'before');
            const challenge = approval.getByTestId('actions.confirmation-review.typed-confirmation');
            if (await challenge.isVisible()) {
                const instruction = await challenge.getAttribute('aria-label');
                assert(instruction);
                await challenge.fill(instruction);
            }
            const approve = approval.getByTestId('actions.confirmation-review.decision-approve')
                .or(approval.getByTestId('app-shell-confirmation-confirm')).or(approval.getByTestId('web-modal-confirm'));
            await approve.filter({ visible: true }).first().click();
            await waitFor(async () => await psql(select) === 'person-write', { timeoutMs: 20000, context: 'native marker after Console approval' });
            await approval.waitFor({ state: 'hidden' });
            report(step);
            if (journey === 'r1-write') return;

            step = 'R1 running Agent Session refuses the open one-time target';
            const route = new URL(disposableRoute);
            const selector = [route.pathname, ...route.searchParams.values()]
                .map(value => decodeURIComponent(value).match(/(?:^|\/)target\/[A-Za-z0-9_-]+/)?.[0])
                .find(Boolean);
            assert(selector);
            const target = decodeWorkbenchSubPath(selector).target;
            assert(target && isOneTimeConnectionTarget(target));
            assert.equal(target.ownerAccountId, accountId);
            const policy = { actionId: DATABASE_ROWS_READ_ACTION_ID_V1, audience: 'agent', mode: 'allowed' };
            const applied = await reviewed('actions.policy.set', action('actions.policy.set', policy, { onMachine: false, change: true }).then(unwrap),
                args => args?.actionId === policy.actionId && args?.audience === policy.audience && args?.mode === policy.mode);
            assert.equal(applied.actionId, policy.actionId);
            assert.equal(applied.audience, policy.audience);
            assert.equal(applied.mode, policy.mode);
            const daemonState = await readDaemonState(env.HAPPIER_HOME_DIR);
            assert(daemonState?.httpPort && daemonState.controlToken);
            const agent = await startSessionMcpAgent({ testDir, directory: workspace, daemonState, executeAsPerson });
            let agentFailed = false;
            try {
                const refused = await agent.execute(DATABASE_ROWS_READ_ACTION_ID_V1, { operation: 'rows.read', target,
                    relation: { schema: 'public', name: tableName }, columns: ['note'], order: [], page: { rows: 1 } });
                assert.equal(refused.ok, false);
                assert.equal(refused.errorCode, 'database_target_unavailable');
                report(step);
            } catch (error) {
                agentFailed = true;
                throw error;
            } finally {
                try { assert((await agent.stop()).ok); } catch (error) {
                    if (!agentFailed) throw error;
                    console.error('Agent teardown needs Account cleanup');
                }
            }
            await open(projectPath);
            await page.goto(disposableRoute, { waitUntil: 'domcontentloaded' });
            await page.getByText('The database isn’t answering', { exact: true }).waitFor();
            assert.equal(await data.isVisible(), false);
            report('R1 reopen requires a fresh connection');
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        try { await run('docker', ['stop', container]); } catch (error) {
            if (!failed) throw error;
            console.error('Disposable PostgreSQL cleanup failed for %s', container);
        }
    }
}

if (config.values['check-config']) report('config parsed');
else await withDatabaseWorkbenchAccount(config, replay);
