import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ActionListMenu, ActionListSection } from '@/components/ui/lists/ActionListSection';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { openGetHappier } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

import { isDemoCaptureStill } from './demoCapture';
import { DemoTryThisCard, useDemoTryThisFloats } from './DemoTryThisCard';

/** The menu's width: two described rows, plus the Try this rows whenever the menu carries them. */
const DEMO_MENU_WIDTH_PX = 320;

/**
 * The demo's one quiet control in the shell chrome: a "Demo" pill whose menu offers Reset demo and Get
 * Happier. `titleStrip` stands at the end of the desktop title strip; `phone` in a phone head line (a tab's
 * glyphs, a Session's header, Home's actions), and only where no title strip stands. The menu also carries
 * the Try this rows whenever the checklist is not floating in the corner (a phone, a hidden card).
 */
export const DemoChromeButton = React.memo(function DemoChromeButton(
  props: Readonly<{ placement: 'titleStrip' | 'phone' }>,
) {
  const { theme } = useUnistyles();
  const shellPresent = useAppShellColumn().present;
  const floats = useDemoTryThisFloats(shellPresent);
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  const close = useEventCallback(() => setOpen(false));
  const toggle = useEventCallback(() => setOpen((value) => !value));
  // Reset is a reload: the volatile story, edits and scripts start over (Plan 05 R31/R37).
  const reset = useEventCallback(() => {
    setOpen(false);
    globalThis.location?.reload();
  });
  const getHappier = useEventCallback(() => {
    setOpen(false);
    void openGetHappier();
  });
  if (isDemoCaptureStill()) return null;
  // The desktop shell's title strip holds the one pill; a phone head line inside it draws none.
  if (props.placement === 'phone' && shellPresent) return null;
  const listInMenu = !floats;
  const ink = theme.colors.state.neutral.foreground;
  const menuLabel = t('common.demo.menuA11y');
  return (
    <View ref={anchorRef} collapsable={false} style={styles.anchor}>
      <HappierPressable
        testID={`demo-chrome-button-${props.placement}`}
        accessibilityRole="button"
        accessibilityLabel={menuLabel}
        expanded={open}
        hasPopup="menu"
        onPress={toggle}
        style={({ pressed }) => [
          styles.pill,
          pressed ? styles.pillPressed : null,
        ]}
      >
        <StatusPill
          variant="neutral"
          labelVariant="phrase"
          label={t('common.demo.label')}
          hideDot
          labelNumberOfLines={1}
          trailing={
            <Icon
              name={open ? 'caret-up' : 'caret-down'}
              size={ICON_SIZE.xxs}
              color={ink}
            />
          }
        />
      </HappierPressable>
      {open ? (
        <Popover
          open
          anchorRef={anchorRef}
          boundaryRef={null}
          placement="bottom"
          edgePadding={MENU_EDGE_PADDING}
          portal={MENU_PORTAL}
          maxWidthCap={DEMO_MENU_WIDTH_PX}
          onRequestClose={close}
          autoFocusOnOpen={Platform.OS === 'web' && !listInMenu}
        >
          {({ maxHeight, maxWidth }) => {
            const actions = (
              <ActionListSection
                separatorAbove={listInMenu}
                actions={[
                  {
                    id: 'reset',
                    testID: 'demo-menu-reset',
                    label: t('common.demo.reset'),
                    subtitle: t('common.demo.resetDetail'),
                    icon: (
                      <Icon
                        name="arrow-counter-clockwise"
                        size={ICON_SIZE.sm}
                        color={theme.colors.text.secondary}
                      />
                    ),
                    onPress: reset,
                  },
                  {
                    id: 'get-happier',
                    testID: 'demo-menu-get-happier',
                    label: t('common.demo.getHappier'),
                    subtitle: t('common.demo.getHappierDetail'),
                    icon: (
                      <Icon
                        name="arrow-square-out"
                        size={ICON_SIZE.sm}
                        color={theme.colors.text.secondary}
                      />
                    ),
                    onPress: getHappier,
                  },
                ]}
              />
            );
            return (
              <FloatingOverlay
                maxHeight={maxHeight}
                surfaceChrome="theme"
                containerStyle={{ width: Math.min(maxWidth, DEMO_MENU_WIDTH_PX) }}
              >
                {listInMenu ? (
                  <>
                    <DemoTryThisCard presentation="menu" onNavigate={close} />
                    {actions}
                  </>
                ) : <ActionListMenu label={menuLabel}>{actions}</ActionListMenu>}
              </FloatingOverlay>
            );
          }}
        </Popover>
      ) : null}
    </View>
  );
});

const MENU_EDGE_PADDING = { horizontal: 12, vertical: 12 } as const;
const MENU_PORTAL = {
  web: { target: 'body' },
  native: true,
  matchAnchorWidth: false,
  anchorAlign: 'end',
} as const;

const styles = StyleSheet.create(() => ({
  anchor: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pill: {
    borderRadius: 8,
  },
  pillPressed: {
    opacity: 0.72,
  },
}));
