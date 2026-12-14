// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { DECISION_ACTION_IDS, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installDemoBrowserStorage } from '../runtime/demoStorage';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const route = vi.hoisted(() => ({
  pathname: '/session/demo-session-checkout',
}));
// Routing and the popover's portal/measurement are the boundaries; the menu, card, store and Actions are real.
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      pathname: () => route.pathname,
    }).module,
);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);

// The demo entry installs volatile storage before the app graph evaluates.
installDemoBrowserStorage();
const restoreBrowserLocks = installBrowserStorageLockBoundary();
afterAll(restoreBrowserLocks);
const { bootDemoRuntime } = await import('../runtime/demoBoot');
const { createDefaultActionExecutor } =
  await import('@/sync/ops/actions/defaultActionExecutor');
const { DemoChromeButton } = await import('./DemoChromeButton');
const { DemoRootChrome } = await import('./DemoRootChrome');
const { DemoTryThisCard } = await import('./DemoTryThisCard');
const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
/** The desktop shell's column decision, as `SidebarNavigator` provides it. */
function InShell(props: Readonly<{ columnVisible: boolean; children: React.ReactNode }>) {
    return <AppShellColumnContext.Provider value={{ present: true, columnVisible: props.columnVisible }}>{props.children}</AppShellColumnContext.Provider>;
}
const { readDemoTryThisState } = await import('./tryThisProgress');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
// The demo root's own projection: signed-in display with no credentials. The root floats the card wherever the
// desktop shell stands.
function DemoHarness(props: Readonly<{ children?: React.ReactNode }>) {
    return <InjectedAuthProvider credentials={null} authenticatedDisplay><DemoRootChrome />{props.children}</InjectedAuthProvider>;
}
/** The browser viewport is the boundary the shell's phone/desktop decision reads (jsdom lays out nothing). */
function resizeWindow(width: number, height = 900) {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, get: () => width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, get: () => height });
    window.dispatchEvent(new Event('resize'));
}
resizeWindow(1440);
// Still capture at boot materializes the waiting approval without timers; the page itself is not a capture.
const { story, scope } = await bootDemoRuntime(
  new URL('?capture', location.href),
);

let root: Root | null = null;
let container: HTMLElement | null = null;
async function render(element: React.ReactElement): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
  return container;
}
const byTestId = (testID: string) =>
  container?.querySelector<HTMLElement>(`[data-testid="${testID}"]`) ?? null;
async function press(testID: string) {
  const node = byTestId(testID);
  expect(node, testID).not.toBeNull();
  await act(async () => {
    node!.click();
  });
}
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

it('opens a quiet Demo menu whose Get Happier runs the links Action and whose Reset reloads', async () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  const reload = vi.fn();
  vi.spyOn(globalThis, 'location', 'get').mockReturnValue({
    ...window.location,
    reload,
  } as Location);
  await render(<InShell columnVisible><DemoChromeButton placement="titleStrip" /></InShell>);
  expect(
    byTestId('demo-chrome-button-titleStrip')?.getAttribute('aria-expanded'),
  ).toBe('false');
  expect(byTestId('demo-menu-reset')).toBeNull();

  await press('demo-chrome-button-titleStrip');
  expect(
    byTestId('demo-chrome-button-titleStrip')?.getAttribute('aria-expanded'),
  ).toBe('true');
  expect(container?.textContent).toContain('Reset demo');
  expect(container?.textContent).toContain('Get Happier');
  // While the card floats in the corner, the menu is exactly the two actions.
  expect(byTestId('demo-try-this')).toBeNull();

  await press('demo-menu-get-happier');
  await vi.waitFor(() =>
    expect(opened).toHaveBeenCalledWith('https://happier.dev', '_blank', 'noopener,noreferrer'),
  );
  expect(byTestId('demo-menu-reset')).toBeNull();

  await press('demo-chrome-button-titleStrip');
  await press('demo-menu-reset');
  expect(reload).toHaveBeenCalledTimes(1);
});

