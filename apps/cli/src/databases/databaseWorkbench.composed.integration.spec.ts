import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { registerHooks } from 'node:module';
import { delimiter, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { act } from 'react';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture,
    type PluginUiTestkitOpenSurfaceInput } from '@happier-dev/plugin-sdk/testing';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { LocalServiceLauncherSnapshotV1Schema,
    DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema, DatabaseRowsReadInputV1Schema, DatabaseRelationStructureInputV1Schema, DatabaseTargetsListInputV1Schema, DatabaseTargetsListResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { DATABASE_PLUGIN_ID_V1, DATABASE_TARGETS_CONNECT_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1,
    DATABASE_ROWS_READ_ACTION_ID_V1, DATABASE_STRUCTURE_READ_ACTION_ID_V1,
    databaseActionLocalIdV1, type DatabaseActionIdV1 } from '../../../../packages/database-protocol/src/actionIdsDatabaseV1';
import { DatabaseTargetsConnectInputV1Schema } from '../../../../packages/database-protocol/src/databaseTargetActions';
import { installDatabaseWorkbenchPluginFixture, prepareDatabaseWorkbenchPostgresService,
    startDatabaseWorkbenchFixture } from '../../../../packages/tests/src/testkit/databaseWorkbench';
import { ensureManagedJavaScriptRuntimeCommand } from '../../../../packages/cli-common/src/agents/managedJavaScriptRuntime';
import { MANAGED_TOOLS_ROOT_ENV_KEY } from '../../../../packages/cli-common/src/firstPartyRuntime/installLayoutContract';
import { repoRootDir } from '../../../../packages/tests/src/testkit/paths';
import '../../../../packages/tests/src/testkit/vitest/setupNodeFetchCancellation';
import '../../../ui/sources/dev/artifactCacheVitestSetup';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { renderSurface as renderDatabasesPanel } from '../../../../packages/plugins/database-workbench/src/ui/surface/DatabasesPanel';
import { readPluginAppPageLocation } from '../../../ui/sources/components/plugins/pages/pluginPageRoute';
import { decodeWorkbenchSubPath } from '../../../../packages/plugins/database-workbench/src/ui/surface/subPath';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../packages/plugins/database-workbench/src/ui/surface/views';

// Load the Home fixtures with Node's SSR resolver and give Workbench a real DOM
// before its web renderer imports. The jsdom docblock selects Vite's client resolver.
const workbenchDom = await vi.hoisted(async () => {
    const { builtinEnvironments } = await import('vitest/runtime');
    return await builtinEnvironments.jsdom.setup(globalThis, {});
});
afterAll(() => workbenchDom.teardown(globalThis));

// The test runs the real Workbench in RNW without a root UI theme.
vi.mock('react-native-unistyles', async () => (
    await import('../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
// Expo Router ships CommonJS files, whose own requires reach native modules past these replacements.
vi.mock('expo-router', () => import('../../../ui/sources/dev/expoRouterStub'));
vi.mock('expo-router/build/react-navigation/native/index', async () => (
    await import('../../../ui/sources/dev/testkit/mocks/reactNavigation')
).createReactNavigationNativeMock());
vi.mock('expo-file-system', async () => (
    await import('../../../ui/sources/dev/testkit/mocks/expoFileSystem')
).createExpoFileSystemFileMock().module);
vi.mock('react-native-typography', async () => (
    await import('../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());
vi.mock('@shopify/react-native-skia', async () => (
    await import('../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Database workbench first use through the credentialed Action executor', () => {
    it('connects a fresh Account, starts PostgreSQL with Happier and reads its discovered service through the enrolled daemon', async () => {
        const testDir = await mkdtemp(join(tmpdir(), 'happier-database-workbench-u0-'));
        const workspaceDir = join(testDir, 'workspace');
        // The CLI test setup isolates PATH. Admit only Docker: the selected binary or the installed one.
        const dockerPath = process.env.DBW_F1_DOCKER_PATH
            ?? ['/usr/bin/docker', '/usr/local/bin/docker'].find((path) => existsSync(path));
        const dockerBin = join(testDir, 'docker-bin');
        if (dockerPath) {
            await mkdir(dockerBin);
            await symlink(dockerPath, join(dockerBin, process.platform === 'win32' ? 'docker.exe' : 'docker'));
        }
        // Vitest hands CJS asset imports to Node; Metro would supply numeric handles.
        const uiRoot = resolve(repoRootDir(), 'apps/ui/sources');
        const metroAssets = registerHooks({
            resolve(specifier, context, next) {
                if (context.parentURL?.startsWith(pathToFileURL(uiRoot + sep).href)
                    && /^@\/assets\/(?:[\w-]+\/)*[\w.-]+\.(?:jpg|png|ttf|webp)$/u.test(specifier)
                    && existsSync(join(uiRoot, specifier.slice(2)))) {
                    return { url: `test-asset:${specifier}`, format: 'commonjs', shortCircuit: true };
                }
                return next(specifier, context);
            },
            load(url, context, next) {
                if (url.startsWith('test-asset:')) return { format: 'commonjs', source: 'module.exports = 1;', shortCircuit: true };
                return next(url, context);
            },
        });
        let fixture: Awaited<ReturnType<typeof startDatabaseWorkbenchFixture>> | undefined;
        let postgres: Awaited<ReturnType<typeof prepareDatabaseWorkbenchPostgresService>> | undefined;
        try {
            // The Node transport's crypto inputs must share the constructor used by TweetNaCl.
            vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer));
            if (dockerPath) vi.stubEnv('PATH', [dockerBin, process.env.PATH].join(delimiter));
            const running = await startDatabaseWorkbenchFixture({ testDir });
            fixture = running;
            const owner = await running.createAccount('u0-owner');
            expect(await owner.execute('machines.list', { serverId: running.serverId }))
                .toMatchObject({ ok: true, result: { items: [] } });
            expect(await running.postgres.sql('happier', 'SELECT count(*) FROM "ProjectSource"')).toBe('0');
            expect(await running.postgres.sql('happier', 'SELECT count(*) FROM "Machine"')).toBe('0');
            await running.claimHomeOwner(owner);
            const daemonEnv = { [MANAGED_TOOLS_ROOT_ENV_KEY]: join(testDir, 'managed-tools') };
            expect(await ensureManagedJavaScriptRuntimeCommand({ ...process.env, ...daemonEnv })).toBeTruthy();

            // Prepare the declaration and PostgreSQL passfile before starting the daemon.
            // The real launcher still starts the service below.
            postgres = await prepareDatabaseWorkbenchPostgresService(workspaceDir);
            // G2: the canonical fixture drives production terminal Connect,
            // including authenticated pairing and persisted Machine registration.
            const machine = await running.enrollDaemon(owner, {
                workspaceDir,
                env: { ...daemonEnv, ...postgres.clientEnv, PGPASSWORD: undefined },
                cliLaunchSpec: { command: process.execPath,
                    args: ['--import', resolve(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs'),
                        resolve(repoRootDir(), 'apps/cli/src/index.ts')], cwd: repoRootDir() } });
            await installDatabaseWorkbenchPluginFixture({ testDir, daemonPort: machine.daemon.state.httpPort,
                controlToken: machine.daemon.state.controlToken });
            expect(postgres.databaseUrl === running.postgres.selectedDatabaseUrl,
                'The Worktree service must use its own test database').toBe(false);

            const databases = [postgres.databaseUrl, running.postgres.selectedDatabaseUrl, running.postgres.homeDatabaseUrl].map(url => new URL(url));
            function databaseFailure(code: string, message?: string, nativeCode?: string) {
                let text = message?.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]+/giu, '[address]') ?? code;
                for (const { host, hostname, password } of databases) {
                    for (const privateValue of [host, hostname, password, decodeURIComponent(password)]) {
                        if (privateValue) text = text.replaceAll(privateValue, '[redacted]');
                    }
                }
                return [code, nativeCode, projectPluginFailureMessage(text)].filter(Boolean).join(' — ');
            }
            const invokeDatabase = async (actionId: DatabaseActionIdV1, input: unknown) => {
                const localId = databaseActionLocalIdV1(actionId);
                const response = await owner.executeReviewed('action.invoke', {
                    action: { pluginId: DATABASE_PLUGIN_ID_V1, localId }, input,
                }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
                    presentUserConfirmation: { actionId: 'action.invoke' } });
                if (!response.ok) {
                    const cause = response.failureCause;
                    const nativeCode = cause && 'nativeErrorCode' in cause ? cause.nativeErrorCode : undefined;
                    throw new Error(`U0 ${localId} ${databaseFailure(response.errorCode, response.error, nativeCode)}`);
                }
                return response.result;
            };
            const readOperationResult = (actionId: DatabaseActionIdV1, value: unknown) => {
                const result = DatabaseOperationResultV1Schema.parse(value);
                if (!result.ok) {
                    const cause = result.status === 'failed' || result.status === 'outcome_unknown' ? result.cause : undefined;
                    const reason = result.status === 'outcome_unknown' ? undefined : result.reason;
                    throw new Error(`U0 ${databaseActionLocalIdV1(actionId)} ${databaseFailure(result.code, cause?.message ?? reason, cause?.code)}`);
                }
                return result;
            };

            // Accepted Project identity comes from the real Open producer.
            // This folder effect is setup, not a database G1 control.
            const control = await owner.withPersonActionClient(execute => execute('projects.open', {
                ...machine.target, source: { kind: 'folder', path: machine.workspaceDir },
                materialization: { kind: 'attach' },
            }), { surface: 'coreAction' });
            if (!control.ok) {
                const details = control.details;
                const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined;
                const hint = typeof reason === 'string' && /^[a-z_]+$/u.test(reason) ? `, ${reason}` : '';
                throw new Error(`U0 known-good Project Open refused (${control.errorCode}${hint})`);
            }
            const opened = OpenProjectResultV1Schema.parse(control.result);
            if (opened.kind !== 'opened') throw new Error(`U0 known-good Project Open did not open (${opened.kind})`);
            expect(opened.directory).toBe(await realpath(machine.workspaceDir));
            if (!opened.facts?.projectKey) throw new Error('U0 Project Open omitted its accepted Project identity');
            const installation = MachineInstallationIdentityV1Schema.parse(JSON.parse(
                await readFile(join(machine.homeDir, 'installation-identity.json'), 'utf8')));
            const accountId = readAccountIdFromToken(owner.credentials.token);
            const listInput = DatabaseTargetsListInputV1Schema.parse({ scope: { kind: 'worktree',
                accountId, installationId: installation.installationId,
                projectKey: opened.facts.projectKey, workspace: opened.workspace } });

            const launcher = await owner.execute('localServices.launcher.snapshot', {
                machineId: machine.target.machineId, workspaceRoot: machine.workspaceDir,
            });
            if (!launcher.ok) throw new Error(`U0 launcher discovery refused (${launcher.errorCode})`);
            const service = LocalServiceLauncherSnapshotV1Schema.parse(launcher.result).targets
                .find(row => row.declaration?.selection.kind === 'manifest' && row.declaration.selection.name === 'postgres');
            expect(service, 'The declared PostgreSQL service must be discoverable before launch').toBeDefined();
            if (!service) throw new Error('U0 launcher omitted PostgreSQL');
            const launch = await owner.executeReviewed('localServices.launcher.start', { machineId: machine.target.machineId,
                targetId: service.id, workspace: service.workspace, declaration: service.declaration },
            { presentUserConfirmation: { actionId: 'localServices.launcher.start' } });
            if (!launch.ok) throw new Error(`U0 PostgreSQL start refused (${launch.errorCode})`);
            const started = DaemonLocalServiceLauncherStartResponseV1Schema.parse(launch.result);
            expect(started.status).toBe('succeeded');
            if (!started.currentTarget) throw new Error('U0 PostgreSQL start omitted its managed lifetime');
            await postgres.ready();

            const targets = DatabaseTargetsListResultV1Schema.parse(await invokeDatabase(DATABASE_TARGETS_LIST_ACTION_ID_V1, listInput));
            expect(targets.completeness).toEqual({ complete: true });
            const descriptor = targets.targets.find(row => row.target.kind === 'worktree'
                && row.target.source.kind === 'service' && row.target.source.serviceId === service.id
                && row.target.source.variable === 'DATABASE_URL');
            expect(descriptor, 'U0 requires the Happier-started service, not a manual or env-file substitute').toBeDefined();
            if (!descriptor) throw new Error('U0 discovery omitted the launched PostgreSQL service');
            expect(descriptor.target).toEqual({ kind: 'worktree', accountId,
                installationId: installation.installationId, projectKey: opened.facts.projectKey,
                workspace: opened.workspace, source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' } });
            expect(descriptor.engine).toBe('postgresql');
            expect(JSON.stringify(targets).includes(postgres.databaseUrl),
                'Database discovery must omit the credentialed URL').toBe(false);

            const read = await invokeDatabase(DATABASE_ROWS_READ_ACTION_ID_V1,
                DatabaseRowsReadInputV1Schema.parse({ operation: 'rows.read', target: descriptor.target,
                    relation: { schema: 'public', name: 'sentinel' }, columns: ['id', 'target'],
                    order: [], page: { rows: 1 } }));
            const result = readOperationResult(DATABASE_ROWS_READ_ACTION_ID_V1, read);
            expect(result).toMatchObject({ ok: true, operation: 'rows.read', result: {
                columns: [{ name: 'id' }, { name: 'target' }],
                rows: [{ cells: [{ type: 'integer', value: '1' }, { type: 'text', value: 'dbw_started' }] }],
            } });
            console.info('P1-F1-known-good-database-read passed', { homeId: running.serverId,
                machineId: machine.target.machineId, daemonPid: machine.daemon.state.pid });

            // The existing servicesPanel renders results from the same credentialed daemon,
            // then carries the selected launched-service target into the workbench page.
            let panelRead: Promise<unknown> | undefined;
            let openedSurface: PluginUiTestkitOpenSurfaceInput | undefined;
            const panel = await createPluginUiTestkit({
                identity: { instanceId: 'u0-services-panel', mountNonce: 'u0-services-panel' },
                authorPlugin: { id: DATABASE_PLUGIN_ID_V1, version: '0.0.0' },
                surface: renderDatabasesPanel,
                launchInput: projectNativeJsonValueForTransport(listInput),
                surfaceContext: createSurfaceContextFixture({
                    mount: { kind: 'destination', destination: { pluginId: DATABASE_PLUGIN_ID_V1,
                        localId: 'databases-panel' }, container: 'servicesPanel' },
                    target: { kind: 'services' },
                }),
                adapter: createPluginUiRnwSemanticSurfaceAdapter(),
                handlers: {
                    executeAction({ action, input }) {
                        if (action !== databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)) {
                            throw new Error('U0 servicesPanel requested an unexpected Action');
                        }
                        const read = invokeDatabase(DATABASE_TARGETS_LIST_ACTION_ID_V1, input)
                            .then(projectNativeJsonValueForTransport);
                        panelRead = read;
                        return read;
                    },
                    async openSurface(input) { openedSurface = input; },
                },
            });
            try {
                expect(panelRead, 'The mounted panel must request its own targets through the real executor').toBeDefined();
                await act(async () => { await panelRead; });
                expect(await panel.queryByText(descriptor.label)).toBeDefined();
                const row = (await panel.getAllByRole('button')).find(candidate =>
                    candidate.name?.includes(descriptor.label));
                expect(row, 'The launched service must have a visible, pressable database row').toBeDefined();
                if (!row) throw new Error('U0 servicesPanel omitted the launched-service database row');
                await act(async () => { await panel.press(row); });
                expect(openedSurface).toMatchObject({
                    view: { pluginId: DATABASE_PLUGIN_ID_V1, localId: WORKBENCH_PAGE_VIEW_ID },
                });
                const location = readPluginAppPageLocation(openedSurface?.subPath ?? null);
                const { serverId, machineId, installationId } = descriptor.placement;
                expect(location?.machine).toEqual({ serverId, machineId, installationId });
                expect(decodeWorkbenchSubPath(location?.subPath)).toMatchObject({
                    target: descriptor.target, root: true,
                });
                console.info('P1-F1-servicesPanel-launched-service passed', { serviceId: service.id });
            } finally {
                await panel.dispose();
            }

            await postgres.sql(`CREATE TABLE dbw_parent (id integer PRIMARY KEY);
                CREATE TABLE dbw_child (id integer PRIMARY KEY, parent_id integer REFERENCES dbw_parent(id));
                INSERT INTO dbw_parent VALUES (7); INSERT INTO dbw_child VALUES (1,7);`);
            const structured = await invokeDatabase(DATABASE_STRUCTURE_READ_ACTION_ID_V1,
                DatabaseRelationStructureInputV1Schema.parse({ operation: 'relation.structure', target: descriptor.target,
                    relation: { schema: 'public', name: 'dbw_child' } }));
            const structure = readOperationResult(DATABASE_STRUCTURE_READ_ACTION_ID_V1, structured);
            expect(structure).toMatchObject({ ok: true, operation: 'relation.structure', structure: {
                primaryKey: ['id'], foreignKeys: [{ columns: ['parent_id'],
                    target: { schema: 'public', name: 'dbw_parent' }, targetColumns: ['id'] }],
            } });
            if (structure.operation !== 'relation.structure') throw new Error('F1 Structure unavailable');
            const foreignKey = structure.structure.foreignKeys[0];
            if (!foreignKey) throw new Error('F1 Structure omitted the foreign key');
            const jumped = await invokeDatabase(DATABASE_ROWS_READ_ACTION_ID_V1,
                DatabaseRowsReadInputV1Schema.parse({ operation: 'rows.read', target: descriptor.target,
                    relation: foreignKey.target, columns: foreignKey.targetColumns, order: [], page: { rows: 1 },
                    filter: { kind: 'comparison', column: foreignKey.targetColumns[0], operator: 'eq',
                        value: { type: 'integer', value: '7' } } }));
            expect(readOperationResult(DATABASE_ROWS_READ_ACTION_ID_V1, jumped)).toMatchObject({ ok: true,
                operation: 'rows.read', result: { rows: [{ cells: [{ type: 'integer', value: '7' }] }] } });

            // Manual Connect is an adjacent recovery path after the launched-service G1 succeeds.
            const created = await owner.execute('secrets.create', {
                name: 'U0 manual recovery PostgreSQL', kind: 'other', value: running.postgres.selectedDatabaseUrl,
            }, { presentUserConfirmation: { actionId: 'secrets.create' } });
            if (!created.ok) throw new Error(`Manual recovery Saved Secret creation refused (${created.errorCode})`);
            const savedSecret = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(created.result);
            const connected = await invokeDatabase(DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
                DatabaseTargetsConnectInputV1Schema.parse({ ...listInput,
                    savedSecretRef: savedSecret.secretRef, label: 'Manual recovery PostgreSQL' }));
            const connection = DatabaseDescriptorV1Schema.parse(connected);
            expect(connection.target).toMatchObject({ kind: 'connection', ownerAccountId: accountId,
                connectionId: expect.any(String) });
            const recoveredRead = await invokeDatabase(DATABASE_ROWS_READ_ACTION_ID_V1,
                DatabaseRowsReadInputV1Schema.parse({ operation: 'rows.read', target: connection.target,
                    relation: { schema: 'public', name: 'sentinel' }, columns: ['target'], order: [], page: { rows: 1 } }));
            expect(readOperationResult(DATABASE_ROWS_READ_ACTION_ID_V1, recoveredRead)).toMatchObject({ ok: true,
                operation: 'rows.read', result: { rows: [{ cells: [{ type: 'text', value: 'dbw_selected' }] }] } });

            const stopped = await owner.executeReviewed('localServices.actions.stopManaged', {
                requestId: 'u0-stop-postgres', action: 'stop_managed', target: started.currentTarget, force: false,
            }, { presentUserConfirmation: { actionId: 'localServices.actions.stopManaged' } });
            if (!stopped.ok) throw new Error(`U0 PostgreSQL stop refused (${stopped.errorCode})`);
            expect(LocalServiceActionResultV1Schema.parse(stopped.result).status).toBe('succeeded');
        } finally {
            try {
                // Compose needs the workspace until the service has stopped.
                try { await postgres?.cleanup(); } finally {
                    try { await fixture?.stop(); } finally { await rm(workspaceDir, { recursive: true, force: true }); }
                }
            } finally {
                metroAssets.deregister();
                vi.unstubAllGlobals();
                if (dockerPath) vi.unstubAllEnvs();
            }
        }
    }, 0);
});
