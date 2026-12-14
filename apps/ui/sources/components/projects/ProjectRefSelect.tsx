import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierFieldBoxChevron,
  HappierFieldBoxTrigger,
  HappierPressable,
  resolveHappierFieldBoxLabel,
} from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import {
  DropdownMenu,
  type DropdownMenuItem,
} from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';

const DEFAULT_ID = 'ref:@default';
const OTHER_ID = 'ref:@other';

/**
 * A branch or revision as a field select (plan 11 `OPEN_N` "`DropdownMenu` branch", plan 10 Sources
 * "Default branch or revision"): the default first, the chosen ref when it differs, and "Other
 * branch or revision…" which asks for any ref. Nothing here lists remote refs; the default plus
 * Other is the truthful set while no checkout-free ref listing exists.
 *
 * On a phone (`compact`) it is a value row — the label, the chosen ref and a chevron (lab
 * p-open OPENp, p-sources LISTp) — whose press opens the same menu; a short ref is the phone rule's
 * "short value", so it stays on the label's line instead of a field stacked beneath it.
 */
export const ProjectRefSelect = React.memo(function ProjectRefSelect(
  props: Readonly<{
    testID: string;
    title: string;
    /** The chosen ref; null follows the default. */
    value: string | null;
    /** What "the default" reads as ("v0.3 (default)", "Repository default"). */
    defaultLabel: string;
    /** The default row only asks for a branch ("Choose a branch"): a prompt, never a checked current value. */
    defaultIsPrompt?: boolean;
    /** A ref suggestion for the Other prompt (the default ref). */
    placeholder?: string;
    /** Raw default branch name (e.g. "main") for flow presentation ("main" + quiet trailing "default"). */
    defaultBranchName?: string | null;
    presentation?: 'item' | 'flow';
    disabled?: boolean;
    compact?: boolean;
    onChange: (value: string | null) => void;
  }>,
) {
  const { onChange, placeholder, title, value } = props;
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const [open, setOpen] = React.useState(false);
  // Every ref is a branch or revision: the value and each ref choice carry the branch mark (lab deploy-target dt9 #6).
  // One glyph size with every field mark (lab dt12: 16), so the value starts where the other fields' values do.
  const branchMark = React.useMemo(() => <Icon name="git-branch" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, [theme.colors.text.secondary]);
  const items = React.useMemo(
    (): DropdownMenuItem[] => [
      { id: DEFAULT_ID, title: props.defaultLabel, checked: value === null,
        ...(props.defaultIsPrompt ? { prompt: true } : { icon: branchMark }) },
      ...(value !== null
        ? [{ id: `ref:${value}`, title: value, checked: true, icon: branchMark }]
        : []),
      { id: OTHER_ID, title: t('projects.open.otherRef') },
    ],
    [branchMark, props.defaultIsPrompt, props.defaultLabel, value],
  );
  const select = React.useCallback(
    (id: string) => {
      setOpen(false);
      if (id === DEFAULT_ID) {
        onChange(null);
        return;
      }
      if (id !== OTHER_ID) return;
      void (async () => {
        const typed = await Modal.prompt(title, undefined, {
          defaultValue: value ?? '',
          ...(placeholder ? { placeholder } : {}),
          confirmText: t('common.done'),
        });
        if (typed === null) return;
        onChange(typed.trim() || null);
      })();
    },
    [onChange, placeholder, title, value],
  );
  if (props.presentation === 'flow') {
    const fieldColors = resolveFieldBoxColors(theme, open ? 'focused' : 'idle');
    const showSplitDefault = value === null && !props.defaultIsPrompt && Boolean(props.defaultBranchName);
    const displayValue = showSplitDefault ? props.defaultBranchName! : (value ?? props.defaultLabel);
    return (
      <HappierField
        testID={`${props.testID}.field`}
        label={title}
        disabled={props.disabled}
        theme={pluginTheme}
      >
        <DropdownMenu
          testID={props.testID}
          open={open && props.disabled !== true}
          onOpenChange={(next) => setOpen(props.disabled === true ? false : next)}
          items={items}
          selectedId={value === null ? DEFAULT_ID : `ref:${value}`}
          onSelect={select}
          matchTriggerWidth
          trigger={({ toggle }) => (
            <HappierPressable
              testID={`${props.testID}.trigger`}
              accessibilityRole="button"
              accessibilityLabel={title}
              expanded={open}
              disabled={props.disabled}
              onPress={toggle}
            >
              <HappierFieldBoxTrigger
                colors={fieldColors}
                leading={value === null && props.defaultIsPrompt ? undefined : branchMark}
                trailing={
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 }}>
                    {showSplitDefault ? (
                      <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.tertiary }}>
                        {t('common.default').toLocaleLowerCase()}
                      </Text>
                    ) : null}
                    <HappierFieldBoxChevron open={open} color={theme.colors.text.secondary} />
                  </View>
                }
                span="row"
              >
                <Text numberOfLines={1} style={[resolveHappierFieldBoxLabel({
                  value: value === null && props.defaultIsPrompt ? null : displayValue, placeholder: displayValue, colors: fieldColors,
                }).style, { minWidth: 0 }]}>
                  {displayValue}
                </Text>
              </HappierFieldBoxTrigger>
            </HappierPressable>
          )}
        />
      </HappierField>
    );
  }
  return (
    <DropdownMenu
      testID={props.testID}
      open={open && props.disabled !== true}
      onOpenChange={(next) => setOpen(props.disabled === true ? false : next)}
      items={items}
      selectedId={value === null ? DEFAULT_ID : `ref:${value}`}
      onSelect={select}
      {...(props.compact
        ? {
            trigger: ({ toggle }: { toggle: () => void }) => (
              <Item
                testID={`${props.testID}.row`}
                title={title}
                detail={value ?? props.defaultLabel}
                disabled={props.disabled}
                onPress={toggle}
                showChevron
              />
            ),
          }
        : {
            itemTrigger: {
              title,
              showSelectedSubtitle: false,
              ...(value === null && props.defaultIsPrompt ? {} : { field: { leading: branchMark } }),
              itemProps: { disabled: props.disabled },
            },
          })}
    />
  );
});
