import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { expect } from '@playwright/test';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath.ts';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';
import { queryNeonFixture as sql } from './databaseWorkbenchNeonNativeSql.mjs';
import { withDisposableNeonProject } from './databaseWorkbenchNeonProject.mjs';

const config = databaseWorkbenchConfiguration({ 'neon-organization': { type: 'string' } });
const organization = config.values['neon-organization'];
assert.match(organization ?? '', /^org-[a-z0-9-]+$/u, 'Pass the disposable Neon fixture organization');
const report = (stage, evidence = {}) => console.log(JSON.stringify({ journey: 'neon-capture-retry', stage, ...evidence }));
const faultDirectory = testDir => join(testDir, 'capture-preference-fault');
const readMarker = 'SELECT label FROM public.dbw_capture_fixture WHERE id = 1';

async function prepareColdWorktree(testDir, admin) {
    const password = randomBytes(24).toString('hex');
    sql(admin, `CREATE TABLE public.dbw_capture_fixture (id integer PRIMARY KEY, label text NOT NULL);
        INSERT INTO public.dbw_capture_fixture VALUES (1, 'neon-capture-fixture');
        CREATE ROLE dbw_capture_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}';
        GRANT USAGE ON SCHEMA public TO dbw_capture_reader;
        GRANT SELECT ON public.dbw_capture_fixture TO dbw_capture_reader;
        ALTER ROLE dbw_capture_reader SET default_transaction_read_only = on;`);
    const reader = new URL(admin);
    reader.username = 'dbw_capture_reader';
    reader.password = password;
    assert.equal(sql(reader, readMarker), 'neon-capture-fixture');

    const root = join(testDir, 'worktree');
    await mkdir(join(root, '.happier'), { recursive: true, mode: 0o700 });
    execFileSync('git', ['init', '-q', root]);
    await writeFile(join(root, '.env'), 'DATABASE_URL=' + reader.href + '\n', { flag: 'wx', mode: 0o600 });
    await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({
        version: 1, environmentVariables: [{ name: 'DATABASE_URL', kind: 'config' }],
    }), { flag: 'wx', mode: 0o600 });
    return root;
}

async function replay(resources, admin) {
    const root = await prepareColdWorktree(resources.testDir, admin);
    const input = {
        serverId: resources.homeId, machineId: resources.signed.machineId,
        source: { kind: 'folder', path: root }, materialization: { kind: 'attach' },
    };
    const project = OpenProjectResultV1Schema.parse(await resources.reviewed('projects.open',
        resources.action('projects.open', input, { change: true, wait: true }),
        args => args != null && Object.entries(input).every(([key, value]) => isDeepStrictEqual(args[key], value))));
    assert(project.kind === 'opened' && project.facts);
    const target = DatabaseWorktreeTargetV1Schema.parse({
        kind: 'worktree', accountId: resources.accountId, installationId: resources.installationId,
        projectKey: project.facts.projectKey, workspace: project.workspace,
        source: { kind: 'env_file', path: '.env', variable: 'DATABASE_URL' },
    });
    const path = buildPluginAppPageRoutePath({ pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID,
        subPath: encodeWorkbenchPageSubPath(target, { mode: 'insights' }) });
    const directory = faultDirectory(resources.testDir);
    const unavailable = join(directory, 'unavailable');
    const evidence = async () => {
        const lines = (await readFile(join(directory, 'receipt'), 'utf8')).trim().split('\n');
        return {
            installed: lines.filter(line => line === 'installed').length,
            failed: lines.filter(line => line === '503').length,
            forwarded: lines.filter(line => line === 'forwarded').length,
        };
    };
    assert.deepEqual(await evidence(), { installed: 1, failed: 0, forwarded: 0 });

    await resources.browserStep(async (page, open) => {
        await restoreDatabaseWorkbenchBrowserAccount({ fixture: resources, page, open });
        const insights = page.getByTestId('database.insights.header');
        const queries = page.getByRole('tab', { name: 'Queries', exact: true });
        const off = page.getByText('Capture is off', { exact: true });
        const retry = page.getByRole('button', { name: 'Try again', exact: true });
        const configure = page.getByRole('button', { name: 'Turn on capture', exact: true });
        await open(path, {}, () => insights.waitFor());
        await queries.waitFor();
        await writeFile(unavailable, '', { flag: 'wx', mode: 0o600 });
        let failed = false;
        try {
            await queries.click();
            await expect(retry).toBeVisible();
            await expect(off).toHaveCount(0);
            await expect(configure).toHaveCount(0);
            assert.deepEqual(await evidence(), { installed: 1, failed: 1, forwarded: 0 });
            report('capture-preference-unavailable', { status: 503, forwarded: 0 });
        } catch (error) {
            failed = true;
            throw error;
        } finally {
            await unlink(unavailable).catch(error => {
                if (!failed) throw error;
                console.error('Could not disarm the disposable Capture transport fault');
            });
        }
        await retry.click();
        await expect(off).toBeVisible();
        await expect(configure).toBeVisible();
        assert.deepEqual(await evidence(), { installed: 1, failed: 1, forwarded: 1 });
        report('capture-preference-recovered', { forwarded: 1, capture: 'off' });
    }, { restoreAccount: true });
}

if (config.values['check-config']) report('configuration-ok');
else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const token = Buffer.concat(chunks).toString('utf8').trim();
    assert(token, 'Provide the disposable Neon fixture token on stdin');
    await withDisposableNeonProject(organization, token, ({ admin }) => withDatabaseWorkbenchAccount(
        config, resources => replay(resources, admin), {
            async prepareDaemonEnv(testDir) {
                const directory = faultDirectory(testDir);
                await mkdir(directory, { mode: 0o700 });
                await writeFile(join(directory, 'owned'), '', { flag: 'wx', mode: 0o600 });
                const preload = new URL('./databaseWorkbenchCapturePreferenceFault.mjs', import.meta.url);
                return {
                    HAPPIER_DBW_CAPTURE_FAULT_DIR: directory,
                    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + preload.href].filter(Boolean).join(' '),
                };
            },
        }));
    if (!process.exitCode) report('pass');
}
