import * as React from 'react';
import type { View } from 'react-native';

import { useSubmenuHoverIntent } from '@/components/ui/forms/dropdown/useSubmenuHoverIntent';

import type { AgentInputActionMenuAction } from '../actionMenuActions';
import type { AgentInputActionMenuSubmenu } from '../selection/agentInputActionMenuSubmenu';

/**
 * The composer's + menu opens a row's picker beside that row, as a submenu (calm-shell P3, lab
 * `cscomp:C2plus`). Every row records itself as the picker's anchor when it acts, so whatever it opens
 * hangs from it; a row that opens a picker (`opensPicker`) also opens on the shared hover intent and on
 * Right. The picker itself reads `AgentInputActionMenuSubmenuContext`.
 */
export function useAgentInputActionMenuSubmenu(
  params: Readonly<{
    actions: ReadonlyArray<AgentInputActionMenuAction>;
    /** The + menu is presented. */
    menuOpen: boolean;
    /** A picker opened from a row of this menu is open beside it. */
    submenuOpen: boolean;
    /** The anchor of a picker opened with `actionMenuRow`: set to the row that opened it. */
    rowAnchorRef: React.RefObject<View | null>;
    /** Close the picker and keep the + menu open. */
    returnToMenu: () => void;
  }>,
): Readonly<{
  actions: ReadonlyArray<AgentInputActionMenuAction>;
  /** The same rows without hover intent, for a menu that pushes its pickers in place (a phone): press only. */
  pressActions: ReadonlyArray<AgentInputActionMenuAction>;
  /** The pointer left the + menu's surface. */
  onMenuPointerLeave: (event: unknown) => void;
  submenu: AgentInputActionMenuSubmenu;
}> {
  const { rowAnchorRef } = params;
  const [rowElementsMap] = React.useState(() => new Map<string, View>());
  const rowElementsRef = React.useRef(rowElementsMap);
  const openRowIdRef = React.useRef<string | null>(null);
  const [openRowTitle, setOpenRowTitle] = React.useState<string | undefined>(undefined);
  const activeRowId = params.submenuOpen ? openRowIdRef.current : null;
  const hoverEnabled = params.menuOpen && !params.actions.some(action =>
    action.id === activeRowId && action.openOnHover === false,
  );
  const hover = useSubmenuHoverIntent({
    activeItemId: hoverEnabled ? activeRowId : null,
    enabled: hoverEnabled,
    closeSubmenu: params.returnToMenu,
  });

  const actions = React.useMemo(
    () =>
      params.actions.map((action): AgentInputActionMenuAction => {
        const activate = () => {
          rowAnchorRef.current = rowElementsRef.current.get(action.id) ?? null;
          openRowIdRef.current = action.opensPicker ? action.id : null;
          setOpenRowTitle(action.label);
          action.onPress?.();
        };
        const opensPicker =
          action.opensPicker === true &&
          action.disabled !== true &&
          action.onPress !== undefined;
        return {
          ...action,
          rowRef: (element: View | null) => {
            if (element) rowElementsRef.current.set(action.id, element);
            else rowElementsRef.current.delete(action.id);
          },
          ...(action.onPress ? { onPress: activate } : {}),
          onHover: hoverEnabled ? () =>
            hover.hoverItem(action.id, opensPicker && action.openOnHover !== false ? activate : null) : undefined,
          ...(opensPicker
            ? {
                onKeyDown: (event: unknown) => {
                  const keyEvent = event as {
                    nativeEvent?: { key?: unknown };
                    key?: unknown;
                    preventDefault?: () => void;
                  };
                  if (
                    (keyEvent.nativeEvent?.key ?? keyEvent.key) !== 'ArrowRight'
                  )
                    return;
                  keyEvent.preventDefault?.();
                  activate();
                },
              }
            : {}),
        };
      }),
    [hover, hoverEnabled, params.actions, rowAnchorRef],
  );

  const pressActions = React.useMemo(
    () => actions.map(({ onHover: _hover, ...action }) => action),
    [actions],
  );

  const submenu = React.useMemo<AgentInputActionMenuSubmenu>(
    () => ({
      title: openRowTitle,
      returnToMenu: params.returnToMenu,
      onSurfacePointerChange: hover.surfacePointerChange,
    }),
    [hover.surfacePointerChange, openRowTitle, params.returnToMenu],
  );

  return { actions, pressActions, onMenuPointerLeave: hover.scheduleClose, submenu };
}
