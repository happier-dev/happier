import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

/** An agent's reply with a table, as the transcript renders it: its footer carries Open and the copy control. */
const REPLY = `The webhook retries settle like this across the three providers:

| Provider | Retries | Window | Ordering |
| --- | --- | --- | --- |
| Stripe | 16 | 3 days | Not guaranteed |
| GitHub | 0 | None | In order |
| Linear | 5 | 1 hour | Not guaranteed |
| Shopify | 19 | 48 hours | Not guaranteed |

Stripe needs the idempotency key; the others can upsert on the delivery id.`;

/** Dev-only: a Markdown table through the real renderer, in the transcript's reading column. */
export function MarkdownTableSpecimen() {
  return (
    <View style={styles.page} testID="dev-markdown-table">
      <View style={styles.column}>
        <MarkdownView markdown={REPLY} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    alignItems: 'center',
    padding: theme.space.s16,
    backgroundColor: theme.colors.background.canvas,
  },
  column: {
    width: '100%',
    maxWidth: PAGE_LIST_METRICS.columnMaxWidthPx.reading,
  },
}));
