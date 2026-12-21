import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';

import { compilePostgresqlReadOnlyRoleGuardSql } from '../../../../../packages/deployment-protocol/src/secrets/postgresqlReadOnlyRole.ts';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { assertDatabaseWorkbenchMarker } from './databaseWorkbenchStatementMarker.ts';
import { databaseWorkbenchConnectedAccount } from './databaseWorkbenchConnectedAccount.mjs';
import { queryNeonFixture as sql } from './databaseWorkbenchNeonNativeSql.mjs';
import { openOwnedAppRoute } from '../uiE2e/pageNavigation.ts';

const neon = { pluginId: 'happier.deploy.neon', localId: 'neon' };
const table = 'dbw_invoices';
const selected = 'neon-selected-before';
const after = 'neon-selected-after';
const neighbor = 'neon-neighbor';
const statement = 'SELECT label FROM public.dbw_invoices WHERE id = 1';

async function withNeonProject(providerAccountId, token, run) {
    const name = 'dbw-p1p2-neon-' + randomUUID().slice(0, 8);
    async function request(path, method = 'GET', body) {
        const response = await fetch(new URL(path, 'https://console.neon.tech/api/v2/'), { method, redirect: 'error',
            headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: response.status, data: await response.json().catch(() => undefined) };
    }
    function owned(project) {
        return project?.name === name && project.org_id === providerAccountId && /^[a-z0-9-]+$/u.test(project.id);
    }
    const org = await request('organizations/' + providerAccountId);
    const organization = org.data?.organization ?? org.data;
    assert(org.status === 200 && organization?.id === providerAccountId && organization.plan === 'free');
    const list = () => request('projects?' + new URLSearchParams({ org_id: providerAccountId, search: name }));
    async function assertAbsent() {
        const { status, data } = await list();
        assert(status === 200 && Array.isArray(data?.projects) && !data?.pagination?.cursor);
        assert(!data.projects.some(project => project.name === name));
    }
    await assertAbsent();
    let projectId;
    let failed = false;
    try {
        console.log('Neon fixture name', name);
        const created = await request('projects', 'POST', { project: { name, org_id: providerAccountId, region_id: 'aws-us-east-2',
            branch: { database_name: 'neondb', role_name: 'dbwqa' } } });
        assert([200, 201].includes(created.status) && owned(created.data?.project), 'Neon create ' + created.status);
        projectId = created.data.project.id;
        const branchId = created.data.branch?.id;
        assert.match(branchId, /^br-[a-z0-9-]+$/u);
        const path = 'projects/' + projectId;
        const { status, data } = await request(path + '/connection_uri?' + new URLSearchParams({ branch_id: branchId,
            database_name: 'neondb', role_name: 'dbwqa', pooled: 'false' }));
        assert.equal(status, 200);
        const admin = new URL(data.uri);
        assert(admin.hostname.endsWith('.neon.tech') && admin.username === 'dbwqa' && admin.pathname === '/neondb');
        const readerPassword = randomBytes(24).toString('hex');
        const writerPassword = randomBytes(24).toString('hex');
        await sql(admin, `CREATE TABLE public.dbw_invoices(id integer PRIMARY KEY, label text NOT NULL);
            INSERT INTO public.dbw_invoices VALUES (1,'${selected}'), (2,'${neighbor}');
            CREATE TABLE public.dbw_edit_witness (seen text NOT NULL);
            CREATE FUNCTION public.dbw_witness() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
            BEGIN INSERT INTO public.dbw_edit_witness VALUES (NEW.label); RETURN NEW; END $$;
            REVOKE EXECUTE ON FUNCTION public.dbw_witness() FROM PUBLIC;
            CREATE TRIGGER dbw_witness AFTER UPDATE ON public.dbw_invoices FOR EACH ROW EXECUTE FUNCTION public.dbw_witness();
            CREATE ROLE happier_ro LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${readerPassword}';
            GRANT pg_read_all_data TO happier_ro;
            ALTER ROLE happier_ro SET default_transaction_read_only = on;
            CREATE ROLE dbw_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${writerPassword}';
            GRANT USAGE ON SCHEMA public TO dbw_writer;
            GRANT SELECT, UPDATE(label) ON public.dbw_invoices TO dbw_writer;`);
        const reader = new URL(admin);
        reader.username = 'happier_ro';
        reader.password = readerPassword;
        assert.equal(await sql(reader, compilePostgresqlReadOnlyRoleGuardSql() + statement), selected);
        const writer = new URL(admin);
        writer.username = 'dbw_writer';
        writer.password = writerPassword;
        writer.search = new URLSearchParams({ sslmode: 'verify-full' }).toString();
        const witness = async () => ({ markers: await sql(admin, 'SELECT string_agg(label, \',\' ORDER BY id) FROM public.dbw_invoices'),
            writes: Number(await sql(admin, 'SELECT count(*) FROM public.dbw_edit_witness')) });
        await run({ name, projectId, branchId, providerAccountId, readerPassword, writer, witness });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (projectId) {
            try {
                const path = 'projects/' + projectId;
                const initial = await request(path);
                assert(initial.status === 200 && owned(initial.data?.project) && initial.data.project.id === projectId);
                assert([200, 202, 204].includes((await request(path, 'DELETE')).status));
                assert.equal((await request(path)).status, 404);
                await assertAbsent();
                console.log('Owned Neon project retired, provider GET 404 and search empty');
            } catch (error) {
                console.error('Owned Neon project retirement failed', name);
                if (!failed) throw error;
            }
        }
    }
}

// Model the browser receiving no effect receipt only after an independent native commit readback.
async function loseOwnedApplyReceipt(page, machineId, witness) {
    await page.exposeBinding('__dbwConfirmOwnedNeonCommit', async () => {
        assert.deepEqual(await witness(), { markers: [after, neighbor].join(','), writes: 1 });
        return true;
    });
    assert.equal(await page.evaluate(machine => {
        const metro = globalThis.__r;
        const moduleId = [...(metro?.getModules?.() ?? [])].find(([, info]) =>
            info.verboseName?.endsWith('sync/api/externalActionAccountTransport.ts'))?.[0];
        if (moduleId === undefined) return false;
        const module = metro(moduleId);
        const key = 'executeOriginalAccountMachineAction';
        const original = module[key];
        const descriptor = Object.getOwnPropertyDescriptor(module, key);
        if (typeof original !== 'function' || !(descriptor?.writable || descriptor?.configurable)) return false;
        let dropped = false;
        async function intercept(params) {
            const input = params?.input?.input ?? params?.input;
            if (params?.machineId !== machine || input?.operation !== 'edits.apply') return original.apply(this, arguments);
            const account = Object.create(params.account, {
                requestEffectReceipt: { value: (path, init, options, consume) => params.account.requestEffectReceipt(
                    path, init, options, async response => {
                        const result = await consume(response);
                        if (!dropped && response.ok && result?.ok && await globalThis.__dbwConfirmOwnedNeonCommit()) {
                            dropped = true;
                            throw new TypeError('Failed to fetch');
                        }
                        return result;
                    },
                ) },
            });
            return original.call(this, { ...params, account });
        }
        if (descriptor.writable) module[key] = intercept;
        else Object.defineProperty(module, key, { value: intercept, configurable: true });
        return module[key] === intercept;
    }, machineId), true, 'Expected source App effect receipt boundary');
}

async function mountedContinuity(resources, { projectSourceId, environmentId, originalLinkId, linkId, witness }) {
    const { browserStep, accountId, home, app, homeId, signed } = resources;
    const route = new URL('/deployments/' + encodeURIComponent(projectSourceId), app);
    route.search = new URLSearchParams({ serverId: homeId, server: home, happier_hmr: '0',
        deploymentEnvironment: environmentId, deploymentService: linkId }).toString();
    async function withSelectedTable(page, operation) {
        const id = name => page.getByTestId(name).filter({ visible: true }).last();
        const button = name => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();
        const open = id('project-deployments.database.query');
        const grid = id('database-data');
        const document = page.waitForResponse(response => {
            const url = new URL(response.url());
            return response.ok() && response.request().isNavigationRequest()
                && response.request().frame() === page.mainFrame()
                && url.origin === route.origin && url.pathname === route.pathname;
        });
        const profile = page.waitForResponse(response => {
            const url = new URL(response.url());
            return response.ok() && url.origin === home && url.pathname === '/v1/account/profile';
        });
        await Promise.all([openOwnedAppRoute({ page, url: route.href, ready: () => open.waitFor() }), document,
            profile.then(async response => assert.equal((await response.json()).id, accountId))]);
        const params = new URL(page.url()).searchParams;
        assert.equal(params.get('deploymentEnvironment'), environmentId, 'Mounted route must retain the selected Environment');
        assert.equal(params.get('deploymentService'), linkId, 'Mounted route must retain the replacement database Link');
        assert.notEqual(params.get('deploymentService'), originalLinkId, 'Mounted route must leave the retired Link');
        await open.click();
        const tables = page.getByRole('grid', { name: 'Tables', exact: true }).filter({ visible: true });
        const overview = button('Overview');
        await tables.or(overview).first().waitFor();
        if (!await tables.isVisible()) await overview.click();
        await tables.getByLabel(table, { exact: true }).click();
        await grid.waitFor();
        await operation({ button, grid });
    }
    await browserStep(page => withSelectedTable(page, async ({ button, grid }) => {
        const beforeCell = grid.getByText(selected, { exact: true });
        await beforeCell.waitFor();
        await grid.getByText(neighbor, { exact: true }).waitFor();
        console.log('Mounted Neon replacement Link read both owned markers');
        assert.deepEqual(await witness(), { markers: [selected, neighbor].join(','), writes: 0 });
        await beforeCell.click();
        await page.keyboard.press('Enter');
        const editor = page.getByRole('textbox', { name: 'label', exact: true }).filter({ visible: true }).last();
        await editor.fill(after);
        await editor.press('Tab');
        await button('Review').click();
        await page.getByText('Review 1 change', { exact: true }).filter({ visible: true }).last().waitFor();
        assert.deepEqual(await witness(), { markers: [selected, neighbor].join(','), writes: 0 });
        await loseOwnedApplyReceipt(page, signed.machineId, witness);
        const apply = button('Apply 1 change');
        const reload = button('Reload table');
        await apply.click();
        const confirmation = page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
        await reload.or(confirmation).first().waitFor();
        if (await confirmation.isVisible()) await confirmation.click();
        await reload.waitFor();
        assert.deepEqual(await witness(), { markers: [after, neighbor].join(','), writes: 1 });
        console.log('Mounted Neon Apply lost its acknowledgment after one native commit');
    }));
    // browserStep closes the original Chromium instance and restores only its saved Account state.
    await browserStep(page => withSelectedTable(page, async ({ grid }) => {
        console.log('Mounted Neon reopened the selected route from a new document and exact signed Profile');
        await grid.getByText(after, { exact: true }).waitFor();
        await grid.getByText(neighbor, { exact: true }).waitFor();
        assert.deepEqual(await witness(), { markers: [after, neighbor].join(','), writes: 1 });
        console.log('Mounted Neon hard reopen read the one committed change and untouched neighbor without replay');
    }));
}

async function replay(resources, fixture, connection) {
    const { accountId, homeId: serverId, action, cli, reviewed, signed } = resources;
    const { name, projectId, branchId, providerAccountId, readerPassword, writer, witness } = fixture;
    const { machineId } = signed;
    const onHome = { onMachine: false };
    const write = { change: true };
    const writeHome = { ...onHome, ...write };
    let environmentId;
    let projectSourceId;
    let linkId;
    let failed = false;
    const address = () => ({ serverId, environmentId });
    const current = async () => {
        const detail = await action('deployments.environments.get', address(), onHome);
        assert.equal(detail.environment.projectSourceId, projectSourceId);
        assert.equal(detail.environment.controllerMachineId, machineId);
        return detail;
    };
    const row = (detail, id) => detail.targetLinks.map(item => item.targetLink ?? item).find(link => link.id === id);
    async function unlink() {
        const detail = await current();
        const active = row(detail, linkId);
        assert(active && !active.deletedAtMs);
        await action('deployments.targets.unlink', { ...address(), expectedRevision: detail.environment.revision,
            targetLinkId: linkId, expectedTargetLinkRevision: active.revision, requestKey: randomUUID(), detachKeepRunning: true }, write);
        const retired = row(await current(), linkId);
        assert(!retired || retired.deletedAtMs);
        linkId = undefined;
    }
    async function attach() {
        const expectedRevision = (await current()).environment.revision;
        const { pluginId } = neon;
        const credentialPrincipal = { kind: 'account', accountId,
            purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
            target: { kind: 'account', account: connection } };
        const prepared = await action(pluginId + '/actions/projects-link', { ...address(), v: 1, expectedRevision,
            projectId, branchId, providerAccountId, providerEnvironment: { kind: 'native', selection: { branchId } },
            credentialRef: connection, credentialPrincipal }, write);
        assert(prepared.ready && prepared.providerIdentity.providerResourceId === projectId);
        const linked = await action('deployments.targets.link', { ...address(), expectedRevision, requestKey: randomUUID(),
            targetId: 'neon-database', targetKind: 'neon', role: 'data', machines: [],
            source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } }, provider: {
                credentialPrincipal, providerIdentity: prepared.providerIdentity, providerEnvironment: prepared.providerEnvironment,
                data: { engine: 'postgres', providerConsole: prepared.providerConsole },
            } }, write);
        linkId = linked.targetLinkId;
        assert(linkId);
        const { targets } = await action(DATABASE_TARGETS_LIST_ACTION_ID_V1, { scope: { kind: 'environment',
            environment: { ...address(), projectSourceId }, selection: { kind: 'managed_link', targetLinkId: linkId } } });
        const chosen = targets.map(item => item.target).filter(target => target.kind === 'managed_deployment'
            && target.targetLinkId === linkId && target.platformProjectId === projectId && target.branchId === branchId
            && target.database === 'neondb');
        assert.equal(chosen.length, 1);
        return chosen[0];
    }
    const unwrap = result => result?.liveExecution?.result ?? result?.execution?.result ?? result?.value ?? result?.result ?? result;
    async function saveSecret(title, credential) {
        await reviewed('secrets.create', cli('create owned fixture login', ['actions', 'invoke', 'secrets.create',
            '--server-id', serverId, '--name', title, '--yes'], credential).then(unwrap), input => input?.name === title);
        const { secrets } = await action('secrets.list', {}, onHome);
        const saved = secrets.filter(secret => secret.name === title);
        assert.equal(saved.length, 1);
        assert(saved[0].secretRef && (saved[0].resourceRevision ?? saved[0].updatedAt));
        return { kind: 'secret', ref: saved[0].secretRef, resourceRevision: saved[0].resourceRevision ?? saved[0].updatedAt };
    }
    async function bind(reader, writerSource) {
        await action('deployments.bindings.set', { ...address(), expectedRevision: (await current()).environment.revision,
            set: [
                { purpose: 'dataRole', targetLinkId: linkId, role: 'readOnlyPassword', source: reader },
                { purpose: 'dataRole', targetLinkId: linkId, role: 'write', source: writerSource },
            ], remove: [] }, write);
    }
    async function read(target, marker) {
        assertDatabaseWorkbenchMarker(await action(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
            operation: 'statement.run', target, mode: 'read', statement: { sql: statement, parameters: [] },
        }), marker, 'label');
    }
    let phase = 'create owned Environment and Link';
    try {
        const created = await action('deployments.environments.create', { serverId, name, requestKey: randomUUID(),
            newProject: { name, requestKey: randomUUID(), owner: { kind: 'account', accountId } }, definition: { from: 'compose',
                document: JSON.stringify({ services: { placeholder: { image: 'postgres:17' } } }), services: ['placeholder'], profiles: [] },
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', retainPreviousDeployments: 1,
            controllerMachineId: machineId, buildMachineId: machineId }, write);
        ({ environmentId, projectSourceId } = created);
        assert(environmentId && projectSourceId);
        const original = await attach();
        const originalLinkId = linkId;
        phase = 'set Environment editing and bind native logins';
        const { environment } = await current();
        if (environment.dataEditorMode !== 'managers') {
            await action('deployments.environments.update', { ...address(), expectedRevision: environment.revision,
                contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                contentBodyVersion: environment.contentBodyVersion, patch: { dataEditorMode: 'managers' } }, writeHome);
            assert.equal((await current()).environment.dataEditorMode, 'managers');
        }
        const reader = await saveSecret(name + ' reader', readerPassword);
        const writerSource = await saveSecret(name + ' writer', writer.href);
        await bind(reader, writerSource);
        await read(original, selected);
        phase = 'repeat exact branch placement on a fresh Link';
        await unlink();
        const replacement = await attach();
        assert.notEqual(linkId, originalLinkId);
        await bind(reader, writerSource);
        await read(replacement, selected);
        phase = 'mounted replacement and Apply hard reopen';
        await mountedContinuity(resources, { projectSourceId, environmentId, originalLinkId, linkId, witness });
        await read(replacement, after);
        console.log('PASS Neon same-branch selected Rebind and mounted hard reopen after uncertain Apply');
    } catch (error) {
        failed = true;
        console.error('Neon closed at', phase);
        throw error;
    } finally {
        const cleanup = [];
        if (linkId) await unlink().catch(() => cleanup.push('Link'));
        if (environmentId) await (async () => {
            const { environment } = await current();
            await action('deployments.environments.delete', { ...address(), expectedRevision: environment.revision,
                requestKey: randomUUID(), detachKeepRunning: true }, writeHome);
        })().catch(() => cleanup.push('Environment'));
        if (projectSourceId) await (async () => {
            const scope = { serverId, sourceId: projectSourceId };
            const { source } = await action('projects.sources.read', scope, onHome);
            assert.equal(source.owner.accountId, accountId);
            await action('projects.sources.delete', { ...scope, expectedRevision: source.revision }, writeHome);
        })().catch(() => cleanup.push('Project Source'));
        if (cleanup.length) {
            console.error('Owned Neon cleanup failed', cleanup.join(', '));
            if (!failed) throw new Error('Owned Neon cleanup incomplete');
        }
    }
}

