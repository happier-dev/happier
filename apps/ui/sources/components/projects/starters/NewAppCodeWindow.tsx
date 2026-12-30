import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_CHOICE_ROW_METRICS,
  HappierChoiceRowBody,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SelectionList, type SelectionListOption, type SelectionListPagination, type SelectionListStep } from '@/components/ui/selectionList';

/** The window's height on wide and on a phone (lab f-b2 `win5`); fewer rows take only their own height. */
const WINDOW_HEIGHT_PX = { wide: 316, phone: 300 } as const;

export type NewAppCodeWindowSection = Readonly<{
  id: string;
  title?: string;
  count?: number;
  options: readonly HappierRadioChoiceOption<string>[];
}>;

/**
 * Your code once it no longer fits on the step (lab f-b2, f-b3): one bounded window over every Project and repository.
 * The shared SelectionList owns scrolling, drawing only what is in view, and the keyboard; the rows keep the face of
 * the step's other choices.
 */
export function NewAppCodeWindow(props: Readonly<{
  sections: readonly NewAppCodeWindowSection[];
  value: string | null;
  onChange: (id: string) => void;
  phone: boolean;
  accessibilityLabel: string;
  /** Repositories GitHub still holds; the end of the list asks for them. */
  pagination?: SelectionListPagination;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const { sections, value } = props;
  const rootStep = React.useMemo((): SelectionListStep => ({
    id: 'code',
    // Sections come and go with the filter; one renderer keeps the rows and their place.
    virtualization: 'force',
    sections: sections.map((section) => ({
      kind: 'static',
      id: section.id,
      ...(section.title === undefined ? {} : { title: section.title }),
      ...(section.count === undefined ? {} : { count: section.count }),
      options: section.options.map((option, index): SelectionListOption => ({
        id: option.id,
        testID: option.testID ?? `newApp.code:${option.id}`,
        label: option.title,
        ...(option.description ? { subtitle: option.description } : {}),
        content: (
          <HappierChoiceRowBody
            option={option}
            selected={option.id === value}
            ruled={index > 0 && option.id !== value && section.options[index - 1]!.id !== value}
            theme={pluginTheme}
          />
        ),
      })),
    })),
  }), [pluginTheme, sections, value]);
  return (
    <View style={styles.window}>
      <SelectionList
        testID="newApp.code"
        rootStep={rootStep}
        surface="none"
        optionPresentation="row"
        selectionMark="none"
        listAccessibilityLabel={props.accessibilityLabel}
        selectedOptionId={value}
        onSelect={(id) => props.onChange(id)}
        pagination={props.pagination}
        keyboardHintsEnabled={false}
        showsVerticalScrollIndicator
        maxHeight={props.phone ? WINDOW_HEIGHT_PX.phone : WINDOW_HEIGHT_PX.wide}
        heightBehavior="heldContentHeight"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  window: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.divider,
    borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
    overflow: 'hidden',
  },
}));
