import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { act } from 'react-test-renderer';
import { randomUUID } from '@/platform/randomUUID';
import { DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1 } from '@happier-dev/database-protocol';

// Network, platform and navigation are boundaries; Artifact storage and presentation stay real.
installApprovalCommonModuleMocks();
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { ApprovalDetailScreen } = await import('./ApprovalDetailScreen');
const { LocalServiceCaptureView } = await import('@/components/sessions/localServices/LocalServiceCaptureView');
const { TelemetryCaptureFixtureProvider } = await import('@/dev/testkit/fixtures/telemetryCaptureFixtures');
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');
// The first decision loads the Action executor graph; load it here so that import is not charged to the press.
await import('@/sync/ops/actions/defaultActionExecutor');
const decisionPath = `/v1/actions/${APPROVAL_REQUEST_DECIDE_ACTION_ID_V1}`;
const decisionSpec = getActionSpec(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1);

function servePluginDecision(serverId: string, respond: (request: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>)
    => HomeDomainAnswer | Promise<HomeDomainAnswer>) {
    account.home.answer(serverId, `POST ${decisionPath}`, {
        select: body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(request.target).toEqual({ kind: 'machine', machineId: 'machine-exact' });
            decisionSpec.inputSchema.parse(request.input);
            return respond(request);
        },
    });
}

function decisionRequests() {
    return account.home.requestsFor(decisionPath).map(request => ({
        home: request.serverUrl,
        input: ExternalActionRequestEnvelopeV1Schema.parse(request.input).input,
    }));
}

function acceptedDecision(decision: 'approve' | 'reject') {
    return (request: ReturnType<typeof ExternalActionRequestEnvelopeV1Schema.parse>) => ({
        body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: decisionSpec.id, requestId: request.requestId,
            execution: { ok: true, result: { ok: true, status: decision === 'approve' ? 'approved' : 'rejected' } } }),
    });
}

async function persistPluginApproval(serverId: string, artifactId: string,
    request: ReturnType<typeof TargetActionApprovalRequestV1Schema.parse>) {
    // A daemon-created approval has no deciding-device revision provenance.
    const created = await account.home.artifacts(serverId).handle('/v1/artifacts', {
        method: 'POST', body: JSON.stringify({ id: artifactId,
            header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(request)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }),
    });
    expect(created?.ok).toBe(true);
}

/** Persist at the HTTP boundary so exact reads and startup list sync see the same record. */
async function storePluginApproval(request: ReturnType<typeof TargetActionApprovalRequestV1Schema.parse>): Promise<string> {
    const artifactId = randomUUID();
    await persistPluginApproval(account.serverId, artifactId, request);
    const { captureActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureActionAccountContext(account.serverId);
    try {
        const artifact = await context.fetchArtifact(artifactId);
        if (!artifact) throw new Error('Expected the persisted plugin approval');
        storage.getState().updateArtifact(artifact);
        return artifactId;
    } finally { context.dispose(); }
}

it('restarts the selected Capture service once after the held Configure executes', async () => {
    const { serverId, accountId } = await account.restore({ currentAccount: true, machines: [createMachineFixture({ id: 'machine-exact' })] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the mounted Capture Account');
    const project = { serverId, machineId: 'machine-exact', projectId: 'billing-api' };
    const worktree = { ...project, workspaceId: 'checkout-main' };
    const source = { kind: 'worktree', ...worktree };
    const configure = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'system' }, requestedSurface: 'ui',
        qualifiedActionId: DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, input: { project, enabled: true },
        secretInputPaths: [], inputFields: [], summary: 'Turn on Capture',
        sourceCustody: { kind: 'development', registeredRootId: 'telemetry-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        replayPlacement: { serverId, machineId: project.machineId },
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
            serverId, accountId, machineId: project.machineId, actionId: 'action.invoke', requestId: 'capture-configure' },
    });
    const artifactId = await storePluginApproval(configure);
    let enabled = false;
    const run = vi.fn(async () => ({ status: 'succeeded' }));
    const screen = await renderScreen(<AppPresentationPlatformProvider><TelemetryCaptureFixtureProvider invoke={async call => {
        if (call.actionId === DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1) {
            return { kind: 'approval_request_created', artifactId, actionId: call.actionId };
        }
        if (call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1) {
            return { ok: true, source, coverage: { lostObservations: 0, reason: null }, enabled };
        }
        return { ok: true, source, items: [] };
    }}>
        <LocalServiceCaptureView lifetime={lifetime} worktree={{ ...worktree, rootPath: '/srv/billing-api' }} view="logs" active machineName="Laptop" onShowServers={() => {}}
            testID="capture" restartSelectedService={{ name: 'Billing API', run }} />
    </TelemetryCaptureFixtureProvider></AppPresentationPlatformProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('capture-turn-on')).not.toBeNull());
    await screen.pressByTestIdAsync('capture-turn-on');
    await vi.waitFor(() => expect(screen.findByTestId('capture-approval')).not.toBeNull());
    expect(run).not.toHaveBeenCalled();

    const executed = TargetActionApprovalRequestV1Schema.parse({ ...configure,
        status: 'executed', updatedAtMs: 3, decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 3, ok: true, result: { ok: true, enabled: true } },
    });
    // The remote daemon commits the effect. Publish its Artifact through the same sync store as a push.
    enabled = true;
    const approval = storage.getState().artifacts[artifactId];
    if (!approval?.isDecrypted) throw new Error('Expected the decrypted open Configure Artifact');
    await act(async () => storage.getState().updateArtifact({ ...approval, headerVersion: approval.headerVersion + 1,
        bodyVersion: (approval.bodyVersion ?? 1) + 1, header: buildTargetActionApprovalArtifactHeaderV1(executed),
        body: JSON.stringify(executed) }));
    await vi.waitFor(() => expect(screen.findByTestId('capture-approval')).toBeNull());
    expect(run).toHaveBeenCalledTimes(1);
});

