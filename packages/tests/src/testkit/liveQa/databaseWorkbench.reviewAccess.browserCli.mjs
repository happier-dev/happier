import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
    ExternalActionRequestEnvelopeSchema,
    bindExternalActionExecutionAuthorizationHttpPathV1,
    projectExternalActionDeploymentReadEnvelopeAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
    DATABASE_ACCESS_READ_ACTION_ID_V1, DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1, databaseActionLocalIdV1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { deploymentBackupPolicyV1, DeploymentBackupRunResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { focusMonacoEditor } from '../uiE2e/focusMonacoEditor.ts';
import { waitFor } from '../timing.ts';
import { attestDatabaseWorkbenchRuntime, databaseWorkbenchConfiguration, retireDatabaseWorkbenchEnvironment, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { databaseWorkbenchFrameBasis, databaseWorkbenchFrames } from './databaseWorkbenchFrames.ts';
import { saveFailingEnvironmentCheck } from './databaseWorkbenchFailingCheck.mjs';

const exec = promisify(execFile);
const config = databaseWorkbenchConfiguration({
    'policy-save-only': { type: 'boolean' },
    'own-console-backup-only': { type: 'boolean' },
    'database-index-performance': { type: 'boolean' },
    'expect-index-projections': { type: 'string' },
    'pages-journey': { type: 'string' },
    'pages-phone-only': { type: 'boolean', default: false },
});
const pagesJourney = config.values['pages-journey'];
assert(pagesJourney === undefined || ['gallery', 'apps-row', 'environment-back', 'production-review', 'production-accessibility'].includes(pagesJourney));
assert(!(pagesJourney && (config.values['policy-save-only'] || config.values['own-console-backup-only'] || config.values['database-index-performance'])));
const unwrap = response => response?.liveExecution?.result ?? response?.execution?.result ?? response?.value ?? response?.result ?? response;
const report = (step, fields = {}) => console.log(JSON.stringify({ step, ...fields }));

async function replayPolicySave(resources, { projectSourceId, before }) {
    const { home, homeId, accountId, auth } = resources;
    const prefix = 'project-deployments.environment.settings.database-access';
    const desired = before.dataAgentAccess === 'none' ? 'read' : 'none';
    const label = desired === 'read' ? 'Read' : 'None';
    const path = '/deployments/' + encodeURIComponent(projectSourceId);
    const selection = { deploymentEnvironment: before.id };

    await resources.browserStep(async (page, open) => {
        const [profile] = await Promise.all([
            page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                && new URL(response.url()).pathname === '/v1/account/profile'),
            open(path, selection),
        ]);
        assert.equal((await profile.json()).id, accountId);
        await page.getByText('Services', { exact: true }).filter({ visible: true }).last().waitFor();
        await open(path, { ...selection, deploymentTab: 'settings', deploymentSection: 'database-access' });

        const form = page.getByTestId(prefix).filter({ visible: true }).last();
        const selector = form.getByTestId(prefix + '.agents').filter({ visible: true });
        const save = form.getByTestId(prefix + '.save').filter({ visible: true });
        await selector.click();
        await page.getByRole('option', { name: label, exact: true })
            .or(page.getByRole('menuitem', { name: label, exact: true }))
            .or(page.getByText(label, { exact: true })).filter({ visible: true }).last().click();
        await save.click();

        const approve = page.getByTestId('approvals.approve').filter({ visible: true }).last();
        const review = form.getByRole('button', { name: 'Review', exact: true }).filter({ visible: true });
        const savedSelection = selector.filter({ hasText: label }).and(page.locator(':not([aria-disabled="true"]):not(:disabled)'));
        const cleanSave = save.and(page.locator('[aria-disabled="true"], :disabled'));
        const settled = form.filter({ has: savedSelection }).filter({ has: cleanSave });
        await approve.or(review).or(settled).first().waitFor();
        if (await review.isVisible() && !await approve.isVisible()) {
            await review.click();
            await approve.waitFor();
        }
        if (await approve.isVisible()) await approve.click();
        await settled.waitFor();
    });

    const url = new URL('/v1/deployments/environments/' + encodeURIComponent(before.id), home);
    url.searchParams.set('serverId', homeId);
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + auth.token } });
    assert.equal(response.status, 200);
    const { environment: after } = await response.json();
    assert.equal(after.id, before.id);
    assert.equal(after.dataAgentAccess, desired);
    assert(after.revision > before.revision);
    report('Environment Policy Save persisted the selected agent access');
}

