import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { normalizePlainSessionRow } from '@/sync/domains/session/normalizePlainSessionRow';
import { storage } from '@/sync/domains/state/storage';
import '@/sync/syncEngine';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

import { registerSessionListingRoutes } from '../../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '../../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { fetchAutomationAccountCurrentnessWitnessTx } from '../../../../../server/sources/app/automations/automationAccountCurrentness';
import { createPresentUserSessionAccessAuthentication } from '../../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { createOrRejoinLayout1SessionByTag } from '../../../../../server/sources/app/session/create/createOrRejoinLayout1SessionByTag';
import { prepareLayout1SessionCreate } from '../../../../../server/sources/app/session/create/prepareLayout1SessionCreate';
import { admitWorkflowRun } from '../../../../../server/sources/app/workflows/workflowRunService';
import { db } from '../../../../../server/sources/storage/db';
import { inTx } from '../../../../../server/sources/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { materializeWorkflowAcceptedSnapshotFixture } from '../../../../../server/sources/testkit/workflowAcceptedSnapshot';

import { projectSessionCrewTree } from './projectSessionCrewTree';
import { SessionCrewTree } from './SessionCrewTree';
import { toWorkReportSessionSource } from './sessionWorkSources';
import { WorkGoOnLine } from './WorkGoOnLine';
import { groupWorkByState, projectWork, readWorkSessionKey } from './workProjection';
import { WorkStandstillNote } from './WorkStandstillNote';
import { useWorkStops, WorkStopsProvider, type WorkStops } from './workStops';

const boundary = vi.hoisted(() => ({ stop: vi.fn(), confirm: vi.fn(), outbound: vi.fn(), line: vi.fn() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: boundary.confirm } }).module);
vi.mock('@/components/sessions/actions/sessionActionExecution', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/sessions/actions/sessionActionExecution')>(),
    executeSessionLifecycleAction: boundary.stop,
}));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => boundary.outbound,
}));
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(),
    persistSessionEventMessage: boundary.line,
}));

const serverId = 'step-work-home';
const initial = storage.getState();
let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-work-stops-', env: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    } });
    app = createAuthenticatedTestApp();
    registerSessionListingRoutes(app);
    await app.ready();
}, 180_000);
beforeEach(() => {
    boundary.stop.mockReset().mockResolvedValue({ success: true, stopped: true });
    boundary.confirm.mockReset().mockResolvedValue(true);
    boundary.outbound.mockReset().mockResolvedValue({ ok: true, result: { status: 'accepted', localId: 'continued' } });
    boundary.line.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
    await standardCleanup();
    storage.setState(initial, true);
});
afterAll(async () => {
    await app?.close();
    await database?.close();
});

type Turn = 'in_progress' | 'cancelled' | 'failed';
type Worker = Readonly<{ id: string; name: string }>;
function sessionMetadata(name: string, hold?: ReturnType<typeof buildSessionStopHoldV1>) {
    const metadata = { path: '/repo', host: 'runner', flavor: 'claude', claudeSessionId: 'native-' + name,
        summary: { text: name, updatedAt: Date.now() },
        ...(hold?.kind === 'hold' ? { sessionExplicitStopV1: hold.stop } : {}) };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Invalid Session metadata');
    return { metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })), ownerMetadata: { t: 'plain' as const, v: owner.ownerMetadata } };
}