it.each([undefined, 'srv_other_home'])('withholds plugin decisions when its replay Home is unresolved (%s)', async serverIdentityId => {
    await account.restore({ serverIdentityId: 'srv_plugin_home', machines: [createMachineFixture({ id: 'machine-exact' })] });
    const request = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent',
        qualifiedActionId: 'acme.publisher/actions/releases/publish', input: { releaseTag: 'v1' }, secretInputPaths: [], inputFields: [{ path: 'releaseTag', title: 'Release tag' }],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish release notes',
        replayPlacement: { serverId: 'stack_agent-qa-prs-issues__id_default', machineId: 'machine-exact' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
            serverId: 'stack_agent-qa-prs-issues__id_default', ...(serverIdentityId ? { serverIdentityId } : {}), accountId: 'account-a',
            machineId: 'machine-exact', actionId: 'action.invoke', requestId: 'unresolved-plugin-home' },
    });
    const artifactId = await storePluginApproval(request);
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} serverId={account.serverId} />);
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(true);
    expect(screen.findByTestId('approvals.reject')?.props.disabled).toBe(true);
});

it('names the design and everybody who could then see its pictures', async () => {
    await account.restore({ serverIdentityId: 'srv_plugin_home', machines: [createMachineFixture({ id: 'machine-exact' })] });
    const artifactId = await storePluginApproval(TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent',
        qualifiedActionId: 'happier.design/actions/built/save', input: {}, secretInputPaths: [], inputFields: [],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Keep pictures',
        replayPlacement: { serverId: 'cli-A', machineId: 'machine-exact' },
        designBuildReview: { designTitle: 'Breakfast mug', buildNumber: 1, pictureCount: 2, sizeNames: ['Desktop', 'Mobile'], readerCount: 132,
            readers: [{ kind: 'team', name: 'Little Kiln', memberCount: 6 }, { kind: 'guest', name: 'Mia Berger' }] },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
            serverId: 'cli-A', serverIdentityId: 'srv_plugin_home', accountId: 'account-a',
            machineId: 'machine-exact', actionId: 'action.invoke', requestId: 'design-pictures' },
    }));
    const text = (await renderScreen(<ApprovalDetailScreen artifactId={artifactId} serverId={account.serverId} />)).getTextContent();
    // This harness prints text keys: the design's own question, its readers and the ones Home only counted.
    for (const key of ['title', 'readers', 'everybodyAt', 'guest', 'more', 'detail']) expect(text).toContain(`approvals.designBuildPictures.${key}`);
});

