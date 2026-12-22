import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
    DATABASE_ACCESS_READ_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1,
} from '@happier-dev/database-protocol';
import { DatabaseFindingBriefBuildResultV1Schema, DatabaseWorktreeTargetV1Schema } from '@happier-dev/plugin-sdk/database';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1, isLocalServiceStopActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionTranscriptGetResultSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { createLocalServiceActionConfirmationNonceV1, LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, TriageSessionHandoffResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { prepareTriageSessionHandoffV1, TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import { readHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionInputForgeEvidenceAttachmentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceV1';

import { buildDatabaseFindingBriefV1 } from '../../../../plugins/database-workbench/src/insights/brief.ts';
import { displayDatabaseStatementShape } from '../../../../plugin-ui/src/components/capture/capturePresentation.ts';
import { databaseAgentAccessLabels } from '../../../../plugins/database-workbench/src/ui/surface/databaseAccessCopy.ts';
import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath.ts';
import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views.ts';
import { declareDatabaseWorkbenchOrdersService, withDatabaseWorkbenchOrdersCapture } from '../databaseWorkbenchOrdersCapture.ts';
import { repoRootDir } from '../paths.ts';
import { prepareDatabaseWorkbenchPostgresService } from '../process/databaseWorkbenchPostgres.ts';
import { resolveAcpSdkTestRuntime } from '../providers/acpSdkTestRuntime.ts';
import { waitFor } from '../timing.ts';
import { selectNewSessionAgent } from '../uiE2e/selectNewSessionAgent.ts';
import { databaseWorkbenchConfiguration, withDatabaseWorkbenchAccount } from './databaseWorkbench.browserCliHarness.mjs';
import { openSelectedWorkbenchCapture, turnOnSelectedWorkbenchCapture } from './databaseWorkbench.mountedCapture.mjs';
import { configureDatabaseWorkbenchReceiptAgent } from './databaseWorkbenchReceiptAgent.mjs';
import { restoreDatabaseWorkbenchBrowserAccount } from './databaseWorkbench.restoreBrowserAccount.mjs';

const config = databaseWorkbenchConfiguration({
    'capture-expiry-only': { type: 'boolean' },
    'native-stats-refusal-only': { type: 'boolean' },
});
const backendId = 'dbw-orders-repair';
const agentLabel = 'DBW Orders repair';
const repairRequest = 'Apply the measured fixture repair.';
const receiptText = 'DBW batched the three order reads in the selected fixture.';
const report = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));

function unwrap(value) {
    return value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
}

function readAttachment(meta) {
    const { pluginId, localId } = TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1;
    const attachments = readHappierStructuredInputV1FromMeta(meta)?.composerAttachments ?? [];
    const selected = attachments.filter(attachment =>
        attachment.attachment.pluginId === pluginId && attachment.attachment.localId === localId);
    assert.equal(selected.length, 1, 'The Session must retain one selected finding');
    return readSessionInputForgeEvidenceAttachmentV1(selected[0].value);
}

function semanticEvidence(evidence) {
    assert(evidence);
    return { ...evidence, items: evidence.items.map(item => ({ ...item, text: JSON.parse(item.text) })) };
}

async function registerRepairAgent(fixture, root, appFile) {
    const { sdkEntry } = resolveAcpSdkTestRuntime(repoRootDir());
    const runtimeLoader = join(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs');
    const provider = fileURLToPath(new URL('./databaseWorkbenchOrdersRepairAgent.mjs', import.meta.url));
    await configureDatabaseWorkbenchReceiptAgent(fixture, { id: backendId, title: agentLabel, args: [
        '--conditions=happier-source', '--import', runtimeLoader, provider, sdkEntry, root, appFile, repairRequest,
    ] });
}

async function verifyCaptureExpiry(act, mounted, workspaceId, serviceName, target, finding) {
    assert.equal(finding.verification.readBefore.action, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1);
    const { source, databaseTarget, traceId, page } = finding.verification.readBefore.input;
    const captureSelection = { source, databaseTarget, traceId, page, findingId: finding.evidenceIdentity };
    assert.equal(captureSelection.source.kind, 'worktree');
    assert.deepEqual(captureSelection.databaseTarget, target);
    const build = async () => DatabaseFindingBriefBuildResultV1Schema.parse(await act(
        DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, { captureSelection }));
    assert((await build()).ok, 'The same exact captured finding must resolve before Clear');
    let expired;
    await mounted(async (page, open) => {
        const capture = await openSelectedWorkbenchCapture({ page, open, workspaceId, serviceName, report });
        await capture.getByTestId('project-services-page-logs-capture-menu').click();
        await page.getByTestId('project-services-page-logs-capture-menu.clear').filter({ visible: true }).click();
        await page.getByText('Clear capture?', { exact: true }).filter({ visible: true }).last().waitFor();
        await page.getByRole('button', { name: 'Clear capture', exact: true }).filter({ visible: true }).last().click();
        await waitFor(async () => {
            expired = await build();
            return !expired.ok;
        }, { context: 'the selected finding expires after the mounted Clear', failFast: true });
    });
    assert.deepEqual(expired, { ok: false, status: 'unavailable', code: 'capture_read_expired', reason: 'trace_expired' });
    const { input } = prepareTriageSessionHandoffV1({ task: 'investigate', configuredActionId: TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1,
        context: { kind: 'databaseFinding', workspace: target.workspace }, evidence: [{ kind: 'databaseFinding', source: { captureSelection } }],
        sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'compose' });
    const result = await act(formatQualifiedPluginActionId(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1), input, { onMachine: false });
    assert.deepEqual(TriageSessionHandoffResultV1Schema.parse(result.handoff), { kind: 'unavailable', reason: 'evidenceInvalid' });
    assert.equal(result.failure.codes[0], expired.code);
    report('f8-investigate-capture-expired', { traceId: captureSelection.traceId,
        findingId: captureSelection.findingId, code: expired.code, reason: expired.reason });
}

async function openDatabaseWorkbench(open, target) {
    const subPath = encodeWorkbenchPageSubPath(target);
    await open(`/plugins/${DATABASE_PLUGIN_ID_V1}/${WORKBENCH_PAGE_VIEW_ID}/${subPath}`);
}

async function openDatabaseInsights({ page, open, target }) {
    await openDatabaseWorkbench(open, target);
    const insights = page.getByRole('button', { name: 'Insights', exact: true })
        .or(page.getByRole('tab', { name: 'Insights', exact: true })).filter({ visible: true }).last();
    await insights.click();
    await page.getByTestId('database.insights.header').waitFor();
}

async function verifyNativeStatsRefusal(mounted, postgres, target) {
    const marker = `dbw_stats_refusal_${randomUUID().replaceAll('-', '')}`;
    const query = `SELECT sum(id) FROM ${marker}`;
    await postgres.sql(`CREATE TABLE ${marker} (id integer);
        INSERT INTO ${marker} VALUES (1);
        ${query};`);
    await mounted(async (page, open) => {
        await openDatabaseInsights({ page, open, target });
        await page.getByRole('tab', { name: 'Statements', exact: true }).filter({ visible: true }).click();
        const statement = page.getByTestId('database-insights-statements')
            .getByRole('button', { name: query, exact: true });
        await statement.click();
        await page.getByTestId('statement-detail-content').waitFor();
        const investigate = page.getByRole('button', { name: 'Ask for investigation', exact: true }).filter({ visible: true });
        await investigate.waitFor();
        const draft = page.getByTestId('new-session-composer-input').filter({ visible: true });
        assert.equal(await draft.count(), 0);
        await postgres.sql('DROP EXTENSION pg_stat_statements');
        assert.equal((await postgres.sql("SELECT COUNT(*) FROM pg_extension WHERE extname='pg_stat_statements'")).trim(), '0');
        await investigate.click();
        await page.getByRole('button', { name: 'Details', exact: true }).filter({ visible: true }).last().click();
        const reason = 'database_stats_unavailable (extension_missing)';
        await page.getByText(reason, { exact: true }).filter({ visible: true }).waitFor();
        assert.equal(await draft.count(), 0);
        report('f8-investigate-native-stats-refusal', { reason, draftOpened: false });
    });
}

async function run(fixture, postgres) {
    const { accountId, homeId, installationId, signed, testDir } = fixture;
    const { machineId } = signed;
    const root = join(testDir, 'worktree');
    let managedPostgres;
    let sessionId;
    let failed = false;
    let browserRestored = false;
    const mounted = exercise => fixture.browserStep(async (page, open) => {
        if (!browserRestored) {
            await restoreDatabaseWorkbenchBrowserAccount({ fixture, page, open });
            browserRestored = true;
        }
        await exercise(page, open);
    }, { restoreAccount: !browserRestored });
    const failures = [];
    async function clean(label, cleanup) {
        try {
            await cleanup();
        } catch (error) {
            failures.push(label);
            report('f8-fixture-cleanup-step-failed', { label, error: error?.name, code: error?.code });
        }
    }
    const act = async (id, input, { change = false, onMachine = true, wait = false } = {}) => {
        const result = fixture.action(id, input, { change, onMachine, wait });
        return unwrap(change ? await fixture.reviewed(id, result,
            admitted => Object.entries(input).every(([key, value]) => isDeepStrictEqual(admitted?.[key], value))) : await result);
    };
    const launcher = (id, input, options) => {
        if (!isLocalServiceStopActionIdV1(id)) return act(id, input, options);
        const request = { ...input, confirmationNonce: 'fixture' };
        return act(id, { ...request, confirmationNonce: createLocalServiceActionConfirmationNonceV1(request) }, options);
    };
    try {
        const opened = OpenProjectResultV1Schema.parse(await act('projects.open', {
            serverId: homeId, machineId, source: { kind: 'folder', path: root }, materialization: { kind: 'attach' },
        }, { change: true, wait: true }));
        assert(opened.kind === 'opened' && opened.facts);
        const listed = await act('localServices.launcher.snapshot', { machineId, workspaceRoot: root });
        const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(listed?.snapshot ?? listed);
        const service = snapshot.targets.find(row => row.declaration?.selection.kind === 'manifest'
            && row.declaration.selection.name === 'postgres');
        assert(service?.workspace && service.declaration);
        const started = DaemonLocalServiceLauncherStartResponseV1Schema.parse(await act(LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, {
            machineId, targetId: service.id, workspace: service.workspace, declaration: service.declaration,
        }, { change: true, wait: true }));
        assert.equal(started.status, 'succeeded');
        assert(started.currentTarget);
        managedPostgres = started.currentTarget;
        await postgres.ready();
        const scope = {
            kind: 'worktree', accountId, installationId, projectKey: opened.facts.projectKey, workspace: opened.workspace,
        };
        const workspaceId = opened.workspace.workspaceId;
        if (config.values['native-stats-refusal-only']) {
            const target = DatabaseWorktreeTargetV1Schema.parse({ ...scope,
                source: { kind: 'service', serviceId: service.id, variable: 'DATABASE_URL' },
            });
            await verifyNativeStatsRefusal(mounted, postgres, target);
            return;
        }

        await withDatabaseWorkbenchOrdersCapture({
            root, launcher, scope,
            invoke: act,
            enableCapture: service => mounted((page, open) => turnOnSelectedWorkbenchCapture({
                page, open, workspaceId, ...service, asksFirst: false, report,
            })),
            async grantRead(target) {
                const readAccess = () => act(DATABASE_ACCESS_READ_ACTION_ID_V1, { target });
                const { agentAccess } = await readAccess();
                if (agentAccess === 'read') return;
                const labels = databaseAgentAccessLabels((_key, fallback) => fallback);
                assert(labels[agentAccess], 'Workbench must report the selected Agent access level');
                await mounted(async (page, open) => {
                    await openDatabaseWorkbench(open, target);
                    await page.getByRole('button', { name: /^(Read only|Can edit)$/u }).filter({ visible: true }).last().click();
                    const agents = page.getByRole('button', { name: `Agents: ${labels[agentAccess]}`, exact: true }).filter({ visible: true });
                    await agents.click();
                    await page.getByText(labels.read, { exact: true }).filter({ visible: true }).last().click();
                    await page.getByRole('button', { name: 'Save', exact: true }).filter({ visible: true }).last().click();
                    const review = page.getByTestId('actions.confirmation-review.modal').filter({
                        has: page.getByText('Change access to this database?', { exact: true }), visible: true,
                    });
                    await review.getByTestId('actions.confirmation-review.decision-approve').click();
                    await waitFor(async () => (await readAccess()).agentAccess === 'read', {
                        context: 'the selected Workbench grants agents read access', failFast: true,
                    });
                });
            },
        }, async ({ appFile, serviceName, target, findings, measureRepair }) => {
            if (config.values['capture-expiry-only']) {
                await verifyCaptureExpiry(act, mounted, workspaceId, serviceName, target, findings[0]);
                return;
            }
            await registerRepairAgent(fixture, root, appFile);
            const briefs = findings.map(finding => buildDatabaseFindingBriefV1(finding));
            let attachedEvidence;
            await mounted(async (page, open) => {
                await openDatabaseInsights({ page, open, target });
                await page.getByRole('tab', { name: 'Queries', exact: true }).filter({ visible: true }).click();
                const group = page.getByTestId('telemetry.capture.queryGroups').getByLabel(/Likely N\+1, (?:GET )?\/orders$/)
                    .filter({ hasText: displayDatabaseStatementShape(findings[0].normalizedShape) });
                await group.press('Enter');
                const investigate = page.getByRole('button', { name: 'Ask for investigation', exact: true }).filter({ visible: true });
                const count = page.getByText('3 executions in this request', { exact: true }).filter({ visible: true });
                await investigate.or(count).first().waitFor();
                if (!await investigate.isVisible()) await page.getByRole('button').filter({ has: count }).click();
                const investigationStarted = performance.now();
                await investigate.click();
                const composer = page.getByTestId('new-session-composer-input').filter({ visible: true });
                const badge = page.getByTestId('agent-input-attachment-rail-viewport').filter({ visible: true })
                    .getByText(findings[0].title, { exact: true });
                await badge.waitFor();
                const draft = await composer.evaluate(element => element instanceof HTMLTextAreaElement ? element.value : element.innerText);
                const brief = briefs.find(candidate => draft.includes(candidate.text));
                assert(brief, 'The configured draft must contain the selected Capture finding');
                report('f8-investigate-draft-visible', { elapsedMs: Math.round(performance.now() - investigationStarted),
                    inputBytes: Buffer.byteLength(brief.text) });
                attachedEvidence = brief.evidence;
                await selectNewSessionAgent({ page, agentId: backendId, label: agentLabel });
                await composer.press('Control+End');
                await page.keyboard.insertText('\n\n' + repairRequest);
                await badge.waitFor();
                const sendStarted = performance.now();
                await page.getByTestId('new-session-composer-send').filter({ visible: true }).click();
                await page.getByTestId('new-session-docked-open').filter({ visible: true }).click();
                await page.waitForURL(url => /^\/session\/[^/]+$/u.test(url.pathname));
                sessionId = decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1));
                await page.getByText(receiptText, { exact: true }).filter({ visible: true }).last().waitFor();
                report('f8-investigate-receipt-visible', { sessionId, elapsedMs: Math.round(performance.now() - sendStarted) });
            });

            assert(sessionId && attachedEvidence);
            const transcript = SessionTranscriptGetResultSchema.parse(await act(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, {
                sessionId, roles: ['user'], includeStructuredPayload: true, includeRaw: true, includeMeta: true,
            }, { onMachine: false }));
            assert(transcript.ok && !('projection' in transcript));
            const inputs = transcript.items.filter(message => message.text?.includes(repairRequest));
            assert.equal(inputs.length, 1);
            assert.deepEqual(semanticEvidence(readAttachment(inputs[0].raw?.meta)), semanticEvidence(attachedEvidence));
            report('f8-investigate-n-plus-one-repaired', { sessionId, ...(await measureRepair()) });
            await verifyCaptureExpiry(act, mounted, workspaceId, serviceName, target, findings[0]);
        });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (sessionId) await clean('stop investigation Session', () =>
            fixture.cli('stop-investigation', ['session', 'stop', sessionId, '--server-id', signed.serverId]));
        if (managedPostgres) await clean('stop PostgreSQL', async () => {
            const stopped = await launcher('localServices.actions.stopManaged', {
                requestId: randomUUID(), action: 'stop_managed', target: managedPostgres, force: false,
            }, { change: true });
            const result = LocalServiceActionResultV1Schema.parse(stopped);
            assert.equal(result.status, 'succeeded', result.reasonCode);
        });
        await clean('remove owned PostgreSQL resources', postgres.cleanup);
        if (failures.length) {
            report('f8-fixture-cleanup-failed', { failures });
            if (!failed) throw new Error('F8 fixture cleanup failed');
        }
    }
}

if (config.values['check-config']) report('configuration-ok', { journey: 'f8-investigate' });
else {
    let postgres;
    await withDatabaseWorkbenchAccount(config, fixture => run(fixture, postgres), {
        ...(config.values['native-stats-refusal-only'] ? {} : { machineSignIn: 'recovery' }),
        async prepareDaemonEnv(testDir) {
            const root = join(testDir, 'worktree');
            await mkdir(root);
            postgres = await prepareDatabaseWorkbenchPostgresService(root);
            if (!config.values['native-stats-refusal-only']) await declareDatabaseWorkbenchOrdersService(root);
            return { ...postgres.clientEnv, PGPASSWORD: undefined };
        },
    });
}