async function setup({ ordinary = false, stepLead = false, failed = false } = {}) {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId, metadata: '{}' } });
    const authentication = createPresentUserSessionAccessAuthentication({ env: process.env });
    const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, accountId));
    if (!accountCurrentness) throw new Error('Plain Account unavailable');
    async function create(name: string, options: { step?: boolean; lead?: Worker } = {}): Promise<Worker> {
        const { step, lead } = options;
        const runId = step ? crypto.randomUUID() : null;
        if (runId) {
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                    blocks: [{ kind: 'step', id: 'step', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
                context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            });
            await admitWorkflowRun({ accountId, runId, machineId: machine.id, origin: { kind: 'direct' },
                accountCurrentness: accountCurrentness!,
                acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot,
                })) });
            await db.automationRun.update({ where: { id: runId }, data: {
                state: 'running', claimedByMachineId: machine.id, attempt: 1, workflowCustodyState: 'pending',
            } });
        }
        const prepared = prepareLayout1SessionCreate({
            accountId, tag: name, ...sessionMetadata(name), agentState: null, dataEncryptionKey: null,
            requestedEncryptionMode: 'plain', requestedStorageState: undefined, organizationPlacement: undefined,
            accountEncryptionMode: 'plain', storagePolicy: 'optional', defaultAccountMode: 'plain',
            ...(runId ? { originKind: 'run_step', originRunId: runId } : lead ? { originKind: 'session' } : {}),
            ...(lead ? { manager: { sessionId: lead.id }, originSessionId: lead.id } : {}),
        });
        if (!prepared.ok) throw new Error('Invalid Session creation: ' + JSON.stringify(prepared));
        const result = await createOrRejoinLayout1SessionByTag(prepared.prepared, authentication);
        if (result.kind !== 'created') throw new Error('Session was not created: ' + result.kind);
        if (runId) {
            const run = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
            expect(run.producedSessionId).toBe(result.session.id);
        }
        return { id: result.session.id, name };
    }
    const lead = await create('Lead', { step: stepLead });
    const step = await create('Workflow step', { step: true, lead });
    const helpers = ordinary ? [step, await create('Ordinary helper', { lead })] : [step];
    const binding = { scope: { serverId, accountId }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) } as React.ComponentProps<typeof WorkStopsProvider>['binding'];

    // Runtime reports turn and holder updates. Home's real detail route supplies the stored Session,
    // including the Run origin established by creation and never supplied by this UI test.
    async function setTurn(worker: Worker, status: Turn) {
        const now = new Date();
        const hold = status === 'cancelled' ? buildSessionStopHoldV1({ rawSession: { id: worker.id }, executionAuthority: 'present_user',
            stopIntent: 'explicit_stop', requestId: 'stop-' + worker.id, requestedAtMs: now.getTime() }) : undefined;
        const content = sessionMetadata(worker.name, hold);
        await db.session.update({ where: { id: worker.id }, data: {
            active: status !== 'cancelled', lastActiveAt: now, latestTurnStatus: status, latestTurnId: 'turn-' + worker.id,
            latestTurnStatusObservedAt: BigInt(now.getTime()), metadata: content.metadata, ownerMetadata: JSON.stringify(content.ownerMetadata),
        } });
    }
    async function read(worker: Worker): Promise<Session> {
        const response = await app.inject({ method: 'GET', url: '/v2/sessions/' + worker.id + '?accessProjectionVersion=1',
            headers: { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': accountId } });
        expect(response.statusCode, response.body).toBe(200);
        return normalizePlainSessionRow(V2SessionByIdResponseSchema.parse(response.json()).session, { serverId, accountMode: 'plain' });
    }
    await setTurn(lead, 'in_progress');
    await Promise.all(helpers.map(helper => setTurn(helper, failed ? 'failed' : 'in_progress')));

    let work: WorkStops;
    function ObserveWork() { work = useWorkStops(); return null; }
    async function panel() {
        const [leadSession, ...sessions] = await Promise.all([lead, ...helpers].map(read));
        await act(async () => {
            storage.setState({ sessions: Object.fromEntries([leadSession, ...sessions].map(session => [session.id, session])) });
        });
        const now = Date.now();
        const projection = projectWork({
            sessionId: lead.id, serverId, accountId, reportSessions: sessions.map(session => toWorkReportSessionSource(session, now)),
            agentEntries: [], managedRuns: [], workflowHeadlineRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: entry => entry.status, describeProgress: ({ completed, total }) => completed + ' of ' + total,
        });
        const groups = groupWorkByState(projection);
        const roles = helpers.map(worker => ({ rowId: worker.id, as: 'session' as const, label: worker.name, job: 'Do the work' }));
        const tree = projectSessionCrewTree({ rows: roles, groups,
            rowIdByItemKey: new Map(helpers.map(worker => [readWorkSessionKey(worker.id), worker.id])) });
        const leadStatus = resolveWorkStatusTone({ kind: 'session', facts: toWorkReportSessionSource(leadSession, now).statusFacts });
        return <WorkStopsProvider sessionId={lead.id} binding={binding} rows={new Map(projection.sessions.map(row => [row.key, row]))} leadStatus={leadStatus}>
            <ObserveWork />
            <SessionCrewTree inner={tree.roots} groups={groups} title="Crew" sessionId={lead.id} serverId={serverId} presented reportsRead leadStatus={leadStatus}
                roles={snapshotSessionRolesAtSpawnV1({ roles: {}, crew: { source: { kind: 'account' }, rows: roles } })}
                onPressWaiting={() => {}} onOpenItem={() => {}} readRun={() => null} renderArchivedAction={() => null} />
            <WorkGoOnLine groups={groups} />
            <WorkStandstillNote />
        </WorkStopsProvider>;
    }
    const screen = await renderScreen(await panel());
    async function end(...workers: Worker[]) {
        await Promise.all(workers.map(worker => setTurn(worker, 'cancelled')));
        await screen.update(await panel());
    }
    return { screen, lead, step, helpers, end, work: () => work };
}

const stopTargets = () => boundary.stop.mock.calls.map(([, id]) => id);
const outboundTargets = () => boundary.outbound.mock.calls.map(([, { sessionId }]) => sessionId);

it('Go on all sends its one continuation to the ordinary helper and names only that helper in the lead chat', async () => {
    const { screen, lead, step, helpers: [, ordinary], end } = await setup({ ordinary: true, stepLead: true });
    await screen.pressByTestIdAsync('session-crew-stop-all');
    expect(stopTargets().sort()).toEqual([lead.id, step.id, ordinary!.id].sort());
    await end(lead, step, ordinary!);
    await screen.pressByTestIdAsync('session-crew-go-on');
    expect(outboundTargets()).toEqual([ordinary!.id]);
    expect(boundary.line).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: lead.id, data: expect.objectContaining({
        sessionWorkEventV1: expect.objectContaining({ kind: 'went_on', helpers: [{ sessionId: ordinary!.id, name: ordinary!.name }] }),
    }) }));
});