async function replayOwnConsoleBackup(resources, { action, address, projectSourceId, before, target }) {
    const { cli, signed, testDir, browserStep } = resources;
    const { serviceId, database } = target;
    const addressBook = await action('actions.policy.set', { actionId: 'secrets.create', audience: 'cli', mode: 'allowed' },
        { onMachine: false });
    assert.equal(addressBook.mode, 'allowed');
    const label = 'Own Backup repository password';
    const { secretRef } = unwrap(await cli('create repository password', ['secrets', 'create', label, '--kind', 'password',
        '--server-id', signed.serverId], randomBytes(32).toString('base64url') + '\n'));
    const { secrets } = await action('secrets.list', {}, { onMachine: false });
    const password = secrets.find(row => row.secretRef === secretRef && row.name === label);
    assert(password);
    const path = join(testDir, 'own-backup-repository');
    await mkdir(path);
    const binding = { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' };
    const configured = await action(DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, {
        ...address, expectedRevision: before.revision, intent: 'initializeAndSave',
        configuration: {
            configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'local' },
            occurrenceId: 'local', config: { path }, credentialBindings: [binding],
            sources: [{ kind: 'dump', sourceId: serviceId, service: serviceId, consistency: 'logical' }],
            ownership: { environmentId: address.environmentId, prefix: '' }, retention: { kind: 'keepEverything' },
        },
        backupBindings: [{ ...binding, source: { kind: 'secret', ref: secretRef,
            resourceRevision: password.resourceRevision ?? password.updatedAt } }],
    });
    assert.equal(configured.kind, 'configured');
    const { backupTarget } = await action('deployments.environments.get', {
        ...address, backupPolicy: deploymentBackupPolicyV1(configured.configuration),
    });
    assert.equal(backupTarget.machineId, signed.machineId);
    assert.equal(backupTarget.installationId, resources.installationId);
    assert.equal(backupTarget.configRevision, configured.configuration.configRevision);
    const receipt = DeploymentBackupRunResultV1Schema.parse(await action(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, backupTarget, { wait: true }));
    assert.deepEqual(receipt.manifests.map(manifest => manifest.sourceId), [serviceId]);

    await browserStep(async (page, open) => {
        const path = '/deployments/' + encodeURIComponent(projectSourceId);
        const selection = { deploymentEnvironment: address.environmentId };
        const id = key => page.getByTestId(key).filter({ visible: true }).last();
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        const prefix = 'project-deployments.database';
        const history = id(prefix + '.history.' + receipt.operationId);
        const restorePoint = id(prefix + '.facts.strip').getByRole('group', { name: /Restore points.*\b1\b/u });
        const readBackup = async () => {
            await id('project-deployments.environment.data.database.' + serviceId).click();
            await history.waitFor();
            await restorePoint.waitFor();
            const query = new URL(page.url()).searchParams;
            assert.equal(query.get('deploymentEnvironment'), address.environmentId);
            assert.equal(query.get('deploymentService'), serviceId);
        };
        assert((await open(path, selection))?.ok());
        await readBackup();
        await id(prefix + '.back').click();
        await history.waitFor({ state: 'hidden' });
        await readBackup();

        assert((await open(path, { ...selection, deploymentService: serviceId }))?.ok());
        await id(prefix + '.query').click();
        const consoleTab = button('Console');
        const setup = id('database-workbench.read-setup.save');
        const editor = page.locator('.monaco-editor').filter({ visible: true }).last();
        const openConsole = async () => {
            await editor.or(consoleTab).or(setup).first().waitFor();
            if (!(await editor.isVisible()) && await consoleTab.isVisible()) await consoleTab.click();
        };
        const run = async () => {
            await focusMonacoEditor(page.locator('body'));
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.insertText('SELECT current_database(), current_user');
            await button('Run').click();
        };
        const row = id('database-result');
        const selected = row.getByText(database, { exact: true });
        await openConsole();
        if (!(await setup.isVisible())) await run();
        await setup.or(selected).first().waitFor();
        if (await setup.isVisible()) {
            await setup.click();
            const review = button('Review').or(id('project-deployments.outcome.approval').getByRole('button')).last();
            const approval = id('approvals.approve');
            const recovered = editor.and(page.locator(':not([aria-disabled="true"])'));
            await review.or(approval).or(recovered).first().waitFor();
            if (await review.isVisible() && !(await approval.isVisible())) await review.click();
            if (await approval.isVisible()) await approval.click();
            await setup.waitFor({ state: 'hidden' });
            await openConsole();
            await run();
        }
        await selected.waitFor();
        await row.getByText('happier_ro', { exact: true }).waitFor();
    });
    report('Own Server exact Backup receipt and Console reader passed');
}

