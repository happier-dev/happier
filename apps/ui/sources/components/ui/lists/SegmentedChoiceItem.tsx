import * as React from 'react';
import { HappierField, HappierPageRowFieldLayoutContext, resolveHappierSegmentedChoiceRow } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { Platform, View } from 'react-native';
import { isHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SegmentedTabBar, type SegmentedTabBarProps } from '@/components/ui/navigation/SegmentedTabBar';

import { t, usePreferredLanguage } from '@/text';

import { Item, type ItemProps } from './Item';
import { MenuSectionRowsContext } from './listPresentation';

export type SegmentedChoiceOption<T extends string> = Readonly<{
    id: T;
    label: string;
    /** What choosing this option means. The row shows the chosen option's description under its label. */
    description?: string;
    /**
     * A glyph for the option. When every option has one, the segments show glyphs alone and each
     * label becomes its segment's accessible name (theme mode: system, light, dark).
     */
    icon?: React.ReactNode;
    /** This option cannot be chosen right now, and the row's own description already says why. */
    disabled?: boolean;
    /**
     * This option cannot be chosen right now, and why ("tmux is not detected on this machine."). The
     * segment announces it with the option's name and the row shows it under its label.
     */
    unavailableReason?: string;
}>;

export type SegmentedChoiceItemProps<T extends string> = Omit<ItemProps, 'rightElement' | 'onPress' | 'accessoryLayout'> & Readonly<{
    options: ReadonlyArray<SegmentedChoiceOption<T>>;
    /**
     * `null`: nothing chosen yet, for a choice the person must make explicitly (no option is preselected).
     * No segment is selected and the row keeps its own description until they pick one.
     */
    value: T | null;
    onChange: (next: T) => void;
    /** Prefix for per-option test ids (`${testIDPrefix}:${id}`). */
    testIDPrefix?: string;
    accessoryLayout?: ItemProps['accessoryLayout'];
    labelSize?: 'default' | 'field';
    /**
     * Beside its label, which keeps its own line, up to this width, for more than four short options that must all be seen. Each takes its own
     * label's width; where they don't fit, the row becomes one select instead of moving beneath.
     */
    besideWidth?: number;
    /** The shared compact segmented size, for a dense list whose control stays on its label's line. */
    compact?: boolean;
    /** `inherited`: the value follows a default and draws as an outlined thumb (R8). Default `set`. */
    valueSource?: 'set' | 'inherited';
    /** `item` (default): configuration page row. `flow`: HappierField with 14/20 medium label for flow sheets. */
    presentation?: 'item' | 'flow';
    /** Flow field only: the choice is shown at full ink and cannot be changed right now (`HappierField readOnly`, R4-2). */
    readOnly?: boolean;
}>;

/**
 * Whether a choice is a segmented row (DESIGN: two to four short options, all visible) rather than a
 * field select. Labels too long for the row fold into "More" by the row's own rule, so count decides.
 */
export function isSegmentedChoiceOptionCount(optionCount: number): boolean {
    return optionCount >= 2 && optionCount <= 4;
}

/**
 * A row choosing between two to four short, always-visible options. On a configuration page the
 * control sits beside the label and moves beneath it when the row is too narrow for both; beneath,
 * options that still do not fit the row become one field select (a phone's "In / order" wrap).
 *
 * A value choice, so it announces a radio group whose chosen option is checked; the bar it draws is
 * the one segmented control, whose default tab semantics belong to view switches.
 */
export function SegmentedChoiceItem<T extends string>(props: SegmentedChoiceItemProps<T>) {
    const { options, value, onChange, testIDPrefix, disabled, accessoryLayout = 'adaptive', labelSize, besideWidth, compact, valueSource, presentation = 'item', readOnly, ...itemProps } = props;
    const { theme } = useUnistyles();
    const menuRow = React.useContext(MenuSectionRowsContext);
    const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
    // The shared row rule (plugin-ui): which segments are unavailable and what the row says about them.
    // Core keeps its own hosts (the page/menu `Item` and the sliding-thumb bar) over that one rule.
    const row = React.useMemo(() => resolveHappierSegmentedChoiceRow({ options, value }), [options, value]);
    const tabs = React.useMemo(() => row.segments.map((segment, index) => ({
        id: segment.id,
        label: segment.label,
        icon: options[index]?.icon,
        disabled: segment.disabled,
        unavailableReason: segment.unavailableReason,
        description: options[index]?.description,
    })), [options, row.segments]);
    // A composed title (a label node) names the group through the row's accessible name.
    const title = typeof itemProps.title === 'string' ? itemProps.title : itemProps.accessibilityLabel;
    const description = row.description ?? itemProps.subtitle;
    const { unavailableReasons } = row;
    const subtitle = unavailableReasons.length === 0
        ? description
        : typeof description === 'string' || description == null
            ? [description, ...unavailableReasons].filter(Boolean).join('\n')
            : <>{description}{`\n${unavailableReasons.join('\n')}`}</>;
    const bar = (
        <SegmentedChoiceBar<T>
            tabs={tabs}
            activeTabId={value}
            onSelectTab={onChange}
            labelSize={labelSize}
            compact={compact ?? (menuRow && !isHappierTouchPrimaryPointer(Platform.OS))}
            // In a flow field pair (deploy-flow-final f-d1 "Build with"), fill the column with equal halves.
            // On configuration pages, content width keeps a short choice from reading as a tab bar (lab tsAuth-A, R-TH-5);
            // under its label on a phone the bar fills the row by itself.
            segmentSizing={presentation === 'flow' ? 'equal' : besideWidth === undefined ? 'content' : 'equal-or-label'}
            fitted={besideWidth !== undefined}
            disabled={disabled}
            accessibilityLabel={title}
            role="radiogroup"
            valueSource={valueSource}
            testIDPrefix={testIDPrefix}
        />
    );
    if (presentation === 'flow') {
        return (
            <HappierField
                testID={itemProps.testID}
                label={title ?? ''}
                hint={typeof subtitle === 'string' ? subtitle : undefined}
                disabled={disabled}
                readOnly={readOnly}
                theme={pluginTheme}
            >
                {bar}
            </HappierField>
        );
    }
    return (
        <Item
            {...itemProps}
            subtitle={subtitle}
            disabled={disabled}
            showChevron={false}
            {...(besideWidth === undefined ? { accessoryLayout } : { accessoryLayout: 'inline' as const, accessoryMaxWidth: 'beside-title' as const })}
            rightElement={besideWidth === undefined ? bar : <View style={{ width: besideWidth, maxWidth: '100%' }}>{bar}</View>}
        />
    );
}

/** The bar fits its row once the row has moved it beneath the label (see the tab bar's `overflow`). */
function SegmentedChoiceBar<T extends string>({ fitted, ...props }: SegmentedTabBarProps<T> & Readonly<{ fitted: boolean }>) {
    const language = usePreferredLanguage();
    const stacked = React.useContext(HappierPageRowFieldLayoutContext)?.stacked === true;
    const overflow = React.useMemo(() => (fitted || stacked ? { label: t('common.more') } : undefined), [fitted, stacked, language]);
    return <SegmentedTabBar<T> {...props} overflow={overflow} />;
}
