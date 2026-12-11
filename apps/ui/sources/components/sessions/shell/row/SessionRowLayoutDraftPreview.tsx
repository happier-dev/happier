import * as React from 'react';
import { View } from 'react-native';
import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type {
  SessionListIdentityDisplay,
  SessionRowLayout,
} from '@happier-dev/protocol/account/settings/accountSettings';
import { useUnistyles } from 'react-native-unistyles';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { SessionRowLayoutPreview } from './SessionRowLayoutPreview';

/** The phone viewport the design labs and every phone capture use; a phone's list is no wider than its screen. */
const PHONE_VIEWPORT_WIDTH_PX = 390;

/**
 * The layout applies to every device, and the two places a row is read are not the same width: the Sessions column
 * (as wide as the shell's column) and a phone's list (the room the sheet gives it). Each is the real row, drawn
 * from the draft at that width.
 */
export const SessionRowLayoutDraftPreview = React.memo(
  function SessionRowLayoutDraftPreview(
    props: Readonly<{
      layout: SessionRowLayout;
      mark: SessionListIdentityDisplay;
      words: boolean;
    }>,
  ) {
    const { theme } = useUnistyles();
    // A phone's sheet gives the preset tiles the width of its list, so the tiles are already the phone-width rows and
    // there is no Sessions column to picture: the draft is not drawn a second time.
    if (useViewportClass() === 'compact') return null;
    return (
      <SectionContentRow>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: theme.space.s12,
          alignItems: 'flex-start',
        }}
      >
        <PreviewFrame
          surface="sidebar"
          caption={t('sessionRowLayout.previewSidebar')}
          style={{ width: HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX }}
          {...props}
        />
        <PreviewFrame
          surface="phone"
          caption={t('sessionRowLayout.previewPhone')}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX,
            maxWidth: PHONE_VIEWPORT_WIDTH_PX,
          }}
          {...props}
        />
      </View>
      </SectionContentRow>
    );
  },
);

function PreviewFrame(
  props: Readonly<{
    surface: 'sidebar' | 'phone';
    caption: string;
    style: React.ComponentProps<typeof View>['style'];
    layout: SessionRowLayout;
    mark: SessionListIdentityDisplay;
    words: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  return (
    <View
      testID={`session-row-layout-draft-preview:${props.surface}`}
      style={[
        {
          gap: theme.space.s4,
          paddingTop: theme.space.s8,
          paddingBottom: theme.space.s8,
          borderRadius: theme.borderRadius.md,
          backgroundColor: theme.colors.background.canvas,
        },
        props.style,
      ]}
    >
      <Text
        variant="meta"
        style={{
          color: theme.colors.text.secondary,
          paddingHorizontal: theme.space.s12,
        }}
      >
        {props.caption}
      </Text>
      <SessionRowLayoutPreview
        layout={props.layout}
        mark={props.mark}
        words={props.words}
      />
    </View>
  );
}
