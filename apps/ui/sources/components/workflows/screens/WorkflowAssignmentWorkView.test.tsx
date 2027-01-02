import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import type { AssignmentWorkEntry } from '../library/assignmentRunsToday';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { navigate } }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock({ useWindowDimensions: () => viewport });
    return { ...native, Dimensions: { ...native.Dimensions, get: () => viewport } };
});
vi.mock('@/sync/sync', () => ({ sync: { hydrateSessionListRows: async () => {} } }));
const { WorkflowAssignmentWorkView } = await import('./WorkflowAssignmentWorkView');

const serverId = 'home-a';
const previous = storage.getState();
const entry = (key: string, group: AssignmentWorkEntry['group'], more: Partial<AssignmentWorkEntry> = {}) => ({
    key, run: { id: key, state: 'succeeded' } as AssignmentWorkEntry['run'], task: null, report: null, group, title: `Issue ${key}`, at: Date.now(), href: `/run/${key}`,
    worker: { serverId, sessionId: key }, ...more }) satisfies AssignmentWorkEntry;
const asking = entry('asks', 'needs_you', { href: buildScopedSessionRouteHref({ serverId, sessionId: 'asks' }) });
const working = entry('works', 'working');
const withTask = entry('checked', 'ready_for_review', { task: { id: 'todo' } as AssignmentWorkEntry['task'], href: '/task/todo' });
// Enough cards for a phone to show one group at a time.
const all = [asking, working, withTask, ...Array.from({ length: 8 }, (_, index) => entry(`done-${index}`, 'done'))];

async function show(onOpenBeside = vi.fn(), entries: readonly AssignmentWorkEntry[] = all) {
    const screen = await renderScreen(<WorkflowAssignmentWorkView work={{ entries, done: 8 }} period="today" onPeriod={() => {}} onOpenBeside={onOpenBeside} notice={null} />);
    return { screen, onOpenBeside };
}

beforeEach(() => {
    navigate.mockClear();
    storage.setState({ sessions: {
        asks: createSessionFixture({ id: 'asks', serverId, active: true, metadata: { path: '/tmp', host: 'host', name: 'The answering chat' } as never,
            agentState: { requests: { ask: { tool: 'AskUserQuestion', kind: 'user_action', createdAt: Date.now(), turnId: 'turn', questionV1: { mode: 'wait', type: 'decision', lasting: false },
                arguments: { questions: [{ id: 'send', selection: 'single', required: true, question: 'The answer is written',
                    options: [{ id: 'yes', label: 'Send it', description: 'The person gets it now' }, { id: 'no', label: 'Change it', description: 'It stays here' }] }] } } } } as never }),
        works: createSessionFixture({ id: 'works', serverId, active: true, thinking: true, metadata: { path: '/tmp', host: 'host', name: 'The repairing chat', sessionWorkStateV1: {
            v: 1, backendId: 'claude', updatedAt: Date.now(), items: [
                { id: 'a', kind: 'task', origin: 'vendor', status: 'complete', title: 'Find it', updatedAt: 1 },
                { id: 'b', kind: 'task', origin: 'vendor', status: 'active', title: 'Repair it', updatedAt: 2 },
            ] } } as never }),
    } });
});
afterEach(async () => { await standardCleanup(); storage.setState(previous); Object.assign(viewport, { width: 1440, height: 900 }); });

const answer = (screen: Awaited<ReturnType<typeof show>>['screen']) =>
    screen.findAll(node => node.props?.title === 'Send it' && typeof node.props?.display === 'string')[0]!;

it('leaves the page its one strong button, and opens a Session and a Run beside the Board and a Task on its page', async () => {
    const { screen, onOpenBeside } = await show();
    expect(answer(screen).props.display).toBe('secondary');
    // Columns scroll their cards by themselves and draw none in this environment: the Board itself says which one was pressed.
    const open = async (entry: AssignmentWorkEntry) => act(async () => { screen.findAll(node => node.props?.testID === 'workflow-work-board' && typeof node.props?.onOpen === 'function')[0]!.props.onOpen(entry); });
    await open(working);
    expect(onOpenBeside).toHaveBeenLastCalledWith({ kind: 'run', id: 'works' });
    await act(async () => screen.findByTestId('session-work-question:asks')!.findAll(node => node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function')[0]!.props.onPress());
    expect(onOpenBeside).toHaveBeenLastCalledWith({ kind: 'session', id: 'asks' });
    expect(navigate).not.toHaveBeenCalled();
    await open(withTask);
    expect(onOpenBeside).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith('/task/todo');
});

it('keeps the strong answer and the empty Waiting tab on a phone, where a card says what its agent does now and opens as a page', async () => {
    Object.assign(viewport, { width: 390, height: 844 });
    const { screen, onOpenBeside } = await show();
    expect(answer(screen).props.display).toBe('default');
    await screen.pressByTestIdAsync('workflow-work-board-tab:waiting');
    expect(screen.getTextContent()).toContain(t('sessionWork.board.nothingWaits'));
    await screen.pressByTestIdAsync('workflow-work-board-tab:working');
    expect(screen.getTextContent()).toContain('Repair it');
    expect(screen.getTextContent()).not.toContain('The repairing chat');
    await pressTestInstanceAsync(screen.findByTestId('workflow-work-board-card:works')!);
    expect(onOpenBeside).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/run/works');
});

it('says on a phone with no work at all what stands under each tab', async () => {
    Object.assign(viewport, { width: 390, height: 844 });
    const { screen } = await show(undefined, []);
    await screen.pressByTestIdAsync('workflow-work-board-tab:waiting');
    expect(screen.getTextContent()).toContain(t('sessionWork.board.nothingWaits'));
});

it.each([
    { waits: 'a plan', request: { tool: 'ExitPlanMode', kind: 'user_action', arguments: { plan: '# Plan\n\n## Open the shop on **Saturday**\n\nFirst the sign.' } }, says: 'Open the shop on Saturday' },
    { waits: 'a permission', request: { tool: 'Bash', kind: 'permission', arguments: { command: 'git push origin shop' } }, says: 'git push origin shop' },
])('says what $waits that waits is about, not only that somebody is needed', async ({ request, says }) => {
    const waiting = storage.getState().sessions.asks!;
    storage.setState({ sessions: { asks: { ...waiting, agentState: { requests: { ask: { createdAt: Date.now(), turnId: 'turn', ...request } } } as never } } });
    const { screen } = await show(undefined, [asking]);
    const card = screen.findByTestId('session-work-question:asks')!;
    expect(card.findAll(node => typeof node.props.children === 'string').map(node => node.props.children).join(' ')).toContain(says);
});
