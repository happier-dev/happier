import * as React from 'react';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

type FieldRowProps = Readonly<{
  value: string;
  onChange: (value: string) => void;
  testID: string;
  editable: boolean;
  /** Injected by `ItemGroup`. */
  showDivider?: boolean;
}>;

/** The tags row of a prompt or skill editor, comma-separated. */
export function PromptTagsFieldRow(props: FieldRowProps) {
  return (
    <Item
      title={t('promptLibrary.tagsLabel')}
      subtitle={t('promptLibrary.surface.tagsDescription')}
      accessoryLayout="adaptive"
      showChevron={false}
      showDivider={props.showDivider}
      rightElement={(
        <FieldTextInput
          testID={props.testID}
          value={props.value}
          onChangeText={props.onChange}
          accessibilityLabel={t('promptLibrary.tagsLabel')}
          placeholder={t('promptLibrary.tagsPlaceholder')}
          editable={props.editable}
          autoCapitalize="none"
        />
      )}
    />
  );
}
