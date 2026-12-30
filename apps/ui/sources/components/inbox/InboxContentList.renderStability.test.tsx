import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { createInboxAttentionFixture, createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildInboxItems } from './inboxItems';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/inbox' }).module;
});

const capturedExtraData: unknown[] = [];
const capturedRenderItems: unknown[] = [];

vi.mock('@/components/ui/lists/VirtualizedItemList', () => ({
    VirtualizedItemList: React.forwardRef(function MockVirtualizedItemList(props: any, _ref: any) {
        capturedExtraData.push(props.extraData);
        capturedRenderItems.push(props.renderItem);
        return React.createElement('VirtualizedItemList', { testID: props.testID });
    }),
}));

function createModel(): InboxModel {
    const openApprovals = [
        createInboxApprovalArtifactFixture({
            id: 'voice-start',
            title: 'Start Voice',
            actionId: 'ui.voice_global.start',
            serverIdentityId: 'voice-home',
        }),
    ];
    const workGroups = buildInboxWorkGroups({
        sessionEntries: [],
        workflowRuns: [],
        automationRuns: [],
        automationServerId: null,
        openApprovals: openApprovals.map(artifact => readOpenApprovalInboxEntry(artifact)!),
        stalledSessions: [],
        landings: [],
        snoozed: [],
        resolveSession: () => null,
        resolveOriginRunId: () => null,
    });
    const sessionPresentation = {
        sessionsNeedingAttention: [],
        readySessions: [],
        markAllReadTargets: [],
        pendingRequestHydrationTargets: [],
    };
    return {
        confirmMachineSignIn: async () => ({ ok: false, errorCode: 'auth_request_expired', error: 'auth_request_expired' }),
        invokePluginSessionControl: async () => ({ kind: 'unavailable' }),
        dismissFailedReceipt: () => {},
        source: {
            isDataReady: true,
            sessionsById: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
            audienceScopes: new Map(),
        },
        openApprovals,
        friendRequests: [],
        sessionPresentation,
        targetBySessionAddress: new Map(),
        actionOperationEntries: [],
        pendingReadKeys: new Set(),
        readUnavailableReasonBySessionAddress: new Map(),
        markAllReadUnavailableReason: null,
        markAllPending: false,
        isLoading: false,
        hasPrimaryAttention: true,
        hasContent: true,
        showCaughtUp: false,
        workGroups,
        spansHomes: false,
        ...createInboxAttentionFixture(),
        items: buildInboxItems({ workGroups, sessionPresentation, workflowServerId: null, accountServerId: null, notices: [] }),
        openUsageNotices: [],
        dismissUsageNotice: async () => {},
        markRead: async () => new Map(),
        resolveActionOperation: () => {},
        settle: async () => {},
        setReminder: async () => {},
    };
}

describe('InboxContentList virtualization stability cost contract', () => {
    it('keeps VirtualizedItemList extraData and renderItem identity stable across 10 unrelated parent header re-renders', async () => {
        capturedExtraData.length = 0;
        capturedRenderItems.length = 0;
        const { InboxContentList } = await import('./InboxContent');
        const model = createModel();
        const navigation: DestinationNavigation = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
        const ref = { kind: 'inbox' as const, params: {} };

        let setTick!: (tick: number) => void;

        function Harness() {
            const [tick, updateTick] = React.useState(0);
            setTick = updateTick;
            return (
                <DestinationInstanceHost tabId="inbox-stability" ref={ref} pathname="/inbox" focused visible navigation={navigation}>
                    <InboxContentList
                        testID="inbox.list"
                        model={model}
                        view="needs_you"
                        header={React.createElement('Header', { tick })}
                    />
                </DestinationInstanceHost>
            );
        }

        const screen = await renderScreen(<Harness />);
        try {
            expect(capturedExtraData.length).toBe(1);
            for (let i = 1; i <= 10; i += 1) {
                await act(async () => {
                    setTick(i);
                });
            }

            // Parent re-renders with unchanged model/view/focus must produce 0 extraData or renderItem identity changes.
            expect(new Set(capturedExtraData).size).toBe(1);
            expect(new Set(capturedRenderItems).size).toBe(1);
        } finally {
            await screen.unmount();
        }
    });
});
