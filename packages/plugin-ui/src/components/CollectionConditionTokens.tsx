import { useMemo, type ReactElement } from 'react';

import {
  HappierCollectionConditionTokens,
  type HappierCollectionConditionTokensHost,
} from '../presentation/collection/CollectionConditionTokens.js';
import { buildCollectionConditionTokens, type CollectionConditionToken } from '../presentation/collection/CollectionConditionEditor.js';
import { Button } from './Button.js';
import {
  CollectionConditionTokenAdd,
  CollectionConditionTokenFilterProvider,
  CollectionConditionTokenRemoveProvider,
  CollectionConditionTokenView,
  type CollectionFilter,
} from './CollectionConditionEditor.js';
import { usePluginTheme } from './PluginUiProvider.js';

function TokenSave(props: Readonly<{ testID: string; label: string; onPress: () => void }>): ReactElement {
  return <Button title={props.label} variant="plain" size="small" onPress={props.onPress} testID={props.testID} />;
}
function useAppearance() {
  const theme = usePluginTheme();
  return { gap: theme.spacing.xsmall, paddingTop: theme.spacing.xsmall / 2, paddingBottom: theme.spacing.xsmall };
}
const HOST: HappierCollectionConditionTokensHost = Object.freeze({
  Token: CollectionConditionTokenView, Add: CollectionConditionTokenAdd, Save: TokenSave, useAppearance,
});

export type CollectionConditionTokensProps = Readonly<{ testIDPrefix: string; singleLine?: boolean } & (
  | { filter: CollectionFilter; tokens?: never; onRemove?: never; removeLabel?: never }
  /**
   * Conditions the shared model cannot hold yet (a database's typed comparisons): the same tokens, said in place and
   * removable, with no menus on their segments; the list adds them with its own control.
   */
  | { filter?: never; tokens: readonly CollectionConditionToken[]; onRemove: (rowId: string) => void; removeLabel: (field: string) => string }
)>;

/**
 * The one token line (DESIGN.md "One filter pattern"): what is on, under the toolbar, only while something is on.
 * Each token edits its own condition in place; the + opens the filter menu; "Save as view" ends the line while the
 * filters differ from the applied view.
 */
export function CollectionConditionTokens(props: CollectionConditionTokensProps): ReactElement | null {
  const { filter } = props;
  const built = useMemo(() => filter === undefined ? null : buildCollectionConditionTokens(filter), [filter]);
  if (filter === undefined) {
    return (
      <CollectionConditionTokenRemoveProvider onRemove={props.onRemove} removeLabel={props.removeLabel}>
        <HappierCollectionConditionTokens host={STATIC_HOST} testIDPrefix={props.testIDPrefix} tokens={props.tokens}
          labels={NO_SAVE_LABELS} singleLine={props.singleLine} />
      </CollectionConditionTokenRemoveProvider>
    );
  }
  const save = filter.views?.modified === true ? filter.views.onSave : undefined;
  return (
    <CollectionConditionTokenFilterProvider filter={filter}>
      <HappierCollectionConditionTokens host={HOST} testIDPrefix={props.testIDPrefix} tokens={built ?? []}
        labels={filter.labels} singleLine={props.singleLine} {...(save === undefined ? {} : { onSave: save })} />
    </CollectionConditionTokenFilterProvider>
  );
}

const NO_SAVE_LABELS = Object.freeze({ saveAsView: '' });
const STATIC_HOST: HappierCollectionConditionTokensHost = Object.freeze({
  Token: CollectionConditionTokenView, Add: () => null, Save: TokenSave, useAppearance,
});
