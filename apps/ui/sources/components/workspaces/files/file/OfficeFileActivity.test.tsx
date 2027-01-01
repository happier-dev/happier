// @vitest-environment jsdom
import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createReducer } from '@happier-dev/session-core/reducer';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';

import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { AppPaneScopeLayoutState } from '@/components/appShell/panes/hooks/useAppPaneScopeLayout';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';

const pluginId = OFFICE_ACTION_REFS.inspect.pluginId;
const path = 'suppliers/prices.xlsx';
/** The bytes the page shows, as the file's viewer publishes them. */
let opened: Readonly<{ sha256: string }>;
let tellOpened: (() => void) | null = null;
const edition = {
    readOpenedEdition: () => ({ sha256: opened.sha256, bytes: new Uint8Array(), mimeType: 'application/octet-stream' }),
    watchOpenedEdition: (listener: () => void) => { tellOpened = listener; return () => { tellOpened = null; }; },
};
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
await prepareSessionFilesViewTestkit();
const { OfficeFileActivity } = await import('./OfficeFileActivity');
const { useRouter } = await import('expo-router');
const { FilePageHeader } = await import('./FilePageHeader');
const { t } = await import('@/text');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { PageBottomBarSeatProvider, useFloatingChromeClearance } = await import('@/components/ui/layout/useFloatingChromeClearance');
const { PhoneAskSheetProvider } = await import('@/components/sessions/composer/phoneAsk/phoneAskSheetState');
const { PhoneComposerDockContext } = await import('@/components/sessions/composer/phoneAsk/phoneComposerDock');
const { SessionCockpitBottomChromeHeightContext } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { AppPaneScopeLayoutProvider } = await import('@/components/appShell/panes/hooks/useAppPaneScopeLayout');
const { PhoneWorkingCapsule } = await import('@/components/sessions/composer/phoneAsk/PhoneWorkingCapsule');

beforeEach(async () => {
    standardCleanup();
    opened = { sha256: 'before' };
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
    const owner = { ...fixture.session.metadata!, workspaceId: checkout.id, flavor: 'claude' };
    fixture.storage.getState().applySessions([{ ...fixture.session, metadataLayoutVersion: 1, // As a Home sends it: where the Session works stands in its owner's part only.
        metadata: projectSessionSharedMetadataV1({ metadata: owner }) as unknown as typeof owner, ownerMetadataView: owner,
        thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress', latestTurnId: 'turn',
        latestTurnAuthorityInput: { turnId: 'turn', localId: 'sent-price', observedAt: 4 } }]);
    fixture.storage.setState({ sessionMessages: { [fixture.session.id]: { messageIdsOldestFirst: [sent.id], messagesById: { [sent.id]: sent },
        messagesMap: { [sent.id]: sent }, reducerState, messagesVersion: 1, isLoaded: true,
        latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } } });
});
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

type HeaderProps = React.ComponentProps<typeof FilePageHeader>;
const sheet = { phase: 'working', open: () => {}, close: () => {}, sent: () => {}, finish: () => {} } as const;