it.each(['refused', 'lost', 'settled-success'] as const)('shows the settled plugin effect after a %s decision response without replaying it', async response => {
    await account.restore({ currentAccount: true, serverIdentityId: 'srv_plugin_home', machines: [createMachineFixture({ id: 'machine-exact' })] });
    const request = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        qualifiedActionId: 'acme.publisher/actions/releases/publish', input: { releaseTag: 'v1' }, secretInputPaths: [], inputFields: [{ path: 'releaseTag', title: 'Release tag' }],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish release notes',
        replayPlacement: { serverId: 'cli-A', machineId: 'machine-exact' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
            serverId: 'cli-A', serverIdentityId: 'srv_plugin_home', accountId: 'account-a',
            machineId: 'machine-exact', actionId: 'action.invoke', requestId: 'plugin-settled-failure' },
    });
    const artifactId = await storePluginApproval(request);
    servePluginDecision(account.serverId, async decision => {
        expect(decision.input).toEqual({ artifactId, decision: 'approve', serverIdentityId: 'srv_plugin_home', originServerId: 'cli-A' });
        const settled = TargetActionApprovalRequestV1Schema.parse({ ...request,
            status: response === 'settled-success' ? 'executed' : 'failed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: response === 'settled-success' ? { executedAtMs: 3, ok: true, result: { published: true } }
                : { executedAtMs: 3, ok: false, errorCode: 'provider_connection_invalid', error: 'provider_connection_invalid', effectAttempted: false } });
        // Only the remote daemon settles the Artifact. A lost response is the Home relay's empty 502.
        const committed = await account.home.artifacts(account.serverId).handle(`/v1/artifacts/${artifactId}`, {
            method: 'POST', body: JSON.stringify({ expectedHeaderVersion: 1, expectedBodyVersion: 1,
                header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(settled)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(settled) }),
            }),
        });
        expect(committed?.ok).toBe(true);
        expect(await committed?.json()).toMatchObject({ success: true });
        return response === 'refused'
            ? { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: decisionSpec.id, requestId: decision.requestId,
                execution: { ok: false, errorCode: 'plugin_action_outcome_unknown', error: 'Plugin action invocation was aborted' } }) }
            : { status: 502 };
    });
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    await screen.pressByTestIdAsync('approvals.approve');
    const { Modal } = await import('@/modal');
    expect(decisionRequests()).toHaveLength(1);
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(Modal.alert).not.toHaveBeenCalled();
    if (response === 'settled-success') {
        expect(screen.getTextContent()).toContain('approvals.status.executed');
    } else {
        const text = screen.getTextContent();
        // The receipt proves that nothing was attempted.
        expect(text.split('approvals.status.notRun')).toHaveLength(2);
        expect(text).not.toContain('approvals.status.failed');
        const { presentProviderError } = await import('@/providers/connection/errorPresentation');
        expect(text).toContain(presentProviderError('provider_connection_invalid').descriptionKey);
    }
});

it.each(['rejected', 'accepted'] as const)('reads where a plugin Action\u2019s answer went (%s) and offers to send only a lost one again', async status => {
    const { accountId } = await account.restore({ currentAccount: true, serverIdentityId: 'srv_plugin_home',
        machines: [createMachineFixture({ id: 'machine-exact' })] });
    const execution = { executedAtMs: 3, ok: false, errorCode: 'ticket_closed', error: 'ticket_closed' };
    const artifactId = await storePluginApproval(TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'failed', createdAtMs: 1, updatedAtMs: 3,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: 'acme.tickets/actions/write',
        input: {}, secretInputPaths: [], inputFields: [], summary: 'Write a ticket',
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        replayPlacement: { serverId: 'asking-home', machineId: 'machine-exact', defaultSessionId: 'asking-session' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'asking-home',
            serverIdentityId: 'srv_plugin_home', accountId, machineId: 'machine-exact', sessionId: 'asking-session', actionId: 'action.invoke',
            requestId: 'write-ticket', caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 } },
        decision: { kind: 'approve', decidedAtMs: 2 }, execution,
        delivery: status === 'accepted' ? { status, localId: 'approval-result:ask' }
            : { status, code: 'session_input_target_unavailable' },
    }));
    servePluginDecision(account.serverId, request => ({ body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1,
        actionId: decisionSpec.id, requestId: request.requestId,
        execution: { ok: true, result: { ok: true, status: 'failed', execution } } }) }));
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    expect(screen.getTextContent()).toContain(status === 'accepted' ? 'session.askRecord.sent' : 'session.askRecord.notSent');
    if (status === 'accepted') {
        expect(screen.findByTestId('approvals.result-send-again')).toBeNull();
        return;
    }
    await screen.pressByTestIdAsync('approvals.result-send-again');
    await vi.waitFor(() => expect(decisionRequests().map(({ input }) => input)).toEqual([
        { artifactId, decision: 'approve', serverIdentityId: 'srv_plugin_home', originServerId: 'asking-home' }]));
    // The earlier failure of the run is not a failure of this press.
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
});

