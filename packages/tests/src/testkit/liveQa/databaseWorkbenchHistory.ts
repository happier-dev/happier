import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';

import { DatabaseWorktreeTargetV1Schema, type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { OpenProjectResultV1Schema, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';

import { buildPluginAppPageRoutePath } from '../../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath';
import { encodeWorkbenchSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';
import { EXTENDED_DB_OWNER_LABEL, extendedDbOwnerToken } from '../../../scripts/extended-db-docker.ownership.mjs';
import { parseDockerPortLine, sanitizeDockerEnv } from '../../../scripts/extended-db-docker.plan.mjs';
import { startDatabaseWorkbenchPostgres } from '../process/databaseWorkbenchPostgres';
import { waitFor } from '../timing';
import { assertHistoryMarker, replayWorkbenchHistory } from './databaseWorkbenchHistoryReplay';

const run = promisify(execFile);
const standalonePrimarySql = 'SELECT label FROM invoices WHERE id = 1';
const standaloneDraftSql = 'SELECT label FROM invoices WHERE id = 2';

export async function replayHistory(fixture: {
    serverId: string; machineId: string; accountId: string; installationId: string; testDir: string;
    engine: 'postgres' | 'mysql' | 'sqlite'; recoveryOnly?: boolean;
    action: (id: typeof DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: unknown) => Promise<unknown>;
    openProject: (input: OpenProjectInputV1) => Promise<unknown>;
    browserStep: (exercise: (page: Page, open: (path: string) => Promise<unknown>) => Promise<void>) => Promise<void>;
    report: (step: string, fields?: object) => void;
}) {
    const { serverId, machineId, accountId, installationId, testDir, engine, recoveryOnly = false, action, openProject, browserStep, report } = fixture;
    const key = randomUUID();
    const primary = `${key}-primary`;
    const adjacent = `${key}-adjacent`;
    const seed = `CREATE TABLE invoices (id integer PRIMARY KEY, label varchar(100) NOT NULL);
        INSERT INTO invoices VALUES (1, '${primary}'), (2, '${adjacent}');`;
    const workspace = join(testDir, 'worktree');
    await mkdir(workspace, { mode: 0o700 });
    let cleanup: (() => Promise<unknown>) | undefined;
    let failed = false;
    try {
        let source: DatabaseWorktreeTargetV1['source'];
        if (engine === 'sqlite') {
            const path = join(workspace, 'history.sqlite');
            const sqlite = new DatabaseSync(path);
            try { sqlite.exec(seed); } finally { sqlite.close(); }
            source = { kind: 'sqlite_file', path };
        } else if (engine === 'postgres') {
            const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
            cleanup = postgres.stop;
            await postgres.sql('dbw_selected', seed);
            const variable = 'DATABASE_URL';
            await writeFile(join(workspace, '.env.local'), `${variable}=${postgres.selectedDatabaseUrl}\n`, { mode: 0o600 });
            source = { kind: 'env_file', path: '.env.local', variable };
        } else {
            const password = randomBytes(18).toString('hex');
            const container = `dbw-history-${key}`;
            const envFile = join(testDir, 'mysql.env');
            await writeFile(envFile, `MYSQL_USER=dbw\nMYSQL_DATABASE=dbwqa\nMYSQL_PASSWORD=${password}\nMYSQL_ROOT_PASSWORD=${randomBytes(18).toString('hex')}\n`, { mode: 0o600 });
            const dockerEnv = sanitizeDockerEnv(process.env);
            const docker = (args: string[]) => run('docker', args, { env: dockerEnv });
            const { stdout: started } = await docker(['run', '--pull=never', '--rm', '--memory=1g', '--cpus=2', '-d', '--name', container,
                '--label', `${EXTENDED_DB_OWNER_LABEL}=${extendedDbOwnerToken()}`,
                '--env-file', envFile, '-p', '127.0.0.1::3306', 'mysql:8.4']);
            const containerId = started.trim();
            cleanup = () => docker(['stop', containerId]);
            const mysql = (sql: string) => docker(['exec', containerId, 'sh', '-c',
                'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h127.0.0.1 -udbw dbwqa -Ns -e "$1"', 'mysql', sql]);
            await waitFor(async () => {
                await mysql('SELECT 1');
                return true;
            }, { context: 'disposable MySQL accepts logins', timeoutMs: 120_000, intervalMs: 250 });
            await mysql(seed);
            const { stdout } = await docker(['port', containerId, '3306/tcp']);
            const { host, port } = parseDockerPortLine(stdout);
            assert.equal(host, '127.0.0.1');
            const variable = 'MYSQL_QA_URL';
            await writeFile(join(workspace, '.env.local'), `${variable}=mysql://dbw:${password}@${host}:${port}/dbwqa\n`, { mode: 0o600 });
            source = { kind: 'env_file', path: '.env.local', variable };
        }
        if (source.kind === 'env_file') {
            await mkdir(join(workspace, '.happier'));
            await writeFile(join(workspace, '.happier/project.json'), JSON.stringify({ version: 1,
                environmentVariables: [{ name: source.variable, kind: 'config', required: false }],
            }));
        }
        const project = OpenProjectResultV1Schema.parse(await openProject({
            serverId, machineId, source: { kind: 'folder', path: workspace }, materialization: { kind: 'attach' },
        }));
        assert(project.kind === 'opened');
        const target = DatabaseWorktreeTargetV1Schema.parse({ kind: 'worktree', accountId, installationId,
            projectKey: project.facts?.projectKey ?? project.workspace.workspaceId, workspace: project.workspace, source });
        const signed = await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', mode: 'read', target, statement: { sql: standalonePrimarySql, parameters: [] },
        });
        assertHistoryMarker(signed, primary);
        report('history-signed-control', { engine });
        const route = buildPluginAppPageRoutePath({ pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID,
            machine: { serverId, machineId, installationId }, subPath: encodeWorkbenchSubPath({ mode: 'console' }, target) });
        await browserStep(async (page, open) => {
            await open(route);
            await replayWorkbenchHistory(page, { primarySql: standalonePrimarySql, draftSql: standaloneDraftSql, primary, adjacent, recoveryOnly });
        });
        report(recoveryOnly ? 'history-successful-entry-recovery' : 'history-error-recall-clear-reopen', { engine, status: 'passed' });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (cleanup) {
            try { await cleanup(); } catch (error) {
                report('history-fixture-cleanup-failed', { engine });
                if (!failed) throw error;
            }
        }
    }
}
