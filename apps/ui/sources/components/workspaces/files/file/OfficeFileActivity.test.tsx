// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createReducer } from '@happier-dev/session-core/reducer';
import type { UserTextMessage } from '@happier-dev/session-core/messages';
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';

import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';

const pluginId = OFFICE_ACTION_REFS.inspect.pluginId;
const path = 'suppliers/prices.xlsx';
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
await prepareSessionFilesViewTestkit();
const { OfficeFileActivity } = await import('./OfficeFileActivity');
const { FilePageHeader } = await import('./FilePageHeader');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { PageBottomBarSeatProvider } = await import('@/components/ui/layout/useFloatingChromeClearance');
const { PhoneAskSheetProvider } = await import('@/components/sessions/composer/phoneAsk/phoneAskSheetState');
const { PhoneComposerDockContext } = await import('@/components/sessions/composer/phoneAsk/phoneComposerDock');
const { PhoneWorkingCapsule } = await import('@/components/sessions/composer/phoneAsk/PhoneWorkingCapsule');

beforeEach(async () => {
    standardCleanup();
    fixture = await createSessionFilesViewFixture({});
    const checkout = { id: 'clay', projectKey: 'clay', serverId: fixture.scope.serverId, machineId: fixture.scope.machineId,
        rootPath: fixture.scope.rootPath, createdAtMs: 0 };
    applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [checkout] });
    const sent: UserTextMessage = { kind: 'user-text', id: 'm1', localId: 'sent-price', createdAt: 3, text: 'The third price should be €19.',
        meta: { happierStructuredInputV1: { v: 1, composerAttachments: [{ v: 1, instanceId: 'selection-1',
            attachment: { pluginId, localId: 'office-selection' }, key: 'Prices-B4-B9', value: {},
            presentation: { label: 'Prices, B4 to B9', typeLabel: 'Office selection', openFile: { kind: 'workspace_file', workspaceId: checkout.id,
                machineId: checkout.machineId, path: `${checkout.rootPath}/${path}`,
                filePosition: { pluginId, position: { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' } } } } }] } } };
    const reducerState = createReducer();
    reducerState.localIds.set('sent-price', sent.id);
    fixture.storage.getState().applySessions([{ ...fixture.session, metadata: { ...fixture.session.metadata!, workspaceId: checkout.id, flavor: 'claude' },
        thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress', latestTurnId: 'turn',
        latestTurnAuthorityInput: { turnId: 'turn', localId: 'sent-price', observedAt: 4 } }]);
    fixture.storage.setState({ sessionMessages: { [fixture.session.id]: { messageIdsOldestFirst: [sent.id], messagesById: { [sent.id]: sent },
        messagesMap: { [sent.id]: sent }, reducerState, messagesVersion: 1, isLoaded: true,
        latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } } });
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

const sheet = { phase: 'working', open: () => {}, close: () => {}, sent: () => {}, finish: () => {} } as const;

/** A phone's File page with the message sent and the capsule floating over it. */
function phone(file: string, active = true) {
    return <PhoneAskSheetProvider value={sheet}><PhoneComposerDockContext.Provider value={true}>
        <SurfaceStateSizeProvider size="phone"><PageBottomBarSeatProvider>
            <OfficeFileActivity scope={fixture.scope} sessionId={fixture.session.id} path={file} active={active}>
                {activity => <FilePageHeader fileName="prices.xlsx" filePath={file} summaryFacts={['8.16 KB']} activityFact={activity} />}
            </OfficeFileActivity>
            <PhoneWorkingCapsule sessionId={fixture.session.id} serverId={fixture.scope.serverId} onView={() => {}} />
        </PageBottomBarSeatProvider></SurfaceStateSizeProvider>
    </PhoneComposerDockContext.Provider></PhoneAskSheetProvider>;
}

it.each(['permission', 'Action approval'])('lets the page alone say who is changing the open file, and gives its room to the question (%s)', async (question) => {
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        expect(screen.findByTestId('office-file-activity-stop')).not.toBeNull();
        expect(screen.findByTestId('phone-ask-working-capsule')).toBeNull();
        // The head's one line says it instead of where the file lies.
        expect(screen.findByTestId('office-file-activity-header')).not.toBeNull();
        expect(screen.findByTestId('file-details-dir')).toBeNull();
        expect(screen.getTextContent()).not.toContain('8.16 KB');

        await act(async () => {
            if (question === 'Action approval') {
                // The Office change itself asks this way: the request lies beside the Session, not in it.
                fixture.storage.getState().applyArtifacts([{ id: 'change-price', title: 'Change the price', draft: false,
                    header: { title: 'Change the price', kind: 'approval_request.v1', approvalStatus: 'open',
                        serverId: fixture.scope.serverId, askingSessionId: fixture.session.id, sessionId: fixture.session.id,
                        sessions: [fixture.session.id] },
                    sessions: [fixture.session.id], sourceServerId: fixture.scope.serverId,
                    headerVersion: 1, seq: 1, createdAt: 5, updatedAt: 5, isDecrypted: true } as DecryptedArtifact]);
                return;
            }
            const session = fixture.storage.getState().sessions[fixture.session.id]!;
            fixture.storage.getState().applySessions([{ ...session, pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
                pendingRequestObservedAt: Date.now(), agentState: { requests: { ask: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: Date.now() } },
                    completedRequests: null } }]);
        });
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).toBeNull());
        expect(screen.findByTestId('phone-ask-working-capsule')).toBeNull();
        expect(screen.findByTestId('file-details-dir')).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps the capsule over a file the Agent was not asked about, and over one that is kept behind', async () => {
    const screen = await fixture.render(phone('suppliers/other.xlsx'));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('phone-ask-working-capsule')).not.toBeNull());
        expect(screen.findByTestId('office-file-activity-bar')).toBeNull();
        await screen.update(phone(path, false));
        expect(screen.findByTestId('phone-ask-working-capsule')).not.toBeNull();
    } finally { await screen.unmount(); }
});
