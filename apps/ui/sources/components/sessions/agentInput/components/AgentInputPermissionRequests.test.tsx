import * as React from 'react';

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { subscribeRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import type { AgentInputPermissionRequests as AgentInputPermissionRequestsComponent } from './AgentInputPermissionRequests';

/** The tray stands in a Session's composer, whose transcript source says what this person can answer. */
const renderScreen = (element: React.ReactElement) => renderWithSessionTranscriptSource(element,
    createTestSessionTranscriptSource({ interaction: { canSendMessages: true, canApprovePermissions: true } }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const capturedPermissionPromptCardProps: Array<Record<string, unknown>> = [];
const capturedApprovalPromptCardProps: Array<Record<string, unknown>> = [];
const capturedUserActionPromptCardProps: Array<Record<string, unknown>> = [];
// The tray's native scroll boundary: where it is told to scroll is what puts a request in view.
const trayScrollToEnd = vi.fn();
// Cases about the tray's settled layout have the cards report their heights, as the real chrome does once laid out.
let cardsReportHeights = false;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: (props: any) => React.createElement('View', props, props.children),
        ScrollView: React.forwardRef((props: any, ref) => {
            React.useImperativeHandle(ref, () => ({ scrollToEnd: trayScrollToEnd }));
            return React.createElement('ScrollView', props, props.children);
        }),
        Platform: {
            OS: 'web',
            select: (value: any) => value.web ?? value.default ?? null,
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                divider: '#ddd',
                surfaceHighest: '#fff',
                input: { background: '#f7f7f7' },
                textSecondary: '#666',
            },
        },
    });
});

vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({
    ScrollEdgeFades: () => null,
}));

vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({
    ScrollEdgeIndicators: () => null,
}));

vi.mock('@/components/tools/shell/permissions/PermissionPromptCard', () => ({
    PermissionPromptCard: (props: any) => {
        capturedPermissionPromptCardProps.push(props);
        return React.createElement('PermissionPromptCard', props);
    },
}));

vi.mock('@/components/tools/shell/approvals/ApprovalPromptCard', async () => {
    const { ApprovalPromptRoomContext } = await import('@/components/tools/shell/approvals/ApprovalPromptChrome');
    return {
        ApprovalPromptCard: (props: any) => {
            // The room the tray gives this card: bounded to it, a card keeps its decision in view.
            const room = React.useContext(ApprovalPromptRoomContext);
            // Like the real chrome, each card reports the height it wants once it has laid out.
            const cardId = String(props.artifact.id);
            const report = room?.report;
            React.useEffect(() => {
                if (!cardsReportHeights) return;
                report?.(cardId, { natural: 120, minimum: 60 });
                return () => report?.(cardId, null);
            }, [cardId, report]);
            capturedApprovalPromptCardProps.push({ ...props, roomBoundPx: room?.boundFor(String(props.artifact.id)) ?? null });
            return React.createElement('ApprovalPromptCard', props);
        },
    };
});

vi.mock('@/components/tools/shell/userActions/UserActionPromptCard', () => ({
    UserActionPromptCard: (props: any) => {
        capturedUserActionPromptCardProps.push(props);
        return React.createElement('UserActionPromptCard', props);
    },
}));

const useSessionDisplayTitlesSpy = vi.fn();
vi.mock('@/utils/sessions/sessionDisplayTitle', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/sessions/sessionDisplayTitle')>();
    return {
        ...actual,
        useSessionDisplayTitles: (...args: Parameters<typeof actual.useSessionDisplayTitles>) => {
            useSessionDisplayTitlesSpy(...args);
            return actual.useSessionDisplayTitles(...args);
        },
    };
});