it.each(['home unavailable', 'held by its computer', 'executing'] as const)('offers Retry only for an approved request that never ran (%s)', async scenario => {
    const { accountId } = await account.restore({ currentAccount: true, serverIdentityId: 'srv_plugin_home',
        machines: [createMachineFixture({ id: 'machine-exact' })] });
    const read = (fields: Record<string, unknown>) => TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', createdAtMs: 1, createdBy: { surface: 'agent' }, requestedSurface: 'agent',
        qualifiedActionId: 'happier.design/actions/screenshot', input: {}, secretInputPaths: [], inputFields: [],
        sourceCustody: { kind: 'development', registeredRootId: 'design-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Capture Design',
        replayPlacement: { serverId: 'capture-home', machineId: 'machine-exact' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'capture-home',
            serverIdentityId: 'srv_plugin_home', accountId, machineId: 'machine-exact', actionId: 'action.invoke',
            requestId: 'judge/capture/0', caller: { kind: 'workflowRun', runId: 'judge',
                authorization: { principal: { kind: 'api', accountId, principalId: accountId, credentialId: 'workflow-pat' },
                    admittedPermissionCeiling: 'default' } } },
        ...(scenario === 'held by its computer' ? { approvalInputCustody: 'live_only' } : {}), ...fields });
    const decision = { kind: 'approve', decidedAtMs: 2 };
    const artifactId = await storePluginApproval(scenario === 'executing' ? read({ status: 'executing', updatedAtMs: 2, decision })
        : read({ status: 'open', updatedAtMs: 1 }));
    let version = 1;
    servePluginDecision(account.serverId, async request => {
        // The first press is saved while the requester's Home does not answer; the second one runs.
        const unavailable = version === 1;
        const execution = { executedAtMs: 3, ok: true, result: { captured: true } };
        const next = unavailable ? read({ status: 'approved', updatedAtMs: 2, decision })
            : read({ status: 'executed', updatedAtMs: 3, decision, execution });
        const committed = await account.home.artifacts(account.serverId).handle(`/v1/artifacts/${artifactId}`, {
            method: 'POST', body: JSON.stringify({ expectedHeaderVersion: version, expectedBodyVersion: version,
                header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(next)),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(next) }) }),
        });
        expect(await committed?.json()).toMatchObject({ success: true });
        version += 1;
        return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: decisionSpec.id, requestId: request.requestId,
            execution: unavailable ? { ok: false, errorCode: 'project_requester_home_unavailable', error: 'project_requester_home_unavailable', effectAttempted: false }
                : { ok: true, result: { ok: true, status: 'executed', execution } } }) };
    });
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    expect(screen.findByTestId('approvals.retry')).toBeNull();
    if (scenario === 'executing') return;
    await screen.pressByTestIdAsync('approvals.approve');
    expect(screen.findByTestId('approvals.approve')).toBeNull();
    expect(screen.getTextContent()).toContain('approvals.approvedNotStarted');
    await screen.unmount();

    const reopened = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    await reopened.pressByTestIdAsync('approvals.retry');
    expect(decisionRequests().map(({ input }) => input)).toEqual(Array(2).fill(
        { artifactId, decision: 'approve', serverIdentityId: 'srv_plugin_home', originServerId: 'capture-home' }));
    expect(reopened.getTextContent()).toContain('approvals.status.executed');
    expect(reopened.findByTestId('approvals.retry')).toBeNull();
});