/** A phone's File page with the message sent and the capsule floating over it. */
function phone(file: string, active = true, docked = true) {
    return <PhoneAskSheetProvider value={sheet}><PhoneComposerDockContext.Provider value={docked && 'composer'}>
        <SurfaceStateSizeProvider size="phone"><PageBottomBarSeatProvider>
            <OfficeFileActivity scope={fixture.scope} sessionId={fixture.session.id} path={file} active={active} edition={edition}>
                {(activity, notice) => <FilePageHeader {...{ fileName: 'prices.xlsx', filePath: file, summaryFacts: ['8.16 KB'], activityFact: activity, notice } satisfies Partial<HeaderProps> as Partial<HeaderProps> as HeaderProps} />}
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

it('stands on the tab bar while no message field is docked, and clears it once', async () => {
    let left: number | null = null;
    const Page = () => { left = useFloatingChromeClearance(); return null; };
    const screen = await fixture.render(<SessionCockpitBottomChromeHeightContext.Provider value={68}><SurfaceStateSizeProvider size="phone">
        <OfficeFileActivity scope={fixture.scope} sessionId={fixture.session.id} path={path} active edition={edition}>{() => <Page />}</OfficeFileActivity>
    </SurfaceStateSizeProvider></SessionCockpitBottomChromeHeightContext.Provider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        const kept: number[] = [];
        for (let node = screen.findByTestId('office-file-activity-bar'); node; node = node.parent) {
            const room = (StyleSheet.flatten(node.props.style) as { paddingBottom?: number } | undefined)?.paddingBottom;
            if (typeof node.type === 'string' && room) kept.push(room);
        }
        expect(kept).toEqual([68]);
        expect(left).toBe(0);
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

/** The turn ends; what the Agent wrote last is in the conversation. */
async function endTurn(status: 'completed' | 'failed' | 'cancelled', words = '**This workbook** has macros, so I left it as it is.') {
    await act(async () => {
        const state = fixture.storage.getState();
        const session = state.sessions[fixture.session.id]!;
        const said: AgentTextMessage = { kind: 'agent-text', id: 'a1', localId: null, seq: 12, createdAt: 9, text: words };
        const transcript = state.sessionMessages[session.id]!;
        const messagesById = { ...transcript.messagesById, [said.id]: said };
        fixture.storage.setState({ sessionMessages: { [session.id]: { ...transcript, messageIdsOldestFirst: ['m1', 'a1'],
            messagesById, messagesMap: messagesById, messagesVersion: 2 } } });
        state.applySessions([{ ...session, thinking: false, latestTurnStatus: status,
            lastRuntimeIssue: status === 'failed' ? { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_process_exit', source: 'agent_process_exit', occurredAt: 9 } : null,
            sessionTurns: { v: 1, sessionId: session.id, latestTurnId: 'turn', updatedAt: 9, turns: [{ turnId: 'turn', agentId: 'claude',
                status, startedAt: 4, updatedAt: 9, transcriptAnchors: { finalAssistantMessageSeq: 12 } }] } }]);
    });
}

/** At how many lines the words at the file are cut; undefined shows them whole. */
const lineLimit = (line: ReactTestInstance | null) => line?.findAll(node => node.props.numberOfLines !== undefined)[0]?.props.numberOfLines;

it('says at the file why nothing changed, opens the conversation at that answer and lets her put it away', async () => {
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        expect(screen.findByTestId('office-file-answer')).toBeNull();
        await endTurn('completed');
        await vi.waitFor(() => expect(screen.findByTestId('office-file-answer')).not.toBeNull());
        expect(screen.findByTestId('office-file-activity-bar')).toBeNull();
        expect(screen.getTextContent()).toContain('This workbook has macros, so I left it as it is.');

        expect(lineLimit(screen.findByTestId('office-file-answer'))).toBe(2);
        await screen.pressByTestIdAsync('office-file-answer-open');
        const href = String(vi.mocked(useRouter().push).mock.lastCall?.[0]);
        expect(href).toContain(`/session/${fixture.session.id}?`);
        expect(new URLSearchParams(href.split('?')[1]).get('jumpSeq')).toBe('12');

        await screen.pressByTestIdAsync('office-file-answer-close');
        expect(screen.findByTestId('office-file-answer')).toBeNull();
    } finally { await screen.unmount(); }
    // Opened again later, the old answer isn't news.
    const later = await fixture.render(phone(path));
    try { expect(later.findByTestId('office-file-answer')).toBeNull(); } finally { await later.unmount(); }
});

it('says what failed, and nothing after her own Stop', async () => {
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await endTurn('cancelled');
        expect(screen.findByTestId('office-file-answer')).toBeNull();
        await endTurn('failed');
        await vi.waitFor(() => expect(screen.findByTestId('office-file-answer')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain('This workbook has macros');
        expect(lineLimit(screen.findByTestId('office-file-answer'))).toBeUndefined();
    } finally { await screen.unmount(); }
});

it('says at the file why the change she approved was not made, until she puts it away', async () => {
    const open = TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 5, updatedAtMs: 5,
        createdBy: { surface: 'session_agent', sessionId: fixture.session.id }, requestedSurface: 'agent',
        qualifiedActionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit), input: {}, summary: 'Change the price',
        sourceCustody: { kind: 'development', registeredRootId: 'office' },
        policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
    });
    const show = (request: typeof open, version: number) => act(async () => {
        fixture.storage.getState().applyArtifacts([{ id: 'change-price', title: 'Change the price', draft: false,
            header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request), sessions: [fixture.session.id],
            sourceServerId: fixture.scope.serverId, headerVersion: version, bodyVersion: version, seq: version, createdAt: 5, updatedAt: 5 + version,
            isDecrypted: true } as DecryptedArtifact]);
    });
    const reason = 'The file has changed since it was read, so it stays as it is.';
    const refused = TargetActionApprovalRequestV1Schema.parse({ ...open, status: 'failed', updatedAtMs: 8, decision: { kind: 'approve', decidedAtMs: 7 },
        execution: { executedAtMs: 8, ok: false, errorCode: 'office_file_changed', error: reason } });
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await show(open, 1);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).toBeNull());
        await show(refused, 2);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-refused')).not.toBeNull());
        expect(screen.getTextContent()).toContain(reason);
        // Its end says what to do.
        expect(lineLimit(screen.findByTestId('office-file-refused'))).toBeUndefined();
        await screen.pressByTestIdAsync('office-file-refused-open');
        // Her phone last showed this Session's files.
        expect(new URLSearchParams(String(vi.mocked(useRouter().push).mock.lastCall?.[0]).split('?')[1]).get('mobileSurface')).toBe('chat');
        await screen.pressByTestIdAsync('office-file-refused-close');
        expect(screen.findByTestId('office-file-refused')).toBeNull();
    } finally { await screen.unmount(); }
    // Opened again later, an old failure isn't news.
    const later = await fixture.render(phone(path));
    try { expect(later.findByTestId('office-file-refused')).toBeNull(); } finally { await later.unmount(); }
});

