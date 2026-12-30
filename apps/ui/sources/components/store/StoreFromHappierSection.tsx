import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { Directory, type DirectoryRow } from './StoreKindPage';
import { STORE_TEMPLATE_CARD_MIN_WIDTH, useStoreTemplateCardAnatomy } from './storeBotCardAnatomy';

const SETTLED = { loading: false, hasNextPage: false } as const;
/** The shelf's own header titles its rows. */
const NO_GROUPS: readonly [] = [];

type ShelfProps = Readonly<{ description: string; rows: readonly DirectoryRow[]; query: string }>;

/**
 * From Happier: what ships with the App for this kind, first on its page and on hand without a network, a computer or
 * anything published. Happier's own seal in the accent (lab session-orchestration G1), the count beside the title,
 * then what these promise.
 */
export function StoreFromHappierSection(props: ShelfProps & Readonly<{ kind: 'bot' | 'workflow' | 'crew' }>): React.ReactNode {
  const anatomy = useStoreTemplateCardAnatomy(props.kind);
  if (props.rows.length === 0) return null;
  return <>
    <ShelfHeader {...props} />
    <Directory kind={props.kind} label={t('botTemplates.fromHappier')} rows={props.rows} groups={NO_GROUPS} presentation="grid"
      minCardWidth={STORE_TEMPLATE_CARD_MIN_WIDTH} anatomy={anatomy} list={SETTLED} query={props.query} sourceTitle={null} />
  </>;
}

/** The plugins that are already part of the App: each opens its own page, and there is nothing to install. */
export function StoreIncludedPluginsSection(props: ShelfProps): React.ReactNode {
  if (props.rows.length === 0) return null;
  return <>
    <ShelfHeader {...props} kind="plugin" />
    <Directory kind="plugin" label={t('botTemplates.fromHappier')} rows={props.rows} groups={NO_GROUPS} list={SETTLED}
      query={props.query} sourceTitle={null} />
  </>;
}

function ShelfHeader(props: ShelfProps & Readonly<{ kind: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  return <ItemGroup surface="none" testID={`store.kind.${props.kind}.bundled`} title={t('botTemplates.fromHappier')}
    titleLeading={<Icon name="seal-check" color={theme.colors.accent.blue} />}
    titleAccessory={<Text variant="meta" emphasis="medium" style={styles.count}>{props.rows.length}</Text>}
    description={props.description}>{null}</ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
  count: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
}));
