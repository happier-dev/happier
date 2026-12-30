/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { AgentInputActionMenuAction } from '../actionMenuActions';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Viewport dimensions are the platform boundary; the real RNW, Popover, push host, + menu and its hover intent run below it.
const platform = vi.hoisted(() => ({ width: 390 }));
const confirmDiscard = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: confirmDiscard } }).module,
);
vi.mock('react-native', async () => {
  const nativeWeb =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  const dimensions = () => ({ width: platform.width, height: 844, scale: 1, fontScale: 1 });
  return {
    ...nativeWeb,
    Dimensions: {
      get: dimensions,
      addEventListener: nativeWeb.Dimensions.addEventListener.bind(nativeWeb.Dimensions),
    },
    useWindowDimensions: dimensions,
  };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { View, Text } = await import('react-native');
const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
const { buildCollapsedExtraControlActions } = await import('../controls/buildCollapsedExtraControlActions');
const { createGoalActionChip } = await import('../definitions/createGoalActionChip');
const { AgentInputSelectionPopover } =
  await import('./AgentInputSelectionPopover');
const { AgentInputActionMenuSubmenuContext } =
  await import('./agentInputActionMenuSubmenu');
const { AgentInputContentPopover } =
  await import('../components/AgentInputContentPopover');
const { AgentInputActionMenuPopoverContent } =
  await import('../components/AgentInputActionMenuPopoverContent');
const { useAgentInputActionMenuSubmenu } =
  await import('../components/useAgentInputActionMenuSubmenu');

// PATTERNS-1110 (web 390): a + menu row's picker (Session Goal, Run a pattern) did nothing when tapped. On a phone
// the + menu is a panel and the row's picker pushes inside it, hiding the menu; the menu's hover intent then read
// the pointer leaving the hidden menu as leaving for good and closed the picker. A menu that pushes its submenus
// has no hover intent, as the shared dropdown's does not.
it('keeps a + menu row picker pushed inside the phone menu when the pointer leaves the hidden menu', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Harness() {
    const menuAnchor = React.useRef<React.ComponentRef<typeof View>>(null);
    const rowAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(
      null,
    );
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const actions = React.useMemo(
      (): readonly AgentInputActionMenuAction[] => [
        {
          id: 'goal',
          section: 'controls',
          testID: 'goal-row',
          label: 'Goal',
          opensPicker: true,
          onPress: () => setPickerOpen(true),
        },
      ],
      [],
    );
    const menu = useAgentInputActionMenuSubmenu({
      actions,
      menuOpen: true,
      submenuOpen: pickerOpen,
      rowAnchorRef,
      returnToMenu: () => setPickerOpen(false),
    });
    return (
      <>
        <View ref={menuAnchor}>
          <Text>+</Text>
        </View>
        <AgentInputContentPopover
          open
          anchorRef={menuAnchor}
          onRequestClose={() => {}}
          content={(args) => (
            <AgentInputActionMenuPopoverContent
                    // The composer's wiring (AgentInputOverlayLayer): a menu that pushes opens its rows by press only.
                    actionMenuActions={args.pushesSubmenus ? menu.pressActions : menu.actions}
                    onPointerLeave={args.pushesSubmenus ? undefined : menu.onMenuPointerLeave}
                >
              {pickerOpen ? (
                <AgentInputActionMenuSubmenuContext.Provider
                  value={menu.submenu}
                >
                  <AgentInputSelectionPopover
                    open
                    anchorRef={rowAnchorRef}
                    onRequestClose={() => setPickerOpen(false)}
                  >
                    {() => <Text testID="goal-picker">Set goal</Text>}
                  </AgentInputSelectionPopover>
                </AgentInputActionMenuSubmenuContext.Provider>
              ) : null}
            </AgentInputActionMenuPopoverContent>
          )}
        />
      </>
    );
  }
  const pushedPicker = () =>
    document.querySelector(
      '[data-testid="popover-push.view"] [data-testid="goal-picker"]',
    );
  try {
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="goal-row"]')).not.toBeNull(),
    );
    await act(async () => {
      (
        document.querySelector('[data-testid="goal-row"]') as HTMLElement
      ).click();
    });
    await vi.waitFor(() => expect(pushedPicker()).not.toBeNull());
    // The menu is hidden under the pushed view: the mouse now reads as outside it.
    const menu = document.querySelector(
      '[data-testid="agent-input-action-menu-overlay"]',
    )!;
    await act(async () => {
      menu.dispatchEvent(
        new MouseEvent('pointerout', {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
      menu.dispatchEvent(
        new MouseEvent('mouseout', {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(pushedPicker()).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([390, 1200])('keeps the Actions Goal draft after cancelling Escape at %ipx', async width => {
  platform.width = width;
  confirmDiscard.mockReset();
  const response = createDeferred<boolean>();
  confirmDiscard.mockReturnValueOnce(response.promise);
  confirmDiscard.mockResolvedValueOnce(false);
  if (width === 1200) confirmDiscard.mockResolvedValueOnce(false);
  confirmDiscard.mockResolvedValueOnce(true);
  const closeMenu = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Harness() {
    const menuAnchor = React.useRef<React.ComponentRef<typeof View>>(null);
    const rowAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const [pickerOpen, setPickerOpen] = React.useState(false);
    const goal = createGoalActionChip({
      snapshot: null,
      editableGoal: true,
      currentObjective: null,
      onSetGoal: async () => ({ ok: true }),
    });
    const [goalRow] = Object.values(buildCollapsedExtraControlActions({
      chips: [goal],
      tint: '#000',
      dismiss: () => {},
      blurInput: () => {},
      openCollapsedOptionsPopover: () => setPickerOpen(true),
    })).flat();
    const menu = useAgentInputActionMenuSubmenu({
      actions: [{ ...goalRow!, section: 'controls', testID: 'goal-row' }],
      menuOpen: true,
      submenuOpen: pickerOpen,
      rowAnchorRef,
      returnToMenu: () => setPickerOpen(false),
    });
    return (
      <>
        <View ref={menuAnchor}>
          <Text>+</Text>
        </View>
        <AgentInputContentPopover
          open
          anchorRef={menuAnchor}
          onRequestClose={closeMenu}
          content={args => (
            <AgentInputActionMenuPopoverContent
              actionMenuActions={args.pushesSubmenus ? menu.pressActions : menu.actions}
              onPointerLeave={args.pushesSubmenus ? undefined : menu.onMenuPointerLeave}
            >
              {pickerOpen ? (
                <AgentInputActionMenuSubmenuContext.Provider value={menu.submenu}>
                  {goal.renderCollapsedPopover!({ anchorRef: rowAnchorRef, onRequestClose: () => setPickerOpen(false) })}
                </AgentInputActionMenuSubmenuContext.Provider>
              ) : null}
            </AgentInputActionMenuPopoverContent>
          )}
        />
        <button data-testid="outside-goal-editor">Outside editor</button>
      </>
    );
  }

  const goalRow = () => document.querySelector<HTMLElement>('[data-testid="goal-row"]');
  const objective = () => document.querySelector<HTMLTextAreaElement>('[data-testid="session-goal-objective-input"]');
  try {
    await act(async () => root.render(<Harness />));
    await vi.waitFor(() => expect(goalRow()).not.toBeNull());
    await act(async () => goalRow()!.click());
    await vi.waitFor(() => expect(objective()).not.toBeNull());
    const input = objective()!;
    expect(Boolean(input.closest('[data-testid="popover-push.view"]'))).toBe(width === 390);
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Keep this Goal draft');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = document.querySelector('[data-testid="session-goal-save-button"]')!;
    expect(save.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => {
      const handled = !input.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }));
      expect(handled).toBe(true);
    });
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(objective()).toBe(input);
    await act(async () => { response.resolve(false); });
    expect(objective()).toBe(input);
    expect(input.value).toBe('Keep this Goal draft');
    expect(closeMenu).not.toHaveBeenCalled();

    const outside = document.querySelector<HTMLElement>('[data-testid="outside-goal-editor"]')!;
    if (width === 390) {
      await act(async () => {
        const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
        Object.defineProperty(down, 'pointerType', { value: 'mouse' });
        outside.dispatchEvent(down);
        outside.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      });
      expect(closeMenu).not.toHaveBeenCalled();
      expect(confirmDiscard).toHaveBeenCalledTimes(2);
      expect(objective()).toBe(input);
      expect(input.value).toBe('Keep this Goal draft');
    } else {
      for (const promptCount of [2, 3]) {
        await act(async () => { input.focus(); outside.focus(); });
        expect(closeMenu).not.toHaveBeenCalled();
        expect(confirmDiscard).toHaveBeenCalledTimes(promptCount);
        expect(objective()).toBe(input);
        expect(input.value).toBe('Keep this Goal draft');
      }
    }

    const leaveTestId = width === 390 ? 'popover-push.back' : 'session-goal-cancel-button';
    const leave = document.querySelector<HTMLElement>(`[data-testid="${leaveTestId}"]`)!;
    await act(async () => leave.click());
    expect(confirmDiscard).toHaveBeenCalledTimes(width === 1200 ? 4 : 3);
    expect(objective()).toBeNull();
    expect(closeMenu).not.toHaveBeenCalled();
    await act(async () => goalRow()!.click());
    expect(objective()?.value).toBe('');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    platform.width = 390;
  }
});
