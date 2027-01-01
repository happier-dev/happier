import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { STORE_KIND_GLYPHS } from '../catalog/StoreItemMark';
import {
  kindCopy,
  STORE_LISTING_CATEGORY_KINDS,
  storeListingCategoryKind,
  storeListingCategoryLabel,
  storeListingCategoryValue,
} from '../catalog/storeKindCopy';

const NO_CATEGORY_ID = 'none';
const LISTED_CATEGORY_ID = 'listed';

/**
 * A listing's Category, for Publish to Store and My listings: one of the Store's own categories, or none. A listing
 * filed under other words keeps them as a choice of their own until the person picks another.
 */
export function StoreListingCategoryField(props: Readonly<{
  testID: string;
  value: string;
  /** What the published listing says today. */
  listed?: string | null;
  unlabelled?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}>) {
  const { theme } = useUnistyles();
  const glyph = (kind: (typeof STORE_LISTING_CATEGORY_KINDS)[number]) => (
    <Icon name={STORE_KIND_GLYPHS[kind]} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
  );
  const chosen = storeListingCategoryKind(props.value);
  const ownWords = props.listed && !storeListingCategoryKind(props.listed) ? props.listed : null;
  return (
    <FlowSelectField
      testID={props.testID}
      label={t('capabilities.store.community.publish.categoryLabel')}
      unlabelled={props.unlabelled}
      disabled={props.disabled}
      items={[
        ...(ownWords ? [{ id: LISTED_CATEGORY_ID, testID: `${props.testID}:${LISTED_CATEGORY_ID}`, title: ownWords }] : []),
        ...STORE_LISTING_CATEGORY_KINDS.map(kind => ({
          id: kind, testID: `${props.testID}:${kind}`, title: kindCopy(kind).title, icon: glyph(kind),
        })),
        { id: NO_CATEGORY_ID, testID: `${props.testID}:${NO_CATEGORY_ID}`, title: t('capabilities.store.community.publish.categoryNone') },
      ]}
      selectedId={chosen ?? (props.value ? LISTED_CATEGORY_ID : NO_CATEGORY_ID)}
      value={props.value ? storeListingCategoryLabel(props.value) : t('capabilities.store.community.publish.categoryNone')}
      leading={chosen ? glyph(chosen) : undefined}
      onSelect={id => {
        const kind = STORE_LISTING_CATEGORY_KINDS.find(candidate => candidate === id);
        props.onChange(kind ? storeListingCategoryValue(kind) : id === LISTED_CATEGORY_ID ? ownWords ?? '' : '');
      }}
    />
  );
}
