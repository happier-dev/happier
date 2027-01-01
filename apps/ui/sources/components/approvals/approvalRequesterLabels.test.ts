import { afterEach, describe, expect, it } from 'vitest';
import { removeServerProfile, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ApprovalRequestV2Schema, type ApprovalExecutionOriginV1, type ApprovalRequestV2, type ApprovalRequestCreatedBy } from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
    describeApprovalOrigin,
    describeUnnamedApprovalSession,
    isHappierGuardApproval,
    readApprovalRequesterSurface,
    readApprovalRequestViewerDecision,
    readDirectApprovalRequesterAccountId,
    resolveApprovalHomeSentenceName,
} from './approvalRequesterLabels';
import { t } from '@/text';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { createWorkflowPublicationApprovalArtifact } from '@/dev/testkit/fixtures/workflowPublicationApprovalFixture';

const created: string[] = [];
afterEach(async () => { for (const id of created.splice(0)) await removeServerProfile(id); });

const sessionId = 'session-1';
const sessionCaller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
const titleChange = { sessionId, title: 'Release cleanup' };

function requestFrom(actionId: ActionId, args: unknown, createdBy: ApprovalRequestCreatedBy,
    surface: ApprovalExecutionOriginV1['surface'], caller: ApprovalExecutionOriginV1['caller']) {
    return ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy, requestedSurface: surface, actionId, actionArgs: getActionSpec(actionId).inputSchema.parse(args),
        summary: getActionSpec(actionId).title,
        executionOriginV1: { v: 1, authority: 'account_automation', serverId: 'home', accountId: 'account',
            actionId, requestId: 'request', surface, caller, sessionId: createdBy.sessionId } });
}

describe('the Home a requesting session is said to live on', () => {
    it('names a Home by its own name, else as this Home only while it is the one in front', async () => {
        const named = await upsertServerProfile({ name: 'Studio Home', serverUrl: 'https://studio-label.example.test' });
        const unnamed = await upsertServerProfile({ name: 'unnamed-label.example.test', serverUrl: 'https://unnamed-label.example.test' });
        created.push(named.id, unnamed.id);
        expect(resolveApprovalHomeSentenceName(named.id)).toBe('Studio Home');
        // Another Home is in front: calling this one "this Home" would name the wrong one.
        await setActiveServerId(named.id);
        expect(resolveApprovalHomeSentenceName(unnamed.id)).toContain('unnamed-label.example.test');
        await setActiveServerId(unnamed.id);
        expect(resolveApprovalHomeSentenceName(unnamed.id)).toBe(t('settingsAccount.thisHome'));
        expect(describeUnnamedApprovalSession(resolveApprovalHomeSentenceName(unnamed.id)))
            .toBe(t('detailPages.approval.sessionOnHome', { home: t('settingsAccount.thisHome') }));
    });

    it('says a session is not on this device only for a Home this device has no profile for', () => {
        expect(resolveApprovalHomeSentenceName('srv_never_saved_here')).toBeNull();
        expect(describeUnnamedApprovalSession(resolveApprovalHomeSentenceName('srv_never_saved_here')))
            .toBe(t('detailPages.approval.sessionElsewhere'));
    });
});