it('saves "Always" for the Session when the answer closes the page it was given on', async () => {
    const { accountId } = await account.restore({ currentAccount: true, serverIdentityId: 'srv_plugin_home',
        machines: [createMachineFixture({ id: 'machine-exact' })] });
    storage.getState().applySessions([createSessionFixture({ id: 'asking-session', serverId: account.serverId })]);
    const artifactId = await storePluginApproval(TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent',
        qualifiedActionId: 'acme.publisher/actions/releases/publish', input: {}, secretInputPaths: [], inputFields: [],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish release notes',
        replayPlacement: { serverId: 'asking-home', machineId: 'machine-exact', defaultSessionId: 'asking-session' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'asking-home',
            serverIdentityId: 'srv_plugin_home', accountId, machineId: 'machine-exact', sessionId: 'asking-session', actionId: 'action.invoke',
            requestId: 'publish-notes', caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 } },
    }));
    servePluginDecision(account.serverId, acceptedDecision('approve'));
    // The Inbox pane moves on as soon as the answer is recorded, before the Home has answered the save.
    let closePane = () => {};
    const paneClosed = new Promise<void>(resolve => { closePane = resolve; });
    function Pane() {
        const [open, setOpen] = React.useState(true);
        return open ? <ApprovalDetailScreen artifactId={artifactId} onDecisionRecorded={() => setOpen(false)} /> : null;
    }
    const screen = await renderScreen(<Pane />);
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')?.props.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('approvals.session-consent:always');
    account.home.answer(account.serverId, 'GET /v1/account/encryption',
        { body: { mode: 'plain', updatedAt: 1 }, respondAfter: paneClosed });
    await screen.pressByTestIdAsync('approvals.approve');
    await vi.waitFor(() => expect(screen.findByTestId('approvals.session-consent:always')).toBeNull());
    closePane();
    await vi.waitFor(() => expect(account.home.requestsFor('/v1/artifacts')
        .map(request => request.input as { approvalSessionId?: string; body?: string } | null)
        .filter(input => input?.approvalSessionId === 'asking-session')
        .map(input => atob(input?.body ?? ''))).toEqual([expect.stringMatching(/releases\/publish.*allowed/)]));
});

it.each(['approve', 'reject'] as const)('routes plugin %s from the creator profile through this device profile for the same Home', async decision => {
    await account.restore({ currentAccount: true, serverIdentityId: 'srv_plugin_home', machines: [createMachineFixture({ id: 'machine-exact' })] });
    // Deny answers an Agent's request. The same Account's personal request offers Cancel request.
    const surface = decision === 'reject' ? 'agent' : 'cli';
    const request = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface }, requestedSurface: surface,
        qualifiedActionId: 'acme.publisher/actions/releases/publish', input: { releaseTag: 'v1' }, secretInputPaths: [], inputFields: [{ path: 'releaseTag', title: 'Release tag' }],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish release notes',
        replayPlacement: { serverId: 'cli-A', machineId: 'machine-exact' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface, caller: { kind: 'host' },
            serverId: 'cli-A', serverIdentityId: 'srv_plugin_home', accountId: 'account-a',
            machineId: 'machine-exact', actionId: 'action.invoke', requestId: 'plugin-approval-1' },
    });
    const artifactId = await storePluginApproval(request);
    servePluginDecision(account.serverId, acceptedDecision(decision));
    const { resolveApprovalReplayRoute } = await import('@/sync/ops/actions/defaultActionExecutor');
    expect(resolveApprovalReplayRoute(request)).toEqual({ serverId: account.serverId,
        serverIdentityId: 'srv_plugin_home', originServerId: 'cli-A' });
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    expect(screen.findByTestId(`approvals.${decision}`)).not.toBeNull();
    expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).not.toBe(true);
    await screen.pressByTestIdAsync(`approvals.${decision}`);
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(decisionRequests()).toEqual([{ home: 'https://provider-settings-account.test',
        input: { artifactId, decision, serverIdentityId: 'srv_plugin_home', originServerId: 'cli-A' } }]);
    // A portable identity unavailable on this device never falls back to creator-local routing.
    const wrongRequest = TargetActionApprovalRequestV1Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, serverIdentityId: 'srv_other_home' } });
    const wrongArtifactId = await storePluginApproval(wrongRequest);
    const wrongHome = await renderScreen(<ApprovalDetailScreen artifactId={wrongArtifactId} />);
    expect(wrongHome.findByTestId(`approvals.${decision}`)).not.toBeNull();
    expect(wrongHome.findByTestId(`approvals.${decision}`)?.props.disabled).toBe(true);
    await wrongHome.pressByTestIdAsync(`approvals.${decision}`);
    expect(decisionRequests()).toHaveLength(1);
});

afterEach(async () => {
    standardCleanup();
    await account.reset();
    storage.setState(storage.getInitialState(), true);
    vi.clearAllMocks();
});

