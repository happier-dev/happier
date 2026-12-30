import * as React from 'react';

import { FieldValueInput } from '@/components/ui/forms/FieldValueItem';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { t } from '@/text';

export function ScheduleTimeZoneField(props: Readonly<{
    testID: string;
    value: string;
    onChange: (value: string) => string | void;
    /** Takes the width of the place it stands in. */
    fill?: boolean;
}>): React.ReactElement {
    const [opened, setOpened] = React.useState(false);
    const onOpenChange = React.useCallback((open: boolean) => { if (open) setOpened(true); }, []);
    const items = React.useMemo(() => {
        const ids = new Set([props.value, 'UTC']);
        if (opened) {
            for (const id of Intl.supportedValuesOf?.('timeZone') ?? []) ids.add(id);
        }
        return Array.from(ids, id => ({ id, title: id }));
    }, [opened, props.value]);
    const label = t('workflows.triggers.popover.timezone');
    if (typeof Intl.supportedValuesOf !== 'function') {
        return <FieldValueInput fieldTestID={props.testID} accessibilityLabel={label} value={props.value} onCommit={props.onChange} />;
    }
    return <ValueFieldSelect testID={props.testID} fill={props.fill} label={label} items={items} selectedId={props.value}
        searchPlaceholder={label} onOpenChange={onOpenChange} onSelect={props.onChange} />;
}
