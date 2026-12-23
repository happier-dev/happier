import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { Locator, Page } from '@playwright/test';
import { DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DatabaseTargetsListResultV1Schema, type DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema,
    DeploymentReceiptResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ProjectSourcesCreateActionOutputV1Schema, ProjectSourcesListOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { waitFor } from '../timing';

const run = promisify(execFile);

type StatisticsFixture = {
    serverId: string;
    machineId: string;
    accountId: string;
    installationId: string;
    reviewed: (id: ActionId | typeof DATABASE_TARGETS_LIST_ACTION_ID_V1, input: object, addressed?: boolean, wait?: boolean) => Promise<unknown>;
    mounted: (exercise: (page: Page, open: (path: string, params?: Record<string, string>) => Promise<void>) => Promise<void>) => Promise<void>;
    retireEnvironment: (target: { environmentId: string; sourceId: string; linkId: string }) => Promise<void>;
    report: (step: string, fields?: object) => void;
};

type BeforeEnable = (context: {
    target: Extract<DatabaseTargetV1, { kind: 'deployment_service' }>;
    assertUnchanged: () => Promise<void>;
    clean: (label: string, action: () => Promise<void>) => Promise<void>;
}) => Promise<void>;

type StatisticsJourney = {
    kind: 'preload-review';
    beforeMount: () => Promise<void>;
    beforeEnable: BeforeEnable;
} | {
    kind: 'access';
    beforeEnable: BeforeEnable;
} | {
    kind: 'retained-preload';
};

export async function readRetainedStatisticsWitness(native: (sql: string) => Promise<string>): Promise<string> {
    const relation = `dbw_preload_verification_${randomUUID().replaceAll('-', '')}`;
    const read = `select amount from pg_temp.${relation}`;
    assert.equal(await native(`create temporary table ${relation} (amount) as values (42); ${read};`), '42');
    return await native(`select coalesce(sum(calls), 0) from pg_stat_statements where starts_with(query, '${read}')`);
}

export async function withDatabaseWorkbenchStatisticsEnvironment(fixture: StatisticsFixture, journey: StatisticsJourney) {
    const { serverId, machineId, accountId, installationId, reviewed, report } = fixture;
    const warmPreload = journey.kind === 'retained-preload';
    const requiresAgentRead = journey.kind === 'preload-review';
    const preloadReview = requiresAgentRead || warmPreload;
    const lane = warmPreload ? 'statistics-preload' : requiresAgentRead ? 'f3' : 'f4';
    await run('docker', ['compose', 'version']);
    const name = `DBW ${lane.toUpperCase()} disposable ${randomUUID()}`;
    const source = ProjectSourcesCreateActionOutputV1Schema.parse(await reviewed('projects.sources.create', {
        serverId, requestKey: randomUUID(), name, owner: { kind: 'account', accountId },
    }));
    assert(source.ok);
    const projectSourceId = source.source.id;
    let environmentId: string | undefined;
    let ownedTargetLinkId: string | undefined;
    let failed = false;
    const cleanupFailures: string[] = [];
    async function clean(label: string, action: () => Promise<void>) {
        try { await action(); } catch { cleanupFailures.push(label); }
    }
    try {
        const sourceId = 'happier.deployment.templates/data-services';
        const itemId = 'postgresql';
        const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(
            await reviewed('registries.items.read', { kind: 'app', sourceId, itemId }));
        assert(item.payload.kind === 'app' && item.payload.state === 'ready');
        const created = DeploymentEnvironmentCreateResultV1Schema.parse(await reviewed('deployments.environments.create', {
            serverId, projectSourceId, name, requestKey: randomUUID(),
            definition: { from: 'catalogApp', templateRef: { sourceId, itemId, version: item.summary.version, ref: item.payload.ref } },
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', retainPreviousDeployments: 1,
            controllerMachineId: machineId, buildMachineId: machineId, firstTargetLink: { machines: [{ machineId, installationId }] },
        }));
        assert(created.ok);
        environmentId = created.environmentId;
        ownedTargetLinkId = created.runtimeTargetLinkId;
        const address = { serverId, environmentId };
        async function read() {
            const result = DeploymentEnvironmentGetResultV1Schema.parse(await reviewed('deployments.environments.get', address, false));
            assert(result.ok);
            return result;
        }
        const { environment } = await read();
        const targetLinkId = environment.runtimeTargetLinkId;
        assert(targetLinkId);
        if (ownedTargetLinkId) assert.equal(targetLinkId, ownedTargetLinkId);
        ownedTargetLinkId = targetLinkId;
        if (environment.dataEditorMode !== 'off' || (requiresAgentRead && environment.dataAgentAccess !== 'read')) {
            await reviewed('deployments.environments.update', { ...address, expectedRevision: environment.revision,
                contentArtifactId: environment.contentArtifactId, contentHeaderVersion: environment.contentHeaderVersion,
                contentBodyVersion: environment.contentBodyVersion,
                patch: { dataEditorMode: 'off', dataEditors: [], ...(requiresAgentRead ? { dataAgentAccess: 'read' } : {}) },
            }, preloadReview);
            if (requiresAgentRead) report('f3-fixture-grant', { scope: 'disposable Environment', dataAgentAccess: 'read', editing: 'off' });
        }
        if (!preloadReview) assert.equal((await read()).environment.dataEditorMode, 'off');
        const deployed = DeploymentReceiptResultV1Schema.parse(await reviewed('deployments.deploy', {
            ...address, targetLinkId, requestKey: randomUUID(),
        }, true, true));
        assert(deployed.ok && 'deploymentId' in deployed);
        const deploymentId = deployed.deploymentId;
        const discovery = DatabaseTargetsListResultV1Schema.parse(await reviewed(DATABASE_TARGETS_LIST_ACTION_ID_V1, {
            scope: { kind: 'environment', environment: { ...address, projectSourceId } },
        }));
        const selected = discovery.targets.find(entry => entry.target.kind === 'deployment_service' && entry.target.serviceId === 'database');
        assert(selected?.target.kind === 'deployment_service');
        const { target } = selected;
        assert.equal(target.deploymentId, deploymentId);
        assert.equal(target.targetLinkId, targetLinkId);
        assert.equal(selected.placement?.installationId, installationId);
        if (!preloadReview) report('selected target verified', { deploymentId, targetLinkId, serviceId: target.serviceId });

        async function containerFor(release: string) {
            const found = await run('docker', ['ps', '--filter', 'label=com.docker.compose.service=database',
                '--format', '{{.ID}} {{.Label "com.docker.compose.project.working_dir"}}']);
            const qualified = found.stdout.trimEnd().split('\n').filter(row => row.endsWith(`--${address.environmentId}/releases/${release}`));
            return qualified.length === 1 ? qualified[0].split(' ')[0] : null;
        }
        let container = await containerFor(deploymentId);
        assert(container, 'Initial release must have one owned database container');
        const native = async (sql: string) => {
            assert(container);
            const result = await run('docker', ['exec', '--user', 'postgres', container, 'sh', '-ec',
                'exec psql -qAXt -v ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname="$1" -c "$2"',
                'psql', target.database, sql]);
            return result.stdout.trim();
        };
        const preload = async () => (await native('show shared_preload_libraries')).split(',')
            .some(library => library.trim() === 'pg_stat_statements');
        const extension = () => native("select count(*) from pg_extension where extname='pg_stat_statements'");
        const active = async (afterRevision?: number) => {
            const current = await read();
            if (afterRevision !== undefined && current.environment.revision <= afterRevision) return undefined;
            return current.targetLinks.find(row => row.id === targetLinkId)?.activeDeploymentId;
        };
        if (!preloadReview && !await preload()) {
            await native("alter system set shared_preload_libraries = 'pg_stat_statements'");
            await run('docker', ['restart', container]);
            await waitFor(preload, { context: 'the selected disposable PostgreSQL loads statement statistics' });
        }
        async function assertUnchanged() {
            assert.equal(await active(), deploymentId);
            assert.equal(await preload(), !preloadReview);
            assert.equal(await extension(), warmPreload ? '1' : '0');
        }
        if (warmPreload) await native('create extension pg_stat_statements');
        await assertUnchanged();
        if (journey.kind === 'preload-review') await journey.beforeMount();

        await fixture.mounted(async (page, open) => {
            const openDatabase = async () => {
                await open(`/deployments/${encodeURIComponent(projectSourceId)}`, {
                    deploymentEnvironment: address.environmentId, deploymentService: target.serviceId,
                });
                await page.getByTestId('project-deployments.database.query').filter({ visible: true })
                    .or(page.getByRole('button', { name: 'Open', exact: true }).filter({ visible: true })).first().click();
            };
            const button = (label: string) => page.getByRole('button', { name: label, exact: true }).filter({ visible: true }).last();
            const approve = page.getByTestId('approvals.approve').filter({ visible: true }).last();
            const databaseConfirmation = page.getByRole('dialog').filter({ hasText: /Enable statistics for this database/i })
                .getByTestId('web-modal-confirm').filter({ visible: true });
            const carriedReview = page.getByTestId('actions.confirmation-review.decision-approve').filter({ visible: true });
            const confirm = page.getByTestId('app-shell-confirmation-confirm').filter({ visible: true })
                .or(carriedReview)
                .or(databaseConfirmation).last();
            const review = button('Review');
            const nextApproval = async () => await approve.isVisible() ? approve : await confirm.isVisible() ? confirm
                : await review.isVisible() ? review : null;
            async function settle(next: Locator) {
                for (let step = 0; step < 4; step++) {
                    await next.or(approve).or(confirm).or(review).first().waitFor();
                    if (await next.isVisible()) return;
                    await (await nextApproval())?.click();
                }
                await next.waitFor();
            }
            await openDatabase();
            const setup = page.getByTestId('database-workbench.read-setup.save').filter({ visible: true }).last();
            const consoleTab = button('Console');
            const insights = button('Insights');
            await setup.or(consoleTab).or(insights).first().waitFor();
            if (await consoleTab.isVisible()) await consoleTab.click();
            const editor = page.locator('.monaco-editor,.cm-editor').filter({ visible: true }).last();
            await setup.or(editor).first().waitFor();
            if (await setup.isVisible()) { await setup.click(); await settle(editor); }
            if (journey.kind !== 'retained-preload') await journey.beforeEnable({ target, assertUnchanged, clean });
            await insights.click();
            const enable = button('Enable statistics');
            if (preloadReview) {
                await page.getByRole('tab', { name: 'Statements', exact: true }).filter({ visible: true }).last().click();
                const reviewGroup = page.getByTestId('project-deployments.environment.proposedServiceEdit');
                const revision = (await read()).environment.revision;
                const reviewPreload = page.getByTestId('database-insights.review-statistics-preload').filter({ visible: true });
                await (warmPreload ? reviewPreload : enable).click();
                await settle(page.getByTestId('project-deployments.environment.proposedServiceEdit.diff'));
                const summary = (await reviewGroup.textContent())?.toLowerCase() ?? '';
                for (const expected of ['pg_stat_statements', target.serviceId, 'redeploy']) assert(summary.includes(expected));
                assert.equal((await read()).environment.revision, revision);
                await assertUnchanged();
                report(`${lane}-review-open`, { revision, service: target.serviceId, nativeStateUnchanged: true });
                await page.getByTestId('project-deployments.environment.proposedServiceEdit.confirm').click();
                let successorId: string | undefined;
                await waitFor(async () => {
                    await (await nextApproval())?.click();
                    const release = await active(warmPreload ? revision : undefined);
                    if (!release || release === deploymentId) return false;
                    const successor = await containerFor(release);
                    if (!successor) return false;
                    container = successor;
                    if (!(await preload())) return false;
                    successorId = release;
                    return true;
                }, { context: 'approved Statistics Review replaces the selected PostgreSQL release with preload enabled',
                    timeoutMs: 120_000, failFast: true });
                if (warmPreload) {
                    assert(successorId);
                    assert.equal(await extension(), '1', 'The existing extension survives the successor deployment');
                    assert.equal(await readRetainedStatisticsWitness(native), '1');
                    report('statistics-preload-native-read', { initialDeploymentId: deploymentId, successorId, targetLinkId, nativeCalls: 1 });
                    return;
                }
                assert.equal(await extension(), '0');
                await openDatabase();
                await insights.click();
            } else {
                assert.equal(await carriedReview.isVisible(), false, 'The fixture setup must have no outstanding Review');
            }
            await enable.and(page.locator('[data-testid^="plugin-surface-action-control:"]')).click();
            if (preloadReview) {
                await settle(page.getByText(/^(Top statements|No statements yet\.)/i).filter({ visible: true }).last());
            } else {
                await carriedReview.waitFor({ state: 'visible' });
                await assertUnchanged();
                report('manager carried Review observed', { extensionCount: 0 });
                await carriedReview.click();
            }
            await enable.waitFor({ state: 'hidden' });
            assert.equal(await extension(), '1');
            if (!preloadReview) {
                const failure = page.getByText(/Ask a manager of this Environment|Statistics could not be enabled/i)
                    .or(page.getByRole('alert')).filter({ visible: true }).last();
                assert.equal(await failure.isVisible(), false);
            }
        });
        assert.equal((await read()).environment.dataEditorMode, 'off');
        assert.equal(await preload(), true);
        assert.equal(await extension(), '1');
        if (preloadReview) report(`${lane}-replay-complete`, { editingOff: true, preload: true, extensionCount: 1 });
        else report('manager approved', { editingOff: true, extensionCount: 1, enableRetired: true });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (environmentId) await clean('Environment and Source', async () => {
            assert(environmentId && ownedTargetLinkId, 'Retirement needs the exact disposable Environment link');
            await fixture.retireEnvironment({ environmentId, sourceId: projectSourceId, linkId: ownedTargetLinkId });
        });
        else await clean('Source', async () => {
            const entries = ProjectSourcesListOutputV1Schema.parse(await reviewed('projects.sources.list', { serverId }, false));
            assert(entries.ok);
            const row = entries.sources.find(item => item.id === projectSourceId);
            assert(row?.name === name);
            await reviewed('projects.sources.delete', { serverId, sourceId: projectSourceId, expectedRevision: row.revision }, false);
        });
        report(`${lane}-resources-retired`, { projectSourceId, environmentId, failures: cleanupFailures });
        if (!failed && cleanupFailures.length) throw new Error(`${lane.toUpperCase()} cleanup failed: ${cleanupFailures.join(', ')}`);
    }
}
