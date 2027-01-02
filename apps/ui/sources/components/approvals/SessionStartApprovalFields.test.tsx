import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { expandDisclosureAsync, renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { builtInApprovalProfileTitle } from './builtInApprovalProfileTitle';
import { readActionApprovalReview } from './actionApprovalReview';
import { describeApprovalActionFields } from './approvalFieldValues';
import { SessionStartApprovalFields } from './SessionStartApprovalFields';
import { isSessionStartForOwnAnswer, readApprovalRequestViewerDecision } from './approvalRequesterLabels';

await loadSyncSingletonForTests();
afterEach(standardCleanup);

const actionId = 'session.spawn_new' as const;
const firstMessage = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`).join('\n');

async function readStart(connectedServices: unknown, preview: unknown = null, startSettings?: Record<string, unknown>) {
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        initialInput: { text: firstMessage }, managedCreation: { homeId: 'home', managedId: 'made-from' },
        ...(connectedServices === undefined ? {} : { connectedServices }),
        ...(startSettings ? { startSettings } : {}),
    });
    const request = { actionId, actionArgs, preview, status: 'open' as const };
    const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" serverId="home" request={request}
        presentation={describeApprovalActionFields(request)} />);
    const text = screen.getTextContent();
    await screen.unmount();
    return text;
}

describe('a Session start waiting for its answer', () => {
    it('shows every chosen connected account, the computer’s access and the whole first message', async () => {
        const text = await readStart({ v: 2, bindingsByServiceId: {
            'happier.service.openai/openai': { source: 'connected', selection: 'profile', profileId: 'work' },
            'happier.service.github/github': { source: 'native' },
        } }, { requesterCredentialDisclosure: { effectiveAccessClass: 'restricted' } });
        expect(text.split(t('teams.credentials.source.connectedAccount'))).toHaveLength(2);
        expect(text).toContain(t('machineDetailPage.security.accessClassRestricted'));
        expect(text).toContain(firstMessage);
        expect(text).not.toContain('made-from');
    });

    it('shows the saved secret, Team credentials, role and preset a start names, and never a bare id for what has no name here', async () => {
        const actionArgs = getActionSpec(actionId).inputSchema.parse({
            executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            roleId: 'role-raw', profileId: 'preset-raw', primaryTeamId: 'team-raw',
            secretReferenceOverlay: { v: 1, bindings: { OPENAI_API_KEY: { ref: 'secret-raw' } } },
            teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: 'model-raw', expectedResourceRevision: 1, deliveryMode: 'direct' }],
            connectedServices: { v: 2, bindingsByServiceId: { 'happier.service.github/github': {
                source: 'team_resource', deliveryMode: 'brokered', resourceId: 'service-raw' } } },
        });
        const request = { actionId, actionArgs, preview: null, status: 'open' as const };
        const screen = await renderScreen(<ActionApprovalFieldsCard serverId="home" request={request} presentation={describeApprovalActionFields(request)} />);
        const text = screen.getTextContent();
        for (const kind of ['role', 'preset', 'savedSecret'] as const) expect(text).toContain(t(`artifacts.teamReferences.kinds.${kind}`));
        expect(text.split(t('artifacts.teamReferences.kinds.teamCredential'))).toHaveLength(3);
        expect(text).toContain('OPENAI_API_KEY');
        expect(text).not.toMatch(/-raw/);
        // Nothing says "no accounts" beside a credential the Team shares.
        expect(text).not.toContain(t('approvals.connectedAccountsNone'));
        await expandDisclosureAsync(screen.findAllByTestId('approvals.technical-details'));
        for (const id of ['role-raw', 'preset-raw', 'secret-raw', 'model-raw', 'service-raw']) expect(screen.getTextContent()).toContain(id);
        await screen.unmount();
    });

    it('says once how much the new Session asks, and nothing when the request left that open', async () => {
        const title = t('leveledSettings.involvement.title');
        const text = await readStart(undefined, null, { approvalInvolvement: 'own' });
        expect(text.split(title)).toHaveLength(2);
        expect(text).toContain(t('leveledSettings.involvement.own'));
        expect(text).not.toContain('startSettings');
        expect(await readStart(undefined)).not.toContain(title);
    });

    it('keeps how much it asks in sight on a card that folds its details', async () => {
        const request = { actionId, status: 'open' as const, preview: null, actionArgs: getActionSpec(actionId).inputSchema.parse({
            executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, startSettings: { approvalInvolvement: 'own' } }) };
        const shown: unknown[] = [];
        const screen = await renderScreen(<SessionStartApprovalFields request={request} serverId="home" presentation={describeApprovalActionFields(request)}>
            {presentation => { shown.push(...presentation.rows); return null; }}</SessionStartApprovalFields>);
        expect(shown).toContainEqual(expect.objectContaining({ path: 'startSettings', lead: true }));
        await screen.unmount();
    });

    it.each(['Alice', '', 'a computer this App doesn’t know', 'no files'] as const)('says before the answer whose computer gets a copy of the person’s folder (%s)', async where => {
        const known = where === 'Alice' || where === '' || where === 'no files';
        const custodian = { accountId: 'alice', displayName: where === '' ? '' : 'Alice' };
        const access = { resourceMode: 'plain', accessState: 'ready' } as const;
        const before = storage.getState();
        storage.getState().applyMachines([
            createMachineFixture({ id: 'mine', operationProtocolCapabilities: {},
                access: { ...access, custodian: { accountId: 'me', displayName: 'Me' }, role: 'manage' } }),
            ...(known ? [createMachineFixture({ id: 'machine', isShared: true, accessClass: 'restricted', operationProtocolCapabilities: {},
                access: { ...access, custodian, role: 'use' } })] : []),
        ], true, { sourceServerId: 'home' });
        const target = { serverId: 'home', machineId: 'machine' };
        const request = { actionId, status: 'open' as const,
            preview: { requesterCredentialDisclosure: { accountId: 'me', custodian, effectiveAccessClass: 'restricted' } },
            actionArgs: getActionSpec(actionId).inputSchema.parse({ executionTarget: target, directory: { kind: 'managed' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                sessionPlacement: { kind: 'machine', target, projectFiles: { kind: where === 'no files' ? 'none' : 'copy_once' },
                    ...(where === 'no files' ? {} : { projectFilesSource: { target: { ...target, machineId: 'mine' }, directory: '/mine/project' } }) } }) };
        try {
            const screen = await renderScreen(<ActionApprovalFieldsCard collapsed serverId="home" request={request}
                presentation={describeApprovalActionFields(request)} />);
            const text = screen.getTextContent();
            const named = t('newSession.remoteWorkspaceWhere.copiesToOwner', { owner: 'Alice' });
            const unnamed = t('newSession.remoteWorkspaceWhere.copiesToOwnerUnnamed');
            expect([named, unnamed].filter(sentence => text.includes(sentence))).toEqual(where === 'no files' ? [] : [where === '' ? unnamed : named]);
            await screen.unmount();
        } finally { storage.setState(before, true); }
    });

    it('says when no account goes along, and says nothing when the request left that choice open', async () => {
        const label = t('actionFamilies.connected_services_configuration');
        expect(await readStart({ v: 2, bindingsByServiceId: {} })).toContain(label);
        expect(await readStart(undefined)).not.toContain(label);
    });
});

describe('an Agent start waiting for its answer', () => {
    const profileId = 'builtin:external_restricted';
    const common = { instructions: firstMessage, permissionMode: 'default', approvalProfileId: profileId,
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' };
    const starts = [
        ['a Workflow step', 'execution.run.start', { ...common, sessionId: null, intent: 'agent', cwd: '/repo', tellLeadWhenQuietAfterMs: 600_000,
            display: { title: 'Release check', participantLabel: 'Checker' },
            backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }],
        ['a hand-off', 'subagents.delegate.start', { ...common, backendTargetKeys: ['agent:happier.agent.codex/codex'] }],
    ] as const;

    it.each(starts)('reads %s as the Agent, computer, permission, approval rules and task, with the host’s own values under Technical details', async (_name, startId, actionArgs) => {
        const request = { actionId: startId, actionArgs, preview: null, status: 'open' as const,
            executionOriginV1: { serverId: 'home', target: { kind: 'machine' as const, machineId: 'machine-7' } } };
        const presentation = describeApprovalActionFields(request);
        const page = await renderScreen(<ActionApprovalFieldsCard anatomy="page" serverId="home" request={request} presentation={presentation} />);
        const text = page.getTextContent();
        for (const fact of [t('newSession.startAs.agent'), 'Codex', t('actionPresentation.fieldLabels.Computer'), builtInApprovalProfileTitle(profileId)!,
            t('agentInput.permissionMode.default'), firstMessage]) expect(text).toContain(fact);
        for (const raw of ['happier.agent.codex', 'resumable', 'long_lived', 'request_response', '600000', profileId, '(json)']) expect(text).not.toContain(raw);
        // A Run with a title says it first, once; its other labels wait with the host's values.
        if ('display' in actionArgs) {
            expect(text.split(actionArgs.display.title)).toHaveLength(2);
            expect(text.indexOf(actionArgs.display.title)).toBeLessThan(text.indexOf('Codex'));
            expect(text).not.toContain(actionArgs.display.participantLabel);
        }
        // The task can run long, so nothing a person decides waits unseen beneath it.
        expect(text.indexOf(firstMessage)).toBeGreaterThan(text.indexOf(builtInApprovalProfileTitle(profileId)!));
        await expandDisclosureAsync(page.findAllByTestId('approvals.technical-details'));
        for (const raw of ['resumable', 'long_lived', 'request_response', profileId, 'machine-7', ...('display' in actionArgs ? [actionArgs.display.participantLabel] : [])]) {
            expect(page.getTextContent()).toContain(raw);
        }
        await page.unmount();
        // The card in the transcript says who would start and under which rules before anything is unfolded.
        const card = await renderScreen(<ActionApprovalFieldsCard collapsed serverId="home" request={request} presentation={presentation} />);
        expect(card.getTextContent()).toContain('Codex');
        expect(card.getTextContent()).toContain(builtInApprovalProfileTitle(profileId)!);
        await card.unmount();
    });
});

it('names the level a running Session would change to as its control does', async () => {
    const request = { actionId: 'session.approval_profile.set' as const, status: 'open' as const, preview: null,
        actionArgs: { sessionId: 'session-1', serverId: 'home', expectedMetadataRevision: 3, approvalInvolvement: 'own' } };
    const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" serverId="home" request={request} presentation={describeApprovalActionFields(request)} />);
    expect(screen.getTextContent()).toContain(t('leveledSettings.involvement.title'));
    expect(screen.getTextContent()).toContain(t('leveledSettings.involvement.own'));
    await screen.unmount();
});

it('has the person read their command line’s start in full and lets them decline it', () => {
    const target = { serverId: 'home', machineId: 'machine' };
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ executionTarget: target, directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, initialInput: { text: firstMessage } });
    const context = { surface: 'cli', authority: 'present_user', runtimeAccountId: 'me', serverId: 'home', serverIdentityId: 'home',
        actionRequestId: 'request', requesterReviewRequired: true, externalActionTarget: { kind: 'machine', machineId: 'machine' } } as const;
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
        actionId, actionArgs, summary: 'Start', approval: { flow: 'deferred', result: 'optional' }, deciderRequirement: 'person',
        executionOriginV1: buildApprovalExecutionOriginV1({ actionId, input: actionArgs, context, targetSessionId: null }) });
    expect(readActionApprovalReview(request).simple).toBe(false);
    expect(readApprovalRequestViewerDecision('me', 'me', isSessionStartForOwnAnswer(request)).decision).toBe('reject');
    const { deciderRequirement: _person, ...ordinary } = request;
    expect(readActionApprovalReview(ordinary).simple).toBe(true);
    expect(readApprovalRequestViewerDecision('me', 'me', isSessionStartForOwnAnswer(ordinary)).decision).toBe('cancel');
});
