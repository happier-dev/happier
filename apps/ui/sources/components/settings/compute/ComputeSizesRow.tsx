import * as React from 'react';
import { HomeComputeSizeV1Schema, type HomeComputeProviderV1, type HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { useUnistyles } from 'react-native-unistyles';

import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { SchemaFieldRow } from '@/components/settings/schemaFields/SchemaFieldRow';
import { MultiSelectField, type MultiSelectCandidate } from '@/components/ui/forms/dropdown/MultiSelectField';
import { renderValueFieldTrigger } from '@/components/ui/forms/ValueFieldSelect';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

const ALL_SIZES = 'all';
type Sizes = NonNullable<HomeComputeProviderV1['allowedSizes']>;

/** Which of the provider's sizes new computers may have; none named is every size, which is a choice of its own here. */
export const ComputeSizesRow = React.memo(function ComputeSizesRow(props: Readonly<{
  testID: string;
  /** What the provider offers now. */
  offered: readonly HomeComputeSizeV1[];
  allowed: Sizes | undefined;
  disabled: boolean;
  /** Somebody else's to change: which they are, never a choice that refuses. */
  readOnly?: boolean;
  /** Saves the sizes; an empty list is every size. */
  onCommit: (sizes: Sizes) => Promise<void>;
}>) {
  const { theme } = useUnistyles();
  const { testID, offered, allowed, onCommit } = props;
  const title = t('homeGovernance.compute.sizes');
  const names = allowed?.length ? allowed.map(cloudComputerSizeText) : null;
  const label = names === null ? t('homeGovernance.compute.allSizes') : names.length === 1 ? names[0]! : t('homeGovernance.compute.sizesAllowed', { count: names.length });
  const candidates = React.useMemo<readonly MultiSelectCandidate[]>(() => [
    { id: ALL_SIZES, title: t('homeGovernance.compute.allSizes'), subtitle: t('homeGovernance.compute.allSizesBody') },
    ...HomeComputeSizeV1Schema.options.filter((id) => offered.includes(id) || allowed?.includes(id)).map((id) => ({
      id, title: cloudComputerSizeText(id), ...(offered.includes(id) ? {} : { subtitle: t('homeGovernance.compute.sizeGone') }),
    })),
  ], [allowed, offered]);
  const commit = (ids: readonly string[]) => {
    if (ids.includes(ALL_SIZES)) return onCommit([]);
    return onCommit(HomeComputeSizeV1Schema.options.filter((id) => ids.includes(id)));
  };
  if (props.readOnly) return <Item testID={testID} mode="info" title={title} detail={names ? joinList(names) : label} showChevron={false} />;
  return (
    <SchemaFieldRow
      testID={testID}
      title={title}
      hint={[...(names && names.length > 1 ? [joinList(names)] : []), t('homeGovernance.compute.sizesBody')].join('\n')}
      layout="adaptive"
      control={
        <MultiSelectField
          testID={testID}
          optionTestIDPrefix={testID}
          title={title}
          candidates={candidates}
          selectedIds={allowed?.length ? allowed : [ALL_SIZES]}
          exclusiveId={ALL_SIZES}
          minimumSelected={1}
          menuChrome
          subtitle={() => t('homeGovernance.compute.sizesKeepOne')}
          emptySubtitle={title}
          searchPlaceholder={title}
          disabled={props.disabled}
          onCommit={commit}
          renderTrigger={({ toggle, open, disabled }) => renderValueFieldTrigger(theme, {
            testID, label: title, title: label, open, onPress: toggle, disabled, fieldSpan: 'column',
          })}
        />
      }
    />
  );
});
