import * as React from 'react';
import { Button, Status, Text, usePluginTranslation } from '@happier-dev/plugin-ui';

import type { TriageListFailureLineV1 } from './windowState.js';
import type { TriageOutsideSourcesAttentionV1 } from '../../projection/sourceHealth.js';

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

function TriageSourceAttentionLine(props: Readonly<{
  count: number;
  action: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const label = (props.count === 1
    ? text('plugins.triage.surface.sources.attention.one', '1 source needs attention')
    : text('plugins.triage.surface.sources.attention.other', '{count} sources need attention', { count: props.count }))
    .replace(/[.。]$/u, '');
  return <Status tone="warning" label={label} presentation="singleLineNotice" action={props.action} />;
}

/** The failure beside retained rows: one line, with the one press that can help. */
export function TriageListFailureStatus(props: Readonly<{
  line: TriageListFailureLineV1;
  count: number;
  retry: React.ReactNode;
  review?: React.ReactNode;
}>): React.ReactElement {
  return <TriageSourceAttentionLine count={props.count}
    action={props.line.recovery === 'retry' ? props.retry ?? props.review : props.review ?? props.retry} />;
}

/** Review opens the existing source-health surface, where each source has its own recovery. */
export function TriageOutsideSourcesNotice(props: Readonly<{
  attention: TriageOutsideSourcesAttentionV1;
  managing?: boolean;
  onReview: (target: TriageOutsideSourcesAttentionV1['target']) => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  if (props.managing === true) return null;
  const { count, target } = props.attention;
  return <TriageSourceAttentionLine count={count}
    action={<TriageFailureLineAction label={text('plugins.triage.surface.sources.outsideAttention.review', 'Review')}
      onPress={() => { props.onReview(target); }} />} />;
}