const useCurrentUiContextLocalCommandsSpy = vi.fn();
vi.mock('@/components/appShell/currentUiContext/CurrentUiContextCommands', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/currentUiContext/CurrentUiContextCommands')>();
    return {
        ...actual,
        useCurrentUiContextLocalCommands: (...args: Parameters<typeof actual.useCurrentUiContextLocalCommands>) => {
            useCurrentUiContextLocalCommandsSpy(...args);
            return actual.useCurrentUiContextLocalCommands(...args);
        },
    };
});

// Load the component graph before timed cases; a cold import is not a render deadline.
const { AgentInputPermissionRequests } = await import('./AgentInputPermissionRequests');

describe('AgentInputPermissionRequests', () => {
    it('renders a single outer chrome wrapper and uses inline cards', async () => {
        capturedPermissionPromptCardProps.length = 0;

        const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null },
            ],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeTruthy();

        expect(capturedPermissionPromptCardProps[0].chrome).toBe('inline');
    });

    it('names the background Run that asks, so two questions from two Runs stay apart', async () => {
        capturedUserActionPromptCardProps.length = 0;
        const run = (runId: string, extra: object) => ExecutionRunPublicStateSchema.parse({ runId, callId: runId, sidechainId: runId, status: 'running',
            startedAtMs: 1, backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'bounded', ioMode: 'streaming', ...extra });
        onTestFinished(subscribeRunningExecutionRunRoster({ serverId: 'home', sessionId: 's1' }, () => {}, async () => [
            run('run-1', { intent: 'delegate', display: { title: 'Check the login page' } }), run('run-2', { intent: 'delegate' })]));
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: 'home', encryptionMode: 'plain',
            metadata: { path: '/repo', host: 'computer', summary: { text: 'Release week', updatedAt: 1 } } })]);
        const asks = (id: string) => ({ id, kind: 'user_action' as const, tool: 'AskUserQuestion', arguments: {}, createdAt: null });
        const ofRun = (runId: string) => asks(buildRunScopedExecutionPermissionRequestId({ runId, controllerOccurrenceId: 'one', providerRequestId: 'question' }));
        const ids = [ofRun('run-1'), ofRun('run-2'), asks('of-the-session')];
        const screen = await renderScreen(<AgentInputPermissionRequests sessionId="s1" serverId="home" permissionRequests={[]} questionRequests={ids}
            permissionLocationsById={new Map()} metadata={null} canApprovePermissions maxHeightPx={400}
            onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />);
        const askerOf = (id: string) => (capturedUserActionPromptCardProps.filter(props => (props.request as { id: string }).id === id)
            .at(-1)?.waits as { askerName: string | null }).askerName;
        await vi.waitFor(() => expect(askerOf(ids[0]!.id)).toBe('Check the login page'));
        expect(askerOf(ids[1]!.id)).toBe(resolveExecutionRunTitle({ intent: 'delegate' }));
        expect(askerOf(ids[2]!.id)).toBe('Release week');
        await screen.unmount();
    });

    it('gives a question with a small page or pictures to compare all the room the composer leaves', async () => {
        const asks = (content: object) => ({ id: 'q1', kind: 'user_action' as const, tool: 'AskUserQuestion', createdAt: null, arguments: { questions: [{
            id: 'order', question: 'Which order?', selection: 'text', required: true, ...content,
        }] } });
        const trayHeight = async (content: object) => {
            const screen = await renderScreen(<AgentInputPermissionRequests sessionId="s1" permissionRequests={[]} questionRequests={[asks(content)]}
                permissionLocationsById={new Map()} metadata={null} canApprovePermissions maxHeightPx={300} maxHeightCeilingPx={520}
                onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />);
            const height = screen.findHostByTestId('agentInput.permissionRequests.scroll')?.props.style.maxHeight;
            await screen.unmount();
            return height;
        };

        const kept = { artifactId: 'kept-1', bodyVersion: 1, description: 'What the agent made' };
        const choice = { id: 'mug', label: 'The breakfast mug' };
        expect(await trayHeight({ page: kept })).toBe(520);
        expect(await trayHeight({ selection: 'single', options: [{ ...choice, picture: kept }] })).toBe(520);
        expect(await trayHeight({ selection: 'single', options: [choice] })).toBe(300);
    });

    it('lets request controls handle their first tap while the native keyboard is open', async () => {
        const screen = await renderScreen(<AgentInputPermissionRequests sessionId="s1"
            permissionRequests={[{ id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null }]}
            permissionLocationsById={new Map()} metadata={null} canApprovePermissions maxHeightPx={200}
            onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />);

        // The native ScrollView consumes the first tap itself unless it delegates to handled children.
        expect(screen.findHostByTestId('agentInput.permissionRequests.scroll')?.props.keyboardShouldPersistTaps).toBe('handled');
    });

    it('presents one waiting request at a time, with a pager that follows decided requests', async () => {
        const { act } = await import('react-test-renderer');
        const request = (id: string) => ({ id, kind: 'permission' as const, tool: 'execute', arguments: { command: id }, createdAt: null });
        const props = (ids: readonly string[]) => ({
            sessionId: 's1',
            permissionRequests: ids.map(request),
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 280,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>);
        const shownIds = () => screen.findAll((node) => String(node.type) === 'PermissionPromptCard').map((node) => node.props.request.id);

        // The Session's open requests change under the tray while it stays mounted.
        let setIds: (ids: readonly string[]) => void = () => {};
        function Harness() {
            const [ids, update] = React.useState<readonly string[]>(['p1', 'p2', 'p3']);
            setIds = update;
            return React.createElement(AgentInputPermissionRequests, props(ids));
        }
        const screen = await renderScreen(React.createElement(Harness));
        expect(shownIds()).toEqual(['p1']);
        expect(screen.findByTestId('agentInput.permissionRequests.pager')).toBeTruthy();

        await screen.pressByTestIdAsync('agentInput.permissionRequests.next');
        expect(shownIds()).toEqual(['p2']);

        // Deciding the request on screen shows the one that took its place.
        await act(async () => setIds(['p1', 'p3']));
        expect(shownIds()).toEqual(['p3']);

        await act(async () => setIds(['p1']));
        expect(shownIds()).toEqual(['p1']);
        expect(screen.findByTestId('agentInput.permissionRequests.pager')).toBeNull();
    });

    it('opens on the request a notice or Next was about, and leaves the pager to the person afterwards', async () => {
        const { act } = await import('react-test-renderer');
        const { clearPendingNavigationState, setPendingNavigationLanding } = await import('@/activity/source/pendingNavigationRuntime');
        onTestFinished(() => clearPendingNavigationState());
        const address = { serverId: 'home', sessionId: 's1' };
        const request = (id: string) => ({ id, kind: 'permission' as const, tool: 'execute', arguments: { command: id }, turnId: 'turn', createdAt: 5 });
        const land = (requestId: string, requestCreatedAt = 5) => {
            setPendingNavigationLanding(address, requestId, 'pending', 'prompt', undefined,
                { ...address, requestId, turnId: 'turn', requestCreatedAt }, 'exact');
        };
        land('p2');
        const screen = await renderScreen(<AgentInputPermissionRequests sessionId="s1" serverId="home" permissionRequests={['p1', 'p2', 'p3'].map(request)}
            permissionLocationsById={new Map()} metadata={null} canApprovePermissions maxHeightPx={280}
            onContentSizeChange={() => {}} onLayout={() => {}} onScroll={() => {}} />);
        const shownIds = () => screen.findAll((node) => String(node.type) === 'PermissionPromptCard').map((node) => node.props.request.id);
        expect(shownIds()).toEqual(['p2']);
        await screen.pressByTestIdAsync('agentInput.permissionRequests.previous');
        expect(shownIds()).toEqual(['p1']);
        await act(async () => land('p3'));
        expect(shownIds()).toEqual(['p3']);
        // An earlier request that used the same ID is not this one.
        await act(async () => land('p2', 1));
        expect(shownIds()).toEqual(['p3']);
        await screen.unmount();
    });

    it('renders approval requests and ignores explicit user action requests inside the composer chrome', async () => {
        capturedPermissionPromptCardProps.length = 0;
        capturedApprovalPromptCardProps.length = 0;
        capturedUserActionPromptCardProps.length = 0;

        const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null },
            ],
            approvalRequests: [
                {
                    artifact: {
                        id: 'approval-1',
                        header: { v: 1, kind: 'approval_request.v1', title: 'Approve', approvalStatus: 'open', sessionId: 's1' },
                    },
                    approval: {
                        v: 1,
                        status: 'open',
                        createdAtMs: 1,
                        updatedAtMs: 1,
                        createdBy: { surface: 'agent', sessionId: 's1' },
                        requestedSurface: 'agent',
                        actionId: 'session.list',
                        actionArgs: {},
                        summary: 'List sessions',
                    },
                },
            ],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeTruthy();
        expect(capturedPermissionPromptCardProps).toHaveLength(1);
        await screen.pressByTestIdAsync('agentInput.permissionRequests.next');
        expect(capturedApprovalPromptCardProps).toHaveLength(1);
        expect(capturedApprovalPromptCardProps[0]).toEqual(expect.objectContaining({ chrome: 'inline' }));
        expect(capturedUserActionPromptCardProps).toHaveLength(0);
    });

    it('tells the transcript it holds exactly its waiting permission and open approval, only while mounted', async () => {
        const { useComposerTrayHolds } = await import('@/components/tools/shell/permissions/composerTrayHolds');
        const held: Record<string, boolean> = {};
        function Probe() {
            held.permission = useComposerTrayHolds('s1', 'p1');
            held.approval = useComposerTrayHolds('s1', 'approval-1');
            held.otherRequest = useComposerTrayHolds('s1', 'p-other');
            held.otherSession = useComposerTrayHolds('s2', 'p1');
            return null;
        }
        const tray = React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [{ id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null }],
            approvalRequests: [{
                artifact: { id: 'approval-1', header: { v: 1, kind: 'approval_request.v1', title: 'Approve', approvalStatus: 'open', sessionId: 's1' } },
                approval: { v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId: 's1' },
                    requestedSurface: 'agent', actionId: 'session.list', actionArgs: {}, summary: 'List sessions' },
            }],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>);
        const screen = await renderScreen(React.createElement(React.Fragment, null, tray, React.createElement(Probe)));
        expect(held).toEqual({ permission: true, approval: true, otherRequest: false, otherSession: false });
        await screen.update(React.createElement(Probe));
        expect(held).toEqual({ permission: false, approval: false, otherRequest: false, otherSession: false });
    });

    it('passes resolved tool locations to approval prompt cards', async () => {
        capturedApprovalPromptCardProps.length = 0;

        await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [],
            approvalRequests: [
                {
                    artifact: {
                        id: 'approval-1',
                        header: { v: 1, kind: 'approval_request.v1', title: 'Approve', approvalStatus: 'open', sessionId: 's1' },
                    },
                    approval: {
                        v: 1,
                        status: 'open',
                        createdAtMs: 1,
                        updatedAtMs: 1,
                        createdBy: { surface: 'agent', sessionId: 's1' },
                        requestedSurface: 'agent',
                        actionId: 'session.list',
                        actionArgs: {},
                        summary: 'List sessions',
                    },
                },
            ],
            permissionLocationsById: new Map(),
            approvalLocationsByArtifactId: new Map([
                ['approval-1', { kind: 'top' as const, messageId: 'tool:call-1', seq: 10 }],
            ]),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(capturedApprovalPromptCardProps).toHaveLength(1);
        expect(capturedApprovalPromptCardProps[0].location).toEqual({ kind: 'top', messageId: 'tool:call-1', seq: 10 });
    });

    it('does not render when approvals are disabled due to inactive session', async () => {
        capturedPermissionPromptCardProps.length = 0;

        const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null },
            ],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: false,
            disabledReason: 'inactive',
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeNull();
        expect(capturedPermissionPromptCardProps).toHaveLength(0);
    });

    it('does not render permission requests when the session is inactive even if canApprovePermissions is incorrectly true', async () => {
        capturedPermissionPromptCardProps.length = 0;

        const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'mcp__playwright__browser_close', arguments: {}, createdAt: null },
            ],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            disabledReason: 'inactive',
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeNull();
        expect(capturedPermissionPromptCardProps).toHaveLength(0);
    });

    it('renders artifact approvals while hiding process-bound requests on inactive sessions', async () => {
        const UntypedAgentInputPermissionRequests = AgentInputPermissionRequests as React.ComponentType<any>;
        capturedPermissionPromptCardProps.length = 0;
        capturedApprovalPromptCardProps.length = 0;
        capturedUserActionPromptCardProps.length = 0;

        const screen = await renderScreen(React.createElement(UntypedAgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null },
            ],
            approvalRequests: [
                {
                    artifact: {
                        id: 'approval-1',
                        header: { v: 1, kind: 'approval_request.v1', title: 'Approve', approvalStatus: 'open', sessionId: 's1' },
                        title: 'Approve',
                        headerVersion: 1,
                        seq: 1,
                        createdAt: 1,
                        updatedAt: 1,
                        isDecrypted: true,
                    },
                    approval: {
                        v: 1,
                        status: 'open',
                        createdAtMs: 1,
                        updatedAtMs: 1,
                        createdBy: { surface: 'agent', sessionId: 's1' },
                        requestedSurface: 'agent',
                        actionId: 'session.list',
                        actionArgs: {},
                        summary: 'List sessions',
                    },
                },
            ],
            userActionRequests: [
                {
                    id: 'u1',
                    kind: 'user_action',
                    tool: 'AskUserQuestion',
                    arguments: { question: 'How should Claude resume this session?' },
                    createdAt: null,
                },
            ],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: false,
            disabledReason: 'inactive',
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        }));

        expect(screen.findByTestId('agentInput.permissionRequests.chrome')).toBeTruthy();
        expect(capturedPermissionPromptCardProps).toHaveLength(0);
        expect(capturedApprovalPromptCardProps).toHaveLength(1);
        expect(capturedUserActionPromptCardProps).toHaveLength(0);
    });

    describe('a pending approval below earlier failures', () => {
        const approval = (id: string, status: 'open' | 'executed') => ({
            artifact: {
                id,
                header: { v: 1, kind: 'approval_request.v1', title: id, approvalStatus: status, sessionId: 's1' },
            },
            approval: {
                v: 1,
                status,
                createdAtMs: 1,
                updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 's1' },
                requestedSurface: 'agent',
                actionId: 'deployments.environments.create',
                actionArgs: {},
                summary: id,
            },
        }) as unknown as NonNullable<React.ComponentProps<typeof AgentInputPermissionRequestsComponent>['approvalRequests']>[number];
        // A 1280 × 577 window leaves the tray this little room above the input.
        const SHORT_TRAY_PX = 160;
        const props = (approvals: ReturnType<typeof approval>[]) => ({
            sessionId: 's1',
            permissionRequests: [],
            approvalRequests: approvals,
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: SHORT_TRAY_PX,
            maxHeightCeilingPx: SHORT_TRAY_PX,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>);
        const FOLD_TEST_ID = 'agentInput.permissionRequests.earlierFailures';
        // The fold row's expanded state as assistive technology reads it.
        const foldExpanded = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen
            .findAll((node) => node.props?.testID === FOLD_TEST_ID && node.props.accessibilityState !== undefined)
            .at(0)?.props.accessibilityState?.expanded;

        it('gives the pending approval the whole tray and folds the failures into one row it reaches after it', async () => {
            capturedApprovalPromptCardProps.length = 0;
            const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, props([
                approval('failed-1', 'executed'), approval('failed-2', 'executed'), approval('pending', 'open'),
            ])));
            const shownIds = () => screen.findAll((node) => String(node.type) === 'ApprovalPromptCard').map((node) => node.props.artifact.id);

            // Only the pending request takes the tray, with all of its room, so Approve is in view without dismissing anything.
            expect(shownIds()).toEqual(['pending']);
            const pendingBound = capturedApprovalPromptCardProps.filter((card) => card.artifact && (card.artifact as { id: string }).id === 'pending').at(-1)?.roomBoundPx;
            expect(pendingBound).toBeGreaterThanOrEqual(SHORT_TRAY_PX - 8);

            // One quiet row stands for both failures; keyboard and screen readers reach the pending approval first.
            expect(screen.findByTestId(FOLD_TEST_ID)).toBeTruthy();
            expect(foldExpanded(screen)).toBe(false);
            const order = screen.findAll((node) => String(node.type) === 'ApprovalPromptCard' || node.props?.testID === FOLD_TEST_ID)
                .map((node) => String(node.type) === 'ApprovalPromptCard' ? node.props.artifact.id : 'fold');
            expect(order[0]).toBe('pending');
            expect(order).toContain('fold');

            // Show lists each failure once, and the pending approval stays first.
            await screen.pressByTestIdAsync(FOLD_TEST_ID);
            expect(shownIds()).toEqual(['pending', 'failed-1', 'failed-2']);
            expect(foldExpanded(screen)).toBe(true);
        });

        it.each([false, true])('reveals the pending request when earlier failures are shown (question=%s)', async (hasQuestion) => {
            const { act } = await import('react-test-renderer');
            trayScrollToEnd.mockClear();
            cardsReportHeights = true;
            onTestFinished(() => { cardsReportHeights = false; });
            const failures = [approval('failed-1', 'executed'), approval('failed-2', 'executed')];
            const screen = await renderScreen(<AgentInputPermissionRequests
                {...props(hasQuestion ? failures : [...failures, approval('pending', 'open')])}
                questionRequests={hasQuestion ? [
                    { id: 'question', kind: 'user_action', tool: 'AskUserQuestion', arguments: {}, createdAt: null },
                ] : []}
            />);
            const layOut = async () => {
                const scroll = screen.findAll((node) => String(node.type) === 'ScrollView').at(0);
                await act(async () => { scroll?.props.onContentSizeChange?.(1280, 900); });
            };
            await layOut();
            expect(trayScrollToEnd).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync(FOLD_TEST_ID);
            await layOut();
            expect(trayScrollToEnd).toHaveBeenCalledTimes(1);
            // Only the Show itself moves the tray; later layouts leave the person's own scroll alone.
            await layOut();
            expect(trayScrollToEnd).toHaveBeenCalledTimes(1);
        });

        it('pages only the pending approvals', async () => {
            const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, props([
                approval('failed-1', 'executed'), approval('pending', 'open'),
            ])));
            expect(screen.findAll((node) => String(node.type) === 'ApprovalPromptCard').map((node) => node.props.artifact.id)).toEqual(['pending']);
            expect(screen.findByTestId('agentInput.permissionRequests.pager')).toBeNull();
            expect(screen.findByTestId(FOLD_TEST_ID)).toBeTruthy();
        });

        it('keeps failures as cards when nothing is pending', async () => {
            const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, props([
                approval('failed-1', 'executed'), approval('failed-2', 'executed'),
            ])));
            const cards = screen.findAll((node) => String(node.type) === 'ApprovalPromptCard');
            expect(cards.map((node) => node.props.artifact.id)).toEqual(['failed-1', 'failed-2']);
            expect(screen.findByTestId(FOLD_TEST_ID)).toBeNull();
            // One failure leads in full; each later one is its head line, so the transcript keeps the room.
            expect(cards.map((node) => node.props.settledPresentation ?? 'full')).toEqual(['full', 'line']);
        });

        it('brings an approval that never started back once nothing waits, and never counts it as a failure', async () => {
            const notStarted = approval('not-started', 'open');
            const left = { ...notStarted, approval: { ...notStarted.approval, v: 2, status: 'approved', actionId: 'account.name.set', actionArgs: { name: 'Captain' },
                decision: { kind: 'approve', decidedAtMs: 2 }, approval: { flow: 'deferred', result: 'required' },
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: 'home', actionId: 'account.name.set',
                    requestId: 'request', caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 } } } } as unknown as typeof notStarted;
            const waiting = await renderScreen(React.createElement(AgentInputPermissionRequests, props([left, approval('pending', 'open')])));
            expect(waiting.findAll((node) => String(node.type) === 'ApprovalPromptCard').map((node) => node.props.artifact.id)).toEqual(['pending']);
            expect(waiting.findByTestId(FOLD_TEST_ID)).toBeNull();
            const answered = await renderScreen(React.createElement(AgentInputPermissionRequests, props([left])));
            expect(answered.findAll((node) => String(node.type) === 'ApprovalPromptCard').map((node) => node.props.artifact.id)).toEqual(['not-started']);
        });

        it('lists shown earlier failures after the first as lines too, and never folds a pending request', async () => {
            const screen = await renderScreen(React.createElement(AgentInputPermissionRequests, props([
                approval('failed-1', 'executed'), approval('failed-2', 'executed'), approval('pending', 'open'),
            ])));
            await screen.pressByTestIdAsync(FOLD_TEST_ID);
            const cards = screen.findAll((node) => String(node.type) === 'ApprovalPromptCard');
            expect(cards.map((node) => [node.props.artifact.id, node.props.settledPresentation ?? 'full']))
                .toEqual([['pending', 'full'], ['failed-1', 'full'], ['failed-2', 'line']]);
        });
    });

    it('returns null without running tray hooks when there are no active requests or when inactive with no approvals', async () => {
        useSessionDisplayTitlesSpy.mockClear();
        useCurrentUiContextLocalCommandsSpy.mockClear();

        const emptyScreen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [],
            questionRequests: [],
            approvalRequests: [],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: true,
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(emptyScreen.findByTestId('agentInput.permissionRequests.chrome')).toBeNull();
        expect(useSessionDisplayTitlesSpy).toHaveBeenCalledTimes(0);
        expect(useCurrentUiContextLocalCommandsSpy).toHaveBeenCalledTimes(0);

        const inactiveScreen = await renderScreen(React.createElement(AgentInputPermissionRequests, {
            sessionId: 's1',
            permissionRequests: [
                { id: 'p1', kind: 'permission', tool: 'execute', arguments: { command: 'pwd' }, createdAt: null },
            ],
            questionRequests: [
                { id: 'q1', kind: 'permission', tool: 'AskUserQuestion', arguments: {}, createdAt: null },
            ],
            approvalRequests: [],
            permissionLocationsById: new Map(),
            metadata: null,
            canApprovePermissions: false,
            disabledReason: 'inactive',
            maxHeightPx: 200,
            onContentSizeChange: () => {},
            onLayout: () => {},
            onScroll: () => {},
            fadeVisibility: { top: false, bottom: false },
        } satisfies React.ComponentProps<typeof AgentInputPermissionRequestsComponent>));

        expect(inactiveScreen.findByTestId('agentInput.permissionRequests.chrome')).toBeNull();
        expect(useSessionDisplayTitlesSpy).toHaveBeenCalledTimes(0);
        expect(useCurrentUiContextLocalCommandsSpy).toHaveBeenCalledTimes(0);
    });
});