it('says that she is waited for when the question is about another file, and leads to it', async () => {
    const ask = async (asked: string, version: number) => {
        const request = TargetActionApprovalRequestV1Schema.parse({
            v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 5, updatedAtMs: 5,
            createdBy: { surface: 'session_agent', sessionId: fixture.session.id }, requestedSurface: 'agent',
            qualifiedActionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit), summary: 'Change the file',
            input: { address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'clay', machineId: fixture.scope.machineId, path: asked },
                sha256: 'c'.repeat(64), label: 'The place', place: { format: 'docx', paragraph: 1, text: 'Words' } }, operations: [] },
            sourceCustody: { kind: 'development', registeredRootId: 'office' },
            policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        });
        await act(async () => {
            fixture.storage.getState().applyArtifacts([{ id: 'change-file', title: 'Change the file', draft: false,
                header: buildTargetActionApprovalArtifactHeaderV1(request), body: JSON.stringify(request), sessions: [fixture.session.id],
                sourceServerId: fixture.scope.serverId, headerVersion: version, bodyVersion: version, seq: version, createdAt: 5, updatedAt: 5 + version,
                isDecrypted: true } as DecryptedArtifact]);
        });
    };
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await ask('decks/six.pptx', 1);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-waiting')).not.toBeNull());
        await screen.pressByTestIdAsync('office-file-waiting-open');
        expect(String(vi.mocked(useRouter().push).mock.lastCall?.[0])).toContain(`/session/${fixture.session.id}`);
        expect(new URLSearchParams(String(vi.mocked(useRouter().push).mock.lastCall?.[0]).split('?')[1]).get('mobileSurface')).toBe('chat');
        // A question about this file has its card in the composer under it.
        await ask(path, 2);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-waiting')).toBeNull());
    } finally { await screen.unmount(); }
});

it('leaves the place to the change itself, also after she undid it', async () => {
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await act(async () => { opened = { sha256: 'after' }; tellOpened?.(); });
        await endTurn('completed', 'The third price is €19 now.');
        expect(screen.findByTestId('office-file-answer')).toBeNull();
        await act(async () => { opened = { sha256: 'before' }; tellOpened?.(); });
        expect(screen.findByTestId('office-file-answer')).toBeNull();
    } finally { await screen.unmount(); }
});

type Ask = Readonly<{ kind: 'permission' | 'user_action'; tool: string }>;
const command: Ask = { kind: 'permission', tool: 'Bash' };
/** A plan the Agent wants approved: the composer has no card for it, only the conversation. */
const plan: Ask = { kind: 'user_action', tool: 'ExitPlanMode' };

