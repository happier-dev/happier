import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type {
  SessionListIdentityDisplay,
  SessionRowLayout,
} from '@happier-dev/protocol/account/settings/accountSettings';
import { useUnistyles } from 'react-native-unistyles';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';
import { t, usePreferredLanguage } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { SessionRowLayoutPreview } from './SessionRowLayoutPreview';
import { resolveSessionRowPreviewSamples, type SessionRowPreviewSample } from './sessionRowPreviewSamples';

/** The phone viewport the design labs and every phone capture use; a phone's list is no wider than its screen. */
const PHONE_VIEWPORT_WIDTH_PX = 390;

/**
 * The layout applies to every device, and the two places a row is read are not the same width: the Sessions column
 * (as wide as the shell's column) and a phone's list (the room the sheet gives it). Each is the real row, drawn
 * from the draft at that width, drawing Sessions in the states a row has to hold rather than placeholder words.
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
    const language = usePreferredLanguage();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the samples' words follow the language
    const samples = React.useMemo(() => resolveSessionRowPreviewSamples(), [language]);
    // On a phone the sheet has no Sessions column to picture beside the list, so the draft is drawn once, as the
    // phone's list.
    const compact = useViewportClass() === 'compact';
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
        {compact ? null : (
          <PreviewFrame
            surface="sidebar"
            caption={t('sessionRowLayout.previewSidebar')}
            style={{ width: HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX }}
            samples={samples}
            {...props}
          />
        )}
        <PreviewFrame
          surface="phone"
          caption={t('sessionRowLayout.previewPhone')}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX,
            maxWidth: PHONE_VIEWPORT_WIDTH_PX,
          }}
          samples={samples}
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
    samples: readonly SessionRowPreviewSample[];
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
          // The ground and hairline the visual picker's previews below it stand on (`SelectionTiles`), so a frame
          // keeps its edge and true width on a tinted sheet.
          backgroundColor: theme.colors.background.canvas,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border.default,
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
      {props.samples.map((sample, index) => (
        <SessionRowLayoutPreview
          key={index}
          layout={props.layout}
          mark={props.mark}
          words={props.words}
          sample={sample}
          phone={props.surface === 'phone'}
        />
      ))}
    </View>
  );
}