it('keeps stopped steps stopped without a Go on control or a promise to start them', async () => {
    const { screen, lead, step, end, work } = await setup({ stepLead: true });
    await screen.pressByTestIdAsync('session-crew-stop-all');
    await end(lead, step);
    expect(screen.findHostByTestId('session-work-standstill')).not.toBeNull();
    expect.soft(Boolean(screen.findHostByTestId('session-work-standstill-go-on'))).toBe(false);
    expect.soft(Boolean(screen.findHostByTestId('session-crew-go-on'))).toBe(false);
    expect.soft(Boolean(screen.findHostByTestId('session-work-go-on'))).toBe(false);
    expect.soft(work().standstill?.stoppedCount).toBe(2);
    expect.soft(screen.getTextContent()).toContain(t('stepIn.madeIsKept'));
    expect.soft(screen.getTextContent()).not.toContain(t('stepIn.standsStillBody'));
});

it('repeats an unanswered Stop for the Workflow step and still offers Go on for the ordinary row', async () => {
    const { screen, step, helpers: [, ordinary], end, work } = await setup({ ordinary: true });
    boundary.stop.mockImplementation(async (_action: string, id: string) => {
        if (id === step.id && stopTargets().filter(target => target === step.id).length === 1) throw new Error('connection lost');
        return { success: true, stopped: true };
    });
    const stepKey = readWorkSessionKey(step.id);
    await act(async () => work().stopAll([stepKey, readWorkSessionKey(ordinary!.id)]));
    await act(async () => work().retry([stepKey]));
    expect(stopTargets().filter(id => id === step.id)).toHaveLength(2);
    await end(step, ordinary!);
    expect.soft(Boolean(screen.findHostByTestId('session-crew-go-on:' + readWorkSessionKey(step.id)))).toBe(false);
    expect(screen.findHostByTestId('session-crew-go-on:' + readWorkSessionKey(ordinary!.id))).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('stepIn.goOn', { name: ordinary!.name }));
});

it('Try again leaves a failed Workflow step to its Run and still sends to an ordinary failed helper', async () => {
    const { step, helpers: [, ordinary], work } = await setup({ ordinary: true, failed: true });
    const keys = [step, ordinary!].map(worker => readWorkSessionKey(worker.id));
    expect.soft([...work().failedHelpers.keys()]).toEqual([keys[1]]);
    await act(async () => { await work().tryAgain(keys); });
    expect(outboundTargets()).toEqual([ordinary!.id]);
});