const config = databaseWorkbenchConfiguration({ 'neon-organization': { type: 'string' } });
const providerAccountId = config.values['neon-organization'];
assert.match(providerAccountId ?? '', /^org-[a-z0-9-]+$/u, 'Pass the disposable Neon fixture organization');
if (!config.values['check-config']) {
    try {
        const chunks = [];
        for await (const chunk of process.stdin) chunks.push(chunk);
        const token = Buffer.concat(chunks).toString('utf8').trim();
        assert(token);
        await withDatabaseWorkbenchAccount(config, async resources => {
            const { connection } = await databaseWorkbenchConnectedAccount(resources, neon, { operation: 'connect', providerAccountId,
                configuration: { organizationId: providerAccountId }, token });
            console.log('Carrying public CLI connected the disposable Neon Account');
            let failed = false;
            try {
                await withNeonProject(providerAccountId, token, fixture => replay(resources, fixture, connection));
            } catch (error) {
                failed = true;
                throw error;
            } finally {
                try {
                    const retired = await databaseWorkbenchConnectedAccount(resources, neon, { operation: 'revoke', connection });
                    assert.equal(retired.revoked, true);
                } catch (error) {
                    console.error('Owned Neon Connected Account retirement failed');
                    if (!failed) throw error;
                }
            }
        });
    } catch (error) {
        const message = error instanceof Error ? error.message.split('\n')[0] : 'Unknown fixture error';
        const fixtureLine = error instanceof Error ? error.stack?.match(/\[eval[0-9]*\]:(\d+):[0-9]+/u)?.[1] : undefined;
        console.error('Neon fixture failed:', message, fixtureLine ? '(fixture line ' + fixtureLine + ')' : '');
        process.exitCode = 1;
    }
}
