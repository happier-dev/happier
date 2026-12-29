import * as React from 'react';
import { View } from 'react-native';
import type { HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { SESSION_HEADER_ICON_SIZE_PX } from '@/components/sessions/actions/sessionHeaderIconMetrics';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useSessionListRenderableWithServerScope, useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

import { readSessionFollowHeaderPreset, sessionFollowPresetLabel } from './sessionFollowHeaderPreset';
import { useSessionFollowDisplayRules } from './useSessionFollowDisplayPreset';

const FOLLOW_CHIP_TEST_ID = 'session-header-follow-chip';

/**
 * The session header's Follow chip (lab P2-A): how much you hear about this session, opening the one
 * shared Follow editor. Wide headers show the level ("Important ⌄"); folded phone headers keep the
 * bell, which pushes the Follow page. Reads only the synced viewer facts, never a Follow request.
 */
export function SessionFollowHeaderChip(
  props: Readonly<{
    sessionId: string;
    serverId: string | null;
    compact: boolean;
    anchorRef: React.RefObject<View | null>;
    open: boolean;
    onPress: (focusReturnRef: React.RefObject<HappierFocusable | null>, openerTestId: string) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const focusReturnRef = React.useRef<HappierFocusable>(null);
  const bindControl = React.useCallback((control: HappierFocusable | null) => {
    focusReturnRef.current = control;
  }, []);
  const press = () => props.onPress(focusReturnRef, FOLLOW_CHIP_TEST_ID);
  const row = useSessionListRenderableWithServerScope(props.serverId, props.sessionId);
  const { defaults, matchedPolicy } = useSessionFollowDisplayRules(props.serverId, props.sessionId, row);
  const preset = useSessionSelector(
    props.sessionId, props.serverId,
    session => session ? readSessionFollowHeaderPreset(session, defaults, matchedPolicy) : null,
  );
  if (preset === null) return null;
  const label = sessionFollowPresetLabel(preset);
  const glyph = (
    <Icon
      name={preset === 'none' ? 'bell-slash' : 'bell'}
      size={props.compact ? SESSION_HEADER_ICON_SIZE_PX : 14}
      color={theme.colors.chrome.header.foreground}
    />
  );
  return (
    <View ref={props.anchorRef} collapsable={false}>
      {props.compact ? (
        <IconButton
          testID={FOLLOW_CHIP_TEST_ID}
          icon={glyph}
          variant="plain"
          accessibilityLabel={t('session.follow.editor.title')}
          tooltip={label}
          expanded={props.open}
          controlRef={bindControl}
          // The header keeps 6 px between its actions: neighbouring hit areas split it.
          interactiveTargetGapPx={6}
          onPress={press}
        />
      ) : (
        <ToolbarButton
          testID={FOLLOW_CHIP_TEST_ID}
          label={label}
          icon={glyph}
          trailing={
            <Icon
              name="caret-down"
              size={12}
              color={theme.colors.text.secondary}
            />
          }
          active={props.open}
          controlRef={bindControl}
          accessibilityLabel={`${t('session.follow.editor.title')}: ${label}`}
          onPress={press}
        />
      )}
    </View>
  );
}
