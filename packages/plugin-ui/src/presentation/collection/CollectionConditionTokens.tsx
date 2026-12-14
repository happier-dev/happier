import { memo, type ComponentType } from 'react';
import { View } from 'react-native';

import type { CollectionConditionToken } from './CollectionConditionEditor.js';

export type { CollectionConditionToken } from './CollectionConditionEditor.js';

export type HappierCollectionConditionTokensHost = Readonly<{
  /** One condition, `[Property][operator][Value][×]`: each segment is the host's trigger, opening its choices in place. */
  Token: ComponentType<Readonly<{ token: CollectionConditionToken; testID: string }>>;
  /** The + after the last token: the filter menu, opened from the line. */
  Add: ComponentType<Readonly<{ testID: string }>>;
  /** "Save as view" at the line's end, while the filters differ from the applied view. */
  Save: ComponentType<Readonly<{ testID: string; label: string; onPress: () => void }>>;
  useAppearance: () => Readonly<{ gap: number; paddingTop: number; paddingBottom: number }>;
}>;

export type HappierCollectionConditionTokensProps = Readonly<{
  host: HappierCollectionConditionTokensHost;
  testIDPrefix: string;
  tokens: readonly CollectionConditionToken[];
  /** Use inside a bounded horizontal scroll viewport. */
  singleLine?: boolean;
  /** Absent while the filters equal the applied view (or the list has no views). */
  onSave?: () => void;
  labels: Readonly<{ saveAsView: string }>;
}>;

/**
 * What is on, said once (DESIGN.md "One filter pattern"): one quiet line under the toolbar, drawn only while
 * something is on. Tokens wrap by default so every condition stays visible and reachable on a phone.
 */
export const HappierCollectionConditionTokens = memo(function HappierCollectionConditionTokens(props: HappierCollectionConditionTokensProps) {
  const { host, testIDPrefix, tokens } = props;
  const appearance = host.useAppearance();
  if (tokens.length === 0) return null;
  // One wrapping line: a token keeps its words and takes a line of its own before it shortens them; the + follows the
  // last token, and "Save as view" ends whichever line the + ends on.
  return <View testID={`${testIDPrefix}-chips`} style={{
    flexDirection: 'row', flexWrap: props.singleLine ? 'nowrap' : 'wrap', alignItems: 'center', gap: appearance.gap,
    paddingTop: appearance.paddingTop, paddingBottom: appearance.paddingBottom,
  }}>
    {tokens.map((token) => <host.Token key={token.rowId} token={token} testID={`${testIDPrefix}-token:${token.fieldId}`} />)}
    <host.Add testID={`${testIDPrefix}-tokens-add`} />
    {props.onSave ? <View style={{ flexShrink: 0, marginLeft: 'auto' }}>
      <host.Save testID={`${testIDPrefix}-tokens-save`} label={props.labels.saveAsView} onPress={props.onSave} />
    </View> : null}
  </View>;
});
