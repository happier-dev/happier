import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { readActionApprovalReview } from './actionApprovalReview';
import { describeApprovalActionFields } from './approvalFieldValues';
import { isSessionStartForOwnAnswer, readApprovalRequestViewerDecision } from './approvalRequesterLabels';

await loadSyncSingletonForTests();
afterEach(standardCleanup);

const actionId = 'session.spawn_new' as const;
const firstMessage = Array.from({ length: 200 }, (_, index) => `Line ${index + 1}`).join('\n');

async function readStart(connectedServices: unknown, preview: unknown = null) {
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        initialInput: { text: firstMessage }, managedCreation: { homeId: 'home', managedId: 'made-from' },
        ...(connectedServices === undefined ? {} : { connectedServices }),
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

    it('says when no account goes along, and says nothing when the request left that choice open', async () => {
        const label = t('actionFamilies.connected_services_configuration');
        expect(await readStart({ v: 2, bindingsByServiceId: {} })).toContain(label);
        expect(await readStart(undefined)).not.toContain(label);
    });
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