async function asks(ask: Ask | null) {
    await act(async () => {
        const session = fixture.storage.getState().sessions[fixture.session.id]!;
        fixture.storage.getState().applySessions([{ ...session, active: true,
            pendingPermissionRequestCount: ask?.kind === 'permission' ? 1 : 0, pendingUserActionRequestCount: ask?.kind === 'user_action' ? 1 : 0,
            pendingRequestObservedAt: Date.now(), agentState: {
                requests: ask ? { ask: { tool: ask.tool, kind: ask.kind, arguments: {}, createdAt: Date.now() } } : {}, completedRequests: null } }]);
    });
}

it.each([
    ['a command, without the composer under the file', command, false],
    ['a plan the composer has no card for', plan, true],
] as const)('says at the file that the Agent waits for her: %s', async (_name, ask, docked) => {
    const screen = await fixture.render(phone(path, true, docked));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await asks(ask);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-waiting')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('session.transcriptNavigation.waitingForYou'));
        expect(screen.findByTestId('office-file-activity-bar')).toBeNull();
        expect(screen.findByTestId('phone-ask-working-capsule')).toBeNull();
        await screen.pressByTestIdAsync('office-file-waiting-open');
        expect(String(vi.mocked(useRouter().push).mock.lastCall?.[0])).toContain(`/session/${fixture.session.id}`);

        // A turn that ended with an open question is no finished answer.
        await endTurn('completed');
        expect(screen.findByTestId('office-file-answer')).toBeNull();
        expect(screen.findByTestId('office-file-waiting')).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('leaves a question to the composer under the file, then says the answer, and gives way to her next message', async () => {
    const screen = await fixture.render(phone(path));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).not.toBeNull());
        await asks(command);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-activity-bar')).toBeNull());
        await endTurn('completed');
        expect(screen.findByTestId('office-file-waiting')).toBeNull();
        expect(screen.findByTestId('office-file-answer')).toBeNull();
        await asks(null);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-answer')).not.toBeNull());
        await act(async () => {
            const session = fixture.storage.getState().sessions[fixture.session.id]!;
            fixture.storage.getState().applySessions([{ ...session, thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress', latestTurnId: 'next' }]);
        });
        expect(screen.findByTestId('office-file-answer')).toBeNull();
    } finally { await screen.unmount(); }
});

const besideChat: AppPaneScopeLayoutState = {
    arrangement: 'session', mainHidden: false, mainCanHide: true, mainDrawerOpen: false, effectiveDetailsOpen: true, detailsAvailable: false,
    containerWidthPx: 1100, containerHeightPx: 860, mainRegionWidthPx: 460, mainRegionHeightPx: 860,
    multiPaneEnabled: true, deviceType: 'tablet', bottomPresentation: 'hidden',
    layout: { kind: 'twoPane', main: 'docked', right: 'hidden', details: 'docked' },
};
/** A wide screen: the file fills its own tab, or stands docked beside the Session's visible chat. */
function wide(beside: boolean, file = path) {
    const page = <OfficeFileActivity scope={fixture.scope} sessionId={fixture.session.id} path={file} active edition={edition}>
        {(activity, notice) => <FilePageHeader {...{ fileName: 'prices.xlsx', filePath: file, summaryFacts: ['8.16 KB'], activityFact: activity, notice } satisfies Partial<HeaderProps> as Partial<HeaderProps> as HeaderProps} />}
    </OfficeFileActivity>;
    return beside ? <AppPaneScopeLayoutProvider value={besideChat}>{page}</AppPaneScopeLayoutProvider> : page;
}

it.each([['fills its own tab', false], ['stands beside the visible chat', true]] as const)('on a wide screen, when the file %s, says once that she is waited for', async (_name, beside) => {
    // She opened the file by herself: the question belongs to no message she sent from it.
    const screen = await fixture.render(wide(beside, 'suppliers/other.xlsx'));
    try {
        await asks(command);
        if (beside) { expect(screen.findByTestId('office-file-waiting')).toBeNull(); return; }
        await vi.waitFor(() => expect(screen.findByTestId('office-file-waiting')).not.toBeNull());
        await screen.pressByTestIdAsync('office-file-waiting-open');
        expect(String(vi.mocked(useRouter().push).mock.lastCall?.[0])).toContain(`/session/${fixture.session.id}`);
        await asks(null);
        await vi.waitFor(() => expect(screen.findByTestId('office-file-waiting')).toBeNull());
    } finally { await screen.unmount(); }
});