it.each(['approve', 'reject'] as const)('updates plugin %s routing when the matching Home arrives and retires without replacing the cached Artifact', async decision => {
    await account.restore({ currentAccount: true, serverIdentityId: 'srv_artifact_home', machines: [createMachineFixture({ id: 'machine-exact' })] });
    // Deny answers an Agent's request. The same Account's personal request offers Cancel request.
    const surface = decision === 'reject' ? 'agent' : 'cli';
    const request = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface }, requestedSurface: surface,
        qualifiedActionId: 'acme.publisher/actions/releases/publish', input: { releaseTag: 'v1' }, secretInputPaths: [], inputFields: [{ path: 'releaseTag', title: 'Release tag' }],
        sourceCustody: { kind: 'development', registeredRootId: 'plugin-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64), summary: 'Publish release notes',
        replayPlacement: { serverId: 'cli-A', machineId: 'machine-exact' },
        executionOriginV1: { v: 1, authority: 'account_automation', surface, caller: { kind: 'host' },
            serverId: 'cli-A', serverIdentityId: 'srv_arriving_plugin_home', accountId: 'account-a',
            machineId: 'machine-exact', actionId: 'action.invoke', requestId: 'plugin-approval-recovery' },
    });
    const { captureActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const context = await captureActionAccountContext(account.serverId);
    let artifactId: string;
    try { artifactId = await context.createArtifact(buildTargetActionApprovalArtifactHeaderV1(request), JSON.stringify(request)); }
    finally { context.dispose(); }
    const { sync } = await import('@/sync/sync');
    const artifact = await sync.fetchArtifactWithBody(artifactId);
    expect(artifact).not.toBeNull();
    storage.getState().updateArtifact(artifact!);
    const cached = storage.getState().artifacts[artifactId];
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync(`approvals.${decision}`);
    const { Modal } = await import('@/modal');
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(decisionRequests()).toEqual([]);
    vi.mocked(Modal.alert).mockClear();

    const profiles = await import('@/sync/domains/server/serverProfiles');
    const bringReplayHomeOnline = async () => {
        let replayServerId = '';
        await act(async () => {
            replayServerId = await account.addHome({ serverUrl: 'https://plugin-approval-replay.test',
                name: 'Replay Home', accountId: 'account-a', serverIdentityId: 'srv_arriving_plugin_home', active: false, currentAccount: true });
            await persistPluginApproval(replayServerId, artifactId, request);
            await account.publishMachines(replayServerId, [createMachineFixture({ id: 'machine-exact' })]);
            servePluginDecision(replayServerId, acceptedDecision(decision));
        });
        expect(storage.getState().artifacts[artifactId]).toBe(cached);
        await vi.waitFor(() => {
            expect(screen.findByTestId(`approvals.${decision}`)).not.toBeNull();
            expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).not.toBe(true);
        });
        return replayServerId;
    };

    const replayServerId = await bringReplayHomeOnline();
    await act(async () => { await profiles.removeServerProfile(replayServerId); });
    expect(storage.getState().artifacts[artifactId]).toBe(cached);
    expect(screen.findByTestId(`approvals.${decision}`)?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync(`approvals.${decision}`);
    expect(decisionRequests()).toEqual([]);
    expect(Modal.alert).not.toHaveBeenCalled();

    await bringReplayHomeOnline();
    await screen.pressByTestIdAsync(`approvals.${decision}`);
    expect(decisionRequests()).toEqual([{ home: 'https://plugin-approval-replay.test',
        input: { artifactId, decision, serverIdentityId: 'srv_arriving_plugin_home', originServerId: 'cli-A' } }]);
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(screen.findByTestId(`approvals.${decision}`)).toBeNull();
});

it('presents a plugin Action by its retained human summary without exposing routing ids as copy', async () => {
    await account.restore({ machines: [] });
    const request = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli' }, requestedSurface: 'cli',
        qualifiedActionId: 'qa.collection-detail/actions/set-complete',
        input: { completed: true }, secretInputPaths: [],
        sourceCustody: { kind: 'development', registeredRootId: 'private-root' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        summary: 'Change review completion',
    });
    const artifactId = await storePluginApproval(request);
    const screen = await renderScreen(<ApprovalDetailScreen artifactId={artifactId} />);
    const text = screen.getTextContent();
    expect(text).toContain('Change review completion');
    expect(text).toContain('true');
    for (const raw of ['qa.collection-detail', 'set-complete', 'development', 'private-root']) expect(text).not.toContain(raw);
    expect(screen.findByTestId('approvals.approve')?.props.disabled).toBe(false);
});