it('carries the Try this list in the phone menu, beside the same two actions', async () => {
  await render(<DemoChromeButton placement="phone" />);
  await press('demo-chrome-button-phone');
  expect(byTestId('demo-try-this')).not.toBeNull();
  expect(byTestId('demo-try-this-progress')?.textContent).toBe('0 of 4');
  // The goals are the menu's own rows, on the menu's surface, before the same two actions.
  for (const goal of ['approve', 'inspect', 'collaborate', 'palette']) {
    expect(byTestId(`demo-try-this-goal-${goal}`), goal).not.toBeNull();
  }
  expect(byTestId('demo-menu-reset')).not.toBeNull();
  expect(byTestId('demo-menu-get-happier')).not.toBeNull();
  // Inside the menu the list has no fold or hide control: the menu itself is its presentation.
  expect(byTestId('demo-try-this-fold')).toBeNull();
  expect(byTestId('demo-try-this-dismiss')).toBeNull();
});

it('floats the card as a folded pill on desktop, outside the column, and leaves phones to the menu', async () => {
  // The column's visibility no longer matters: the card is the page's, never the Sessions column's.
  await render(<DemoHarness><InShell columnVisible={false}><DemoChromeButton placement="titleStrip" /></InShell></DemoHarness>);
  expect(byTestId('demo-try-this-fold')?.getAttribute('aria-expanded')).toBe('false');
  expect(byTestId('demo-try-this-progress')?.textContent).toBe('0 of 4');
  expect(byTestId('demo-try-this-dismiss')).not.toBeNull();
  // Folded, it is one line: no goals and no Get Happier until the visitor opens it.
  expect(byTestId('demo-try-this-goal-approve')).toBeNull();
  expect(byTestId('demo-try-this-get-happier')).toBeNull();
  await press('demo-chrome-button-titleStrip');
  expect(byTestId('demo-menu-reset')).not.toBeNull();
  expect(container?.querySelectorAll('[data-testid="demo-try-this"]').length).toBe(1);
  await press('demo-chrome-button-titleStrip');

  await act(async () => resizeWindow(390));
  try {
    expect(byTestId('demo-try-this')).toBeNull();
  } finally {
    await act(async () => resizeWindow(1440));
  }
  expect(byTestId('demo-try-this')).not.toBeNull();
});

it('draws the phone pill only where no title strip stands', async () => {
  await render(<InShell columnVisible={false}><DemoChromeButton placement="phone" /></InShell>);
  expect(byTestId('demo-chrome-button-phone')).toBeNull();
});

it('ticks goals from real outcomes: the approved preview, then a visited terminal route; opens, folds after a goal and hides', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
  try {
    await render(
      <DemoHarness />,
    );
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('0 of 4');

    const [, permissionAction] = DECISION_ACTION_IDS;
    const executor = createDefaultActionExecutor();
    const sessionId = story.featuredSessionId;
    const context = { surface: 'ui' as const, serverId: scope.serverId };
    const first = story.featuredTurn[0].content.v;
    if (first.role !== 'user' || first.content.type !== 'text') throw new Error('Expected the story prompt');
    const message = first.content.text;
    await act(async () => {
      await expect(executor.execute(permissionAction, { sessionId, requestId: story.pendingApproval.id, decision: 'deny' }, context))
        .resolves.toMatchObject({ ok: true });
      await expect(executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message, localId: 'try-this-replay' }, context))
        .resolves.toMatchObject({ ok: true });
    });
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('0 of 4');
    const requestId = Object.keys(storage.getState().sessions[sessionId].agentState?.requests ?? {})[0];
    expect(requestId).toBeDefined();
    expect(requestId).not.toBe(story.pendingApproval.id);
    const result = await act(async () =>
      executor.execute(permissionAction, { sessionId, requestId, decision: 'allow' }, context),
    );
    expect(result).toMatchObject({ ok: true });
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('1 of 4');
    expect(readDemoTryThisState().done.has('approve')).toBe(true);

    // The finished approval's continuation is the only pending work; the checklist adds none.
    const pendingAfterApproval = vi.getTimerCount();
    route.pathname = `/session/${story.featuredSessionId}/terminal`;
    await act(async () => {
      root!.render(
        <DemoHarness />,
      );
    });
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('2 of 4');
    expect(vi.getTimerCount()).toBe(pendingAfterApproval);

    await press('demo-try-this-fold');
    expect(readDemoTryThisState().folded).toBe(false);
    expect(byTestId('demo-try-this-get-happier')).not.toBeNull();
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('2 of 4');
    // A goal row opens its place and folds the card back to its pill, so it never rests over that place.
    await press('demo-try-this-goal-palette');
    expect(byTestId('demo-try-this-progress')?.textContent).toBe('3 of 4');
    expect(readDemoTryThisState().folded).toBe(true);
    expect(byTestId('demo-try-this-goal-approve')).toBeNull();
    expect(byTestId('demo-try-this-get-happier')).toBeNull();

    await press('demo-try-this-dismiss');
    expect(readDemoTryThisState().dismissed).toBe(true);
    expect(vi.getTimerCount()).toBe(pendingAfterApproval);
  } finally {
    vi.useRealTimers();
  }
});

