import * as React from 'react';
import { Button, Text, type CollectionToolbarProps, type usePluginTranslation } from '@happier-dev/plugin-ui';
import { formatTriageNumber } from '../triageIntlCache.js';

/** The press beside a failure line: it never outweighs the sentence it serves. */
export function TriageFailureLineAction(props: Readonly<{
  label: string;
  /** Names what it acts on where several sit together ("Retry acme/widgets"); defaults to the label. */
  accessibilityLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => unknown;
}>): React.ReactElement {
  return <Button accessibilityLabel={props.accessibilityLabel ?? props.label} variant="plain" size="small" onPress={props.onPress}
    // A busy Button swaps its words for a spinner, stranded under the line at phone width: it holds its word instead.
    {...(props.busy === true || props.disabled === true ? { disabled: true } : {})}>
    <Text variant="meta" tone="secondary" value={props.label} />
  </Button>;
}

export function readTriageSourceAttentionCopy(props: Readonly<{
  count: number;
  text: ReturnType<typeof usePluginTranslation>;
  locale: string;
}>): Readonly<{ label: string; count: string }> {
  const { text } = props;
  const count = formatTriageNumber(props.locale, false, props.count);
  const label = (props.count === 1
    ? text('plugins.triage.surface.sources.attention.one', '1 source needs attention')
    : text('plugins.triage.surface.sources.attention.other', '{count} sources need attention', { count }))
    .replace(/[.。]$/u, '');
  return { label, count };
}

/** The list's aggregate attention and one way to recover. Per-source reasons live in Review. */
export function readTriageSourceAttention(props: Parameters<typeof readTriageSourceAttentionCopy>[0] & Readonly<{
  onReview: () => unknown;
}>): NonNullable<CollectionToolbarProps['sectionAttention']> {
  const { text } = props;
  const { label, count } = readTriageSourceAttentionCopy(props);
  const shortLabel = props.count === 1
    ? text('plugins.triage.surface.sources.count.one', '1 source')
    : text('plugins.triage.surface.sources.count.other', '{count} sources', { count });
  const review = text('plugins.triage.surface.sources.outsideAttention.review', 'Review');
  return { label, count, wideLabel: `${shortLabel} · ${review}`, onPress: props.onReview };
}
