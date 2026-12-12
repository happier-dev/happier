import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierSocialThreadPreview,
  type HappierSocialPostPart,
} from '@happier-dev/plugin-ui/presentation';
import { measureApprovalPostLength, type ApprovalPostThreadPreview } from '@happier-dev/protocol/actions';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { useViewportClass } from '@/utils/platform/useViewportClass';

const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm']);

/** The admitted attachment path read as the file the person picked; its bytes stay on the Machine that posts. */
function toPreviewPart(
  part: ApprovalPostThreadPreview['parts'][number],
): HappierSocialPostPart {
  const { article } = part;
  return {
    text: part.text,
    ...(article ? { card: (
      <View>
        <Text accessibilityRole="header">{article.title}</Text>
        {article.canonicalUrl ? <Text>{article.canonicalUrl}</Text> : null}
        {article.tags?.length ? <Text>{article.tags.join(', ')}</Text> : null}
      </View>
    ) } : {}),
    ...(part.media?.length
      ? {
          media: part.media.map((media) => {
            const name =
              media.path.split(/[\\/]/u).filter(Boolean).pop() ?? media.path;
            const extension = name.includes('.')
              ? name.split('.').pop()!.toLowerCase()
              : '';
            return {
              name,
              kind: VIDEO_EXTENSIONS.has(extension)
                ? ('video' as const)
                : ('image' as const),
              ...(media.altText === undefined
                ? {}
                : { altText: media.altText }),
            };
          }),
        }
      : {}),
  };
}

/**
 * The exact post or thread an Action would publish, read as it goes out: each part, its counter in the network's
 * unit, its attachments and their alt text. Its exact operand still lives under Technical details.
 */
export const ApprovalPostThreads = React.memo(function ApprovalPostThreads(
  props: Readonly<{
    threads: readonly ApprovalPostThreadPreview[];
  }>,
) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  const narrow = useViewportClass() === 'compact';
  const threads = React.useMemo(
    () =>
      props.threads.map((thread) => ({
        path: thread.path,
        author: thread.account ? {
          name: thread.account.accountId,
          handle: `${thread.account.service.pluginId}/${thread.account.service.localId}`,
        } : undefined,
        // The publisher's own count in the network's unit (the one that refuses `too_long`).
        length: thread.length ? { max: thread.length.max,
          measure: (text: string) => measureApprovalPostLength(text, thread.length!.unit) } : undefined,
        parts: thread.parts.map(toPreviewPart),
      })),
    [props.threads],
  );
  return (
    <View style={styles.threads}>
      {threads.map((thread) => (
        <HappierSocialThreadPreview
          key={thread.path}
          theme={presentationTheme}
          parts={thread.parts}
          {...(thread.author ? { author: thread.author } : {})}
          {...(thread.length ? { length: thread.length } : {})}
          narrow={narrow}
          testID={`approvals.post-thread:${thread.path}`}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  threads: { gap: theme.space.s16 },
}));