async function replayDatabaseIndexPerformance({ browserStep }, { action, container, projectSourceId, sql, target }) {
    const schema = 'public';
    const relation = 'dbw_perf_items';
    const names = Array.from({ length: 60 }, (_, index) => `dbw_perf_index_${String(index + 10).padStart(2, '0')}`);
    const database = '"' + target.database.replaceAll('"', '""') + '"';
    const nativeLog = async () => (await exec('docker', ['logs', container])).stderr;

    await sql(`CREATE TABLE ${relation} (id bigint, value text);
        ${names.map(name => `CREATE INDEX ${name} ON ${relation} (value)`).join('; ')};
        ANALYZE;
        ALTER DATABASE ${database} SET session_preload_libraries = 'auto_explain';
        ALTER DATABASE ${database} SET auto_explain.log_min_duration = 0;
        ALTER DATABASE ${database} SET auto_explain.log_analyze = on;
        ALTER DATABASE ${database} SET auto_explain.log_verbose = on;
        ALTER DATABASE ${database} SET auto_explain.log_timing = off;
        ALTER DATABASE ${database} SET auto_explain.log_format = json;`);
    const countExpansions = plan => (plan['Function Name'] === 'unnest' ? plan['Actual Loops'] : 0)
        + (plan.Plans ?? []).reduce((count, child) => count + countExpansions(child), 0);
    const offset = 12;
    const read = async expected => {
        const start = (await nativeLog()).length;
        const result = await action(DATABASE_STATS_READ_ACTION_ID_V1, { operation: 'stats.read', target,
            request: { kind: 'stats.read', group: 'indexes', selection: { schema, search: relation,
                page: { rows: 4, offset } } } });
        assert.equal(result?.ok, true);
        assert.equal(result.observation?.status, 'available');
        assert.deepEqual(result.observation.data.map(row => ({ name: row.name, columns: row.columns })),
            expected.map(name => ({ name, columns: ['value'] })));
        const log = (await nativeLog()).slice(start);
        // PostgreSQL prefixes continuation lines in its stderr log with a tab.
        const plans = [...log.matchAll(/plan:\s*(\{[\s\S]*?^\t?\})/gmu)].map(match => JSON.parse(match[1]));
        const indexPlan = plans.find(plan => plan['Query Text'].includes('pg_get_indexdef'));
        assert.ok(indexPlan, 'The signed stats Action must execute the native index query');
        return countExpansions(indexPlan.Plan);
    };
    const first = await read(names.slice(offset, offset + 4));
    const unchanged = await read(names.slice(offset, offset + 4));
    await sql(`CREATE INDEX dbw_perf_index_00 ON ${relation} (value)`);
    const changed = await read(names.slice(offset - 1, offset + 3));

    await browserStep(async (page, open) => {
        const control = name => page.getByRole('button', { name, exact: true })
            .or(page.getByRole('tab', { name, exact: true })).or(page.getByRole('radio', { name, exact: true }))
            .filter({ visible: true }).last();
        await open('/deployments/' + encodeURIComponent(projectSourceId), {
            deploymentEnvironment: target.environment.environmentId, deploymentService: target.serviceId,
        });
        await page.getByTestId('project-deployments.database.query').filter({ visible: true }).last().click();
        await control('Insights').click();
        await control('Findings').click();
        await control('Indexes').click();
        await page.getByTestId('database-insights-findings').getByText('dbw_perf_index_00', { exact: true }).last().waitFor();
    }, { managedSession: `dbw-perf-${randomUUID()}` });
    const indexProjections = [first, unchanged, changed];
    console.log(JSON.stringify({ operation: 'own-postgresql-indexes', indexProjections }));
    const expected = config.values['expect-index-projections'];
    if (expected !== undefined) assert.deepEqual(indexProjections, Array(3).fill(Number(expected)));
}

