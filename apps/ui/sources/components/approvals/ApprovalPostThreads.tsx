import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierSocialThreadPreview,
  type HappierSocialPostPart,
} from '@happier-dev/plugin-ui/presentation';
import { measureApprovalPostLength, type ApprovalPostThreadPreview } from '@happier-dev/protocol/actions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { useApprovalReferenceReading } from './approvalReferenceReading';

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

type SocialThreadPreviewProps = React.ComponentProps<typeof HappierSocialThreadPreview>;

/** The account a post goes out from, by the same name every other approval row gives it. */
function AccountPostThread({ account, serverId, ...preview }: SocialThreadPreviewProps & Readonly<{
  account: NonNullable<ApprovalPostThreadPreview['account']>;
  serverId: string | null;
}>) {
  const reference = React.useMemo(() => ({ kind: 'connectedAccount' as const, id: account.accountId,
    service: buildQualifiedPluginContributionKey(account.service) }), [account]);
  const { text } = useApprovalReferenceReading(reference, '', serverId);
  const author = React.useMemo(() => ({ name: text }), [text]);
  return <HappierSocialThreadPreview {...preview} author={author} />;
}

/**
 * The exact post or thread an Action would publish, read as it goes out: each part, its counter in the network's
 * unit, its attachments and their alt text. Its exact operand still lives under Technical details.
 */
export const ApprovalPostThreads = React.memo(function ApprovalPostThreads(
  props: Readonly<{
    threads: readonly ApprovalPostThreadPreview[];
    serverId: string | null;
  }>,
) {
  const { theme } = useUnistyles();
  const presentationTheme = usePluginUiTheme(theme);
  const narrow = useViewportClass() === 'compact';
  const threads = React.useMemo(
    () =>
      props.threads.map((thread) => ({
        path: thread.path,
        account: thread.account,
        // The publisher's own count in the network's unit (the one that refuses `too_long`).
        length: thread.length ? { max: thread.length.max,
          measure: (text: string) => measureApprovalPostLength(text, thread.length!.unit) } : undefined,
        parts: thread.parts.map(toPreviewPart),
      })),
    [props.threads],
  );
  return (
    <View style={styles.threads}>
      {threads.map((thread) => {
        const preview = {
          theme: presentationTheme, parts: thread.parts, narrow, testID: `approvals.post-thread:${thread.path}`,
          ...(thread.length ? { length: thread.length } : {}),
        };
        return thread.account
          ? <AccountPostThread key={thread.path} {...preview} account={thread.account} serverId={props.serverId} />
          : <HappierSocialThreadPreview key={thread.path} {...preview} />;
      })}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  threads: { gap: theme.space.s16 },
}));