it('moves the hidden card into the Demo menu, so the checklist stays one press away', async () => {
  expect(readDemoTryThisState().dismissed).toBe(true);
  await render(<DemoHarness><InShell columnVisible><DemoChromeButton placement="titleStrip" /></InShell></DemoHarness>);
  expect(byTestId('demo-try-this')).toBeNull();
  await press('demo-chrome-button-titleStrip');
  expect(byTestId('demo-try-this')).not.toBeNull();
  expect(byTestId('demo-try-this-fold')).toBeNull();
  expect(byTestId('demo-try-this-progress')?.textContent).toBe('3 of 4');
});

it('presents a demo refusal as a calm Not in the demo notice whose Get Happier opens the site', async () => {
    const { alertActionFailure } = await import('@/utils/errors/alertActionFailure');
    const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    // The same refusal an unsupported Action returns through the slot, as its presenter receives it.
    const refused = await createDefaultActionExecutor().execute('artifacts.delete' as never, { artifactId: story.artifacts[0].id }, { surface: 'ui', serverId: scope.serverId });
    expect(refused).toMatchObject({ ok: false, errorCode: 'demo_unavailable' });
    alertActionFailure({ reason: 'Couldn’t delete', code: refused.ok ? null : refused.errorCode });
    expect(alert).not.toHaveBeenCalled();
    const notice = readPresentationNotice();
    expect(notice).toMatchObject({ message: 'Not in the demo', severity: 'info', action: { label: 'Get Happier' } });
    notice!.action!.run();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('https://happier.dev', '_blank', 'noopener,noreferrer'));
    retirePresentationNotice();

    // Any other definite failure keeps its ordinary alert.
    alertActionFailure({ reason: 'Couldn’t delete', code: 'artifact_not_found' });
    expect(alert).toHaveBeenCalledTimes(1);
});

it('renders any state card whose cause is the demo as Not in the demo with Get Happier', async () => {
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await render(<SurfaceStateCard testID="secret-view" kind="error" title="Couldn’t load the token" reason="Access denied"
        diagnosticCode="demo_unavailable" size="pane" />);
    expect(container?.textContent).toContain('Not in the demo');
    expect(container?.textContent).not.toContain('Couldn’t load the token');
    // A demo boundary is not a failure: a calm glyph, never the failed-planet scene.
    expect(byTestId('secret-view-scene')).toBeNull();
    const getHappier = [...container!.querySelectorAll<HTMLElement>('[role="button"]')].find(node => node.textContent?.includes('Get Happier'));
    expect(getHappier).toBeDefined();
    await act(async () => { getHappier!.click(); });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith('https://happier.dev', '_blank', 'noopener,noreferrer'));
});

it('keeps the menu checklist quiet on dock folds and unrelated Session publications', async () => {
  const { setDemoTryThisFolded } = await import('./tryThisProgress');
  const commits = vi.fn();
  const unrelated = story.sessions.find(session => session.id !== story.featuredSessionId)!;
  await render(
    <React.Profiler id="demo-try-this-menu" onRender={commits}>
      <DemoTryThisCard presentation="menu" />
    </React.Profiler>,
  );
  expect(byTestId('demo-try-this')).not.toBeNull();
  expect(commits).toHaveBeenCalledTimes(1);
  const before = storage.getState().sessions[unrelated.id];
  const folded = readDemoTryThisState().folded;
  try {
    await act(async () => {
      storage.getState().applySessions([{ ...before, seq: before.seq + 1, updatedAt: before.updatedAt + 1 }]);
    });
    expect(storage.getState().sessions[unrelated.id]).not.toBe(before);
    expect(commits).toHaveBeenCalledTimes(1);
    await act(async () => setDemoTryThisFolded(!folded));
    expect(readDemoTryThisState().folded).toBe(!folded);
    expect(commits).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => setDemoTryThisFolded(folded));
  }
});