describe('how a built-in request says who asked', () => {
    // The host stamps surface 'agent' on every Workflow Run Action; the caller is what tells a person
    // that no agent was involved.
    it('reads a Workflow Run caller as the Run, not as the agent surface the host stamped', () => {
        const request = requestFrom('session.title.set', titleChange, { surface: 'agent' }, 'agent', {
            kind: 'workflowRun', runId: 'run',
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
            authenticatedStarterV1: { requestRef: 'start', requester: { accountId: 'account', serverId: 'home' } },
        });
        const surface = readApprovalRequesterSurface(request, true);
        expect(describeApprovalOrigin(surface)).toBe(t('detailPages.approval.origin.workflowRun'));
        expect(describeApprovalOrigin(surface)).not.toBe(t('detailPages.approval.origin.agent'));
    });

    it('offers Decline for a signed external MCP approval created under the viewer’s Account', async () => {
        const actionId = 'plugins.settings.set';
        const input = { pluginId: 'happier.agent.claude', localId: 'claudeUnifiedTerminalEnabled',
            scope: { kind: 'account' }, target: { kind: 'account' }, value: true, expectedRevision: '7' };
        const target = { kind: 'machine', machineId: 'machine-1' } as const;
        // Home issuance, installation signing, and Artifact persistence are system boundaries.
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-invocation', binding: {
            authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: 'home-1', accountId: 'account-1',
            machineId: 'machine-1', custodianAccountId: 'account-1', installationId: 'installation-1', actionId,
            requestId: 'settings-request', requestEnvelopeDigest: 'a'.repeat(43), target,
        } });
        const stored: ApprovalRequestV2[] = [];
        const pluginSettingsAdministrationAction: NonNullable<ActionExecutorDeps['pluginSettingsAdministrationAction']> =
            Object.assign(async () => { throw new Error('Pending approval must not write Settings'); }, {
                admitInput: async () => null,
            });
        const executor = createActionExecutor({ pluginSettingsAdministrationAction,
            actionAutomations: createActionAutomationPortV1({
                accountId: 'account-1',
                seed: async () => ({ v: 1, rows: [] }),
                settle: async () => {},
            }),
            approvalsCreate: async ({ request }) => {
                stored.push(ApprovalRequestV2Schema.parse(request));
                return { artifactId: 'settings-approval' };
            },
        });
        const outcome = await executor.execute(actionId, input, {
            surface: 'mcp', authority: 'account_automation', serverId: 'profile-1', runtimeAccountId: 'account-1',
            actionRequestId: 'settings-request', externalActionExecutionAuthorization: authorization, externalActionTarget: target,
            signExternalActionApprovalInput: () => 'a'.repeat(4_412),
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'settings-approval' } });
        expect(stored).toHaveLength(1);
        const request = stored[0]!;
        expect(request).toMatchObject({ requestedSurface: 'mcp', createdBy: { surface: 'mcp' },
            executionOriginV1: { surface: 'ui', target } });

        const surface = readApprovalRequesterSurface(request, true);
        const requester = readDirectApprovalRequesterAccountId(request, surface);
        expect(readApprovalRequestViewerDecision(requester, 'account-1')).toMatchObject({ decision: 'reject', label: t('common.decline') });
        expect(requester).toBeNull();
        expect(describeApprovalOrigin(surface)).toBe(t('detailPages.approval.origin.mcp'));
    });

    it('keeps the stamped surface for a session agent caller', () => {
        const surface = readApprovalRequesterSurface(
            requestFrom('session.title.set', titleChange, { surface: 'agent', sessionId }, 'agent', sessionCaller), true);
        expect(describeApprovalOrigin(surface)).toBe(t('detailPages.approval.origin.agent'));
    });
});

describe('how a contributed Action request says who asked', () => {
    // R21-D2: a Workflow dispatching a plugin Action records its Run as the caller; the creator surface says agent.
    it('reads a Workflow Run caller as the Run, never as "Asked by an agent"', () => {
        const approval = createWorkflowPublicationApprovalArtifact({ id: 'target', runId: 'run-1',
            scope: { serverId: 'home', accountId: 'account' }, requestKind: 'external' });
        const request = TargetActionApprovalRequestV1Schema.parse(JSON.parse(approval.body));
        const surface = readApprovalRequesterSurface({ ...request, createdBy: { surface: 'agent' } }, false);
        expect(describeApprovalOrigin(surface)).toBe(t('detailPages.approval.origin.workflowRun'));
    });

    it('omits the requester for a stored UI Action without an execution origin', () => {
        const request = { createdBy: { surface: 'system' }, requestedSurface: 'ui' };
        expect(readApprovalRequesterSurface(request, false)).toBe('');
    });

    it('keeps the creator surface when the request carries no Workflow caller', () => {
        expect(readApprovalRequesterSurface({ createdBy: { surface: 'agent' } }, false)).toBe('agent');
    });
});

describe('which requests Happier Guard asked', () => {
    const cleanupAction = 'machines.processes.leftBehind.cleanUp';
    const cleanup = { serverId: 'home', machineId: 'machine', refs: ['exact-ref'] };
    const request = (surface: ApprovalRequestCreatedBy['surface'], caller: ApprovalExecutionOriginV1['caller'],
        actionId: typeof cleanupAction | 'session.title.set' = cleanupAction) =>
        requestFrom(actionId, actionId === cleanupAction ? cleanup : titleChange, { surface, sessionId }, 'rpc', caller);

    it('is the daemon host\'s Left behind Ask on the system surface, even when it names the Session whose work it concerns', () => {
        expect(isHappierGuardApproval(request('system', { kind: 'host' }), true)).toBe(true);
        expect(isHappierGuardApproval(request('agent', { kind: 'host' }), true)).toBe(false);
        expect(isHappierGuardApproval(request('system', sessionCaller), true)).toBe(false);
        expect(isHappierGuardApproval(request('system', { kind: 'host' }, 'session.title.set'), true)).toBe(false);
        const pluginId = 'example.observer';
        const plugin = requestFrom(cleanupAction, cleanup, { surface: 'system', pluginId, sessionId }, 'plugin', {
            kind: 'plugin', pluginId, contributionLocalId: 'observer',
            sourceCustody: { kind: 'development', registeredRootId: 'observer-root' },
        });
        expect(isHappierGuardApproval(plugin, true)).toBe(false);
        expect(isHappierGuardApproval(request('system', { kind: 'host' }), false)).toBe(false);
        expect(isHappierGuardApproval(null, true)).toBe(false);
    });
});