async function replay(resources) {
    const { accountId, home, homeId: serverId, signed, installationId, reviewed, browserStep, cli, testDir } = resources;
    const { machineId } = signed;
    const action = (id, input, { onMachine = true, wait = false } = {}) => reviewed(id,
        resources.action(id, input, { onMachine, change: true, wait }).then(unwrap), args =>
            Object.entries(input).every(([key, value]) => value === null || typeof value === 'object' || args?.[key] === value));
    const signedEnvironment = () => action('deployments.environments.get', address, { onMachine: false });
    const updateEnvironment = async patch => {
        const { environment } = await signedEnvironment();
        await action('deployments.environments.update', { ...address, expectedRevision: environment.revision,
            contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
            contentBodyVersion: environment.contentBodyVersion, patch }, { onMachine: false });
    };
    const setEditorMode = async mode => {
        await updateEnvironment({ dataEditorMode: mode });
        const { environment: saved } = await signedEnvironment();
        assert.equal(saved.dataEditorMode, mode);
        return saved;
    };
    const createPassword = title => reviewed('secrets.create', cli('create private fixture login', ['actions', 'invoke', 'secrets.create',
        '--server-id', serverId, '--name', title, '--kind', 'password', '--yes'], randomUUID()).then(unwrap),
        input => input?.name === title);
    const readSecretSource = (secrets, title) => {
        const matches = secrets.filter(secret => secret.name === title);
        assert.equal(matches.length, 1);
        const { secretRef, resourceRevision, updatedAt } = matches[0];
        assert(secretRef && (resourceRevision ?? updatedAt));
        return { kind: 'secret', ref: secretRef, resourceRevision: resourceRevision ?? updatedAt };
    };
    const bind = async set => {
        const { environment } = await signedEnvironment();
        const bound = await action('deployments.bindings.set', { ...address, expectedRevision: environment.revision, set, remove: [] });
        assert.equal(bound.ok, true);
    };
    const password = async title => {
        await createPassword(title);
        const { secrets } = await action('secrets.list', {}, { onMachine: false });
        return readSecretSource(secrets, title);
    };
    const production = pagesJourney === 'production-review' || pagesJourney === 'production-accessibility';
    const { item } = await action('registries.items.read', { kind: 'app', sourceId: 'happier.deployment.templates/data-services', itemId: 'postgresql' });
    assert.equal(item.payload.state, 'ready');
    const name = (pagesJourney === 'apps-row' || pagesJourney === 'gallery' ? 'Billing and revenue reconciliation ' :
        production ? 'Production QA billing database ' : 'DBW Review policy ') + randomUUID();
    const projectName = pagesJourney === 'apps-row' || pagesJourney === 'gallery' ? 'Pages QA Own Server audit fixture' : name;
    const created = await action('deployments.environments.create', {
        serverId, name, requestKey: randomUUID(), newProject: { name: projectName, requestKey: randomUUID(), owner: { kind: 'account', accountId: accountId } },
        definition: { from: 'catalogApp', templateRef: { sourceId: 'happier.deployment.templates/data-services', itemId: 'postgresql', version: item.summary.version, ref: item.payload.ref } },
        protection: production ? 'production' : 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
        buildMachineId: machineId, retainPreviousDeployments: 1,
        firstTargetLink: { machines: [{ machineId: machineId, installationId: installationId }] },
    }, { wait: true });
    const { environmentId, projectSourceId, runtimeTargetLinkId: targetLinkId } = created;
    assert(environmentId && projectSourceId && targetLinkId);
    const address = { serverId, environmentId };
    let phaseFailed = true;
    const releaseApply = Promise.withResolvers();
    const allowFreshGrant = Promise.withResolvers();
    try {
        const { deploymentId } = await action('deployments.deploy', { ...address, targetLinkId, requestKey: randomUUID() }, { wait: true });
        if (config.values['policy-save-only']) {
            const { environment: before } = await signedEnvironment();
            await replayPolicySave(resources, { projectSourceId, before });
            phaseFailed = false;
            return;
        }

        const { targets } = await action('happier.database/actions/targets/list', { scope: { kind: 'environment', environment: { ...address, projectSourceId } } });
        if (config.values['own-console-backup-only']) {
            const selected = targets.find(row => row.target.kind === 'deployment_service' && row.target.serviceId === 'database');
            assert(selected?.target.deploymentId === deploymentId);
            const { environment: before } = await signedEnvironment();
            await replayOwnConsoleBackup(resources, { action, address, projectSourceId, before, target: selected.target });
            phaseFailed = false;
            return;
        }

        const selected = targets.find(item => item.target.kind === 'deployment_service' && item.target.serviceId === 'database');
        assert.equal(selected?.target.deploymentId, deploymentId);
        assert.equal(selected.target.targetLinkId, targetLinkId);
        assert.equal(selected.placement.installationId, installationId);
        const frames = pagesJourney === 'gallery' || pagesJourney === 'production-review'
            ? databaseWorkbenchFrames(databaseWorkbenchFrameBasis(config, resources.capture)) : undefined;
        const finishFrames = async () => {
            // The frames name the App and Home of the start, so neither may have changed under them.
            await attestDatabaseWorkbenchRuntime(config);
            frames.finish();
        };
        if (pagesJourney && !production) {
            const bindReader = async () => bind([{ purpose: 'dataRole', service: selected.target.serviceId, role: 'readOnlyPassword',
                source: await password(name + ' reader') }]);
            if (pagesJourney === 'environment-back') await bindReader();
            const { replayEnvironmentPages } = await import('./databaseWorkbenchEnvironmentPages.ts');
            const pages = { environmentId, projectSourceId, name, projectName, home, accountId,
                databaseService: selected.target.serviceId, mounted: browserStep, report };
            if (frames) {
                await browserStep((page, open) => frames.scene(page, 'banner-read-role', async () => {
                    const query = page.getByTestId('project-deployments.database.query').filter({ visible: true }).last();
                    await open('/deployments/' + encodeURIComponent(projectSourceId),
                        { deploymentEnvironment: environmentId, deploymentService: selected.target.serviceId }, () => query.waitFor());
                    await query.click();
                    const setup = page.getByTestId('database-workbench.read-setup.save').filter({ visible: true }).last();
                    await setup.waitFor();
                    return { anchor: setup, observed: { ownServer: true } };
                }));
                await frames.attempt('apps-ap2', () => replayEnvironmentPages(pages, 'apps-row', { frames }));
                await bindReader();
                await frames.attempt('environment-back', () => replayEnvironmentPages(pages, 'environment-back',
                    { frames, databaseName: selected.label }));
                const checkName = 'Billing readiness response from the reconciliation worker at the end of the daily import';
                await frames.attempt('apps-ap4', async () => {
                    const closeProbe = await saveFailingEnvironmentCheck({ action, address, projectSourceId, machineId, checkName });
                    try { await replayEnvironmentPages(pages, 'apps-check', { frames, checkName }); }
                    finally { await closeProbe(); }
                });
                await finishFrames();
            } else {
                await replayEnvironmentPages(pages, pagesJourney, { phoneOnly: config.values['pages-phone-only'] });
            }
            phaseFailed = false;
            return;
        }
        const { stdout } = await exec('docker', ['ps', '--filter', 'label=com.docker.compose.service=database', '--format', '{{.ID}} {{.Label "com.docker.compose.project.working_dir"}}']);
        const matches = stdout.split('\n').filter(line => line.endsWith('--' + environmentId + '/releases/' + deploymentId));
        assert.equal(matches.length, 1);
        const container = matches[0].split(' ')[0];
        const sql = async statement => (await exec('docker', ['exec', '--user', 'postgres', container, 'sh', '-ec',
            'exec psql -qAXt -v ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname="$1" -c "$2"',
            'psql', selected.target.database, statement])).stdout.trim();
        if (production) {
            const { replayProductionReview } = await import('./databaseWorkbenchProductionReview.ts');
            await replayProductionReview({ name, target: selected.target, machineId, installationId, testDir, home, accountId,
                admin: sql, password, bind, update: updateEnvironment, action, mounted: browserStep, report,
                frames, accessibility: pagesJourney === 'production-accessibility' });
            if (frames) await finishFrames();
            phaseFailed = false;
            return;
        }
        await sql("CREATE TABLE dbw_review_policy (id integer primary key, note text); INSERT INTO dbw_review_policy VALUES (1, 'before-authorization');");
        const readerName = name + ' reader';
        const writerName = name + ' writer';
        for (const title of [readerName, writerName]) await createPassword(title);
        const { secrets } = await action('secrets.list', {}, { onMachine: false });
        const reader = readSecretSource(secrets, readerName);
        const writer = readSecretSource(secrets, writerName);
        assert.notEqual(reader.ref, writer.ref);
        await bind([
            { purpose: 'dataRole', service: selected.target.serviceId, role: 'readOnlyPassword', source: reader },
            { purpose: 'dataRole', service: selected.target.serviceId, role: 'write', source: writer },
        ]);
        const initial = await setEditorMode('managers');
        assert.equal(initial.capabilities.editData, true);
        const initialRead = await action('happier.database/actions/statement/run', {
            operation: 'statement.run', target: selected.target, mode: 'read',
            statement: { sql: 'SELECT note FROM dbw_review_policy WHERE id = 1', parameters: [] },
        });
        assert.equal(initialRead.ok, true);
        assert(JSON.stringify(initialRead.results).includes('before-authorization'));

        if (config.values['database-index-performance']) {
            await replayDatabaseIndexPerformance(resources, { action, container, projectSourceId, sql, target: selected.target });
            phaseFailed = false;
            return;
        }

        await browserStep(async (page, open) => {
            const id = name => page.getByTestId(name).filter({ visible: true }).last();
            const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
            const [profile] = await Promise.all([
                page.waitForResponse(response => response.ok() && new URL(response.url()).origin === home
                    && new URL(response.url()).pathname === '/v1/account/profile'),
                open('/deployments/' + encodeURIComponent(projectSourceId), {
                    deploymentEnvironment: environmentId, deploymentService: selected.target.serviceId,
                }),
            ]);
            assert.equal((await profile.json()).id, accountId);
            report('signed browser Profile confirmed on exact Home');
            await id('project-deployments.database.query').click();
            await button('Overview').click();
            const table = page.getByRole('grid', { name: 'Tables', exact: true }).getByLabel('dbw_review_policy', { exact: true });
            const confirm = id('actions.confirmation-review.decision-approve');
            await table.click();
            const nativeReadback = () => sql('SELECT note FROM dbw_review_policy WHERE id = 1');
            const stage = async () => {
                await id('database-data').getByText('before-authorization', { exact: true }).click();
                const note = page.getByRole('textbox', { name: 'note', exact: true }).filter({ visible: true }).last();
                await note.fill('after-fresh-grant');
                await note.press('Enter');
                await button('Review').click();
            };
            await stage();
            const apply = button('Apply 1 change');
            assert.equal(await apply.isEnabled(), true);
            let pauseApply = true;
            let pauseGrant = false;
            const accessLocalId = databaseActionLocalIdV1(DATABASE_ACCESS_READ_ACTION_ID_V1);
            const applyLocalId = databaseActionLocalIdV1(DATABASE_EDITS_APPLY_ACTION_ID_V1);
            const authorization = home + bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke');
            const admissionOf = request => {
                if (request.method() !== 'POST' || request.url() !== authorization) return;
                const envelope = ExternalActionRequestEnvelopeSchema.safeParse(request.postDataJSON()?.envelope);
                return envelope.success ? projectExternalActionDeploymentReadEnvelopeAdmissionV1({ actionId: 'action.invoke', envelope: envelope.data }) : undefined;
            };
            const exactAdmission = admission => admission?.action?.pluginId === DATABASE_PLUGIN_ID_V1
                && admission.environmentId === environmentId && admission.targetLinkId === targetLinkId
                && admission.databaseTarget?.deploymentId === deploymentId;
            const observeAdmission = async requestRoute => {
                const admission = admissionOf(requestRoute.request());
                if (exactAdmission(admission)) {
                    if (admission.action.localId === applyLocalId && pauseApply) await releaseApply.promise;
                    if (admission.action.localId === accessLocalId && pauseGrant) await allowFreshGrant.promise;
                }
                await requestRoute.continue();
            };
            await page.route(authorization, observeAdmission);
            let reviewFailure;
            try {
                const firstApply = page.waitForRequest(request => {
                    const admission = admissionOf(request);
                    return exactAdmission(admission) && admission.action.localId === applyLocalId;
                });
                await apply.click();
                // The signed request has left Review. Delay only the trip to Home.
                await Promise.race([firstApply, confirm.waitFor()]);
                if (await confirm.isVisible()) await confirm.click();
                await firstApply;
                const disabled = await setEditorMode('off');
                assert.equal(disabled.capabilities.editData, false);
                pauseApply = false;
                releaseApply.resolve();
                const refusal = page.getByText('Database editing is off for this Environment.', { exact: true }).filter({ visible: true }).last();
                await refusal.waitFor();
                assert.equal(await apply.isDisabled(), true);
                assert.equal(await nativeReadback(), 'before-authorization');
                await page.getByText('after-fresh-grant', { exact: true }).filter({ visible: true }).last().waitFor();
                report('R4 selected target refusal keeps the same draft');

                pauseGrant = true;
                const freshGrant = page.waitForRequest(request => {
                    const admission = admissionOf(request);
                    return exactAdmission(admission) && admission.action.localId === accessLocalId;
                });
                const editable = await setEditorMode('managers');
                assert.equal(editable.capabilities.editData, true);
                const summary = page.getByText('Project managers', { exact: true }).filter({ visible: true }).last();
                await Promise.all([summary.waitFor(), freshGrant]);
                assert.equal(await apply.isDisabled(), true);
                assert.equal(await refusal.isVisible(), true);
                report('R4 editable Environment summary leaves selected refusal in place');

                pauseGrant = false;
                allowFreshGrant.resolve();
                await waitFor(() => apply.isEnabled(), { timeoutMs: 45000, context: 'fresh selected policy response' });
                await apply.click();
                await waitFor(async () => {
                    if (await confirm.isVisible()) await confirm.click();
                    return await nativeReadback() === 'after-fresh-grant';
                }, { timeoutMs: 45000, context: 'same draft committed to native PostgreSQL' });
                report('R4 fresh exact selected grant commits the retained draft');
            } catch (error) {
                reviewFailure = error;
                throw error;
            } finally {
                releaseApply.resolve();
                allowFreshGrant.resolve();
                await page.unroute(authorization, observeAdmission).catch(error => {
                    console.error('Could not release the owned Review request observer');
                    if (!reviewFailure) throw error;
                });
            }
        });
        phaseFailed = false;
    } finally {
        releaseApply.resolve();
        allowFreshGrant.resolve();
        await retireDatabaseWorkbenchEnvironment(resources, { environmentId, sourceId: projectSourceId, linkId: targetLinkId })
            .catch(error => {
                console.error('Owned Database Workbench Environment retirement failed for %s', environmentId);
                if (!phaseFailed) throw error;
            });
    }
}

if (config.values['check-config']) report('config parsed');
else await withDatabaseWorkbenchAccount(config, replay);
