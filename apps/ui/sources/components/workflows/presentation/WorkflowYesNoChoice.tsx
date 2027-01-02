import * as React from 'react';

import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';

/**
 * The one choice for a Yes or no input: Yes, No, and nothing where the input may stay without a
 * value. Starting a workflow answers it here, and the editor sets its default here. Where the row
 * is too narrow the same options become one select.
 */
export function WorkflowYesNoChoice(props: Readonly<{
    /** `undefined`: nothing chosen. `null`: what is stored is neither, so nothing reads as chosen. */
    value: boolean | null | undefined;
    onChange: (value: boolean | undefined) => void;
    /** What staying without a value is called here; left out where a value is required. */
    unsetLabel?: string;
    accessibilityLabel: string;
    disabled?: boolean;
    testIDPrefix: string;
}>): React.ReactElement {
    const { value } = props;
    return <SegmentedTabBar<'unset' | 'yes' | 'no'>
        role="radiogroup"
        segmentSizing="content"
        overflow={{ label: t('common.more') }}
        accessibilityLabel={props.accessibilityLabel}
        activeTabId={value === true ? 'yes' : value === false ? 'no' : value === null ? null : 'unset'}
        tabs={[
            ...(props.unsetLabel === undefined ? [] : [{ id: 'unset' as const, label: props.unsetLabel }]),
            { id: 'yes' as const, label: t('common.yes') },
            { id: 'no' as const, label: t('common.no') },
        ]}
        onSelectTab={(next) => props.onChange(next === 'unset' ? undefined : next === 'yes')}
        {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
        testIDPrefix={props.testIDPrefix}
    />;
}
