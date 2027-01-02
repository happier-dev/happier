import * as React from 'react';
import { SharedSavedSecretReferenceSelectionV1Schema } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { InputFieldHint } from '@happier-dev/protocol/inputs';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { describeWidgetBindingValue } from '@/components/widgets/surface/widgetBindingValueLabel';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { t } from '@/text';
import { describeHostInputTypePickerValue } from './hostInputTypePickerForm';

// The saved-secret catalog loads only for a form that holds one.
const LazySavedSecretNameReader = retryableLazy(async () => ({
    default: (await import('./SavedSecretNameReader')).SavedSecretNameReader,
}));

/** A plugin's picker returns a value without a label: its own name, or only that something is chosen. */
function describePluginPickerValue(value: unknown): string | undefined {
    if (Array.isArray(value)) {
        return value.length === 0 ? undefined
            : value.length === 1 ? describePluginPickerValue(value[0])
            : t('usage.board.page.filterCount', { count: value.length });
    }
    return describeWidgetBindingValue(value as JsonValue) ?? t('usage.board.page.filterCount', { count: 1 });
}

/**
 * The words for a value chosen in a picker window, for every form that shows such a field. A field with choices
 * names its value from them; this reads only what no choice can name. The field stays mounted while a name arrives.
 */
export function WithInputPickerValueLabel(props: Readonly<{
    inputType: InputFieldHint['inputType'];
    value: unknown;
    optionCount: number;
    optionsStatus?: 'loading' | 'ready' | 'failed';
    /** The Account whose saved secrets the value names; absent for the active one. */
    scope?: AccountSettingsScope;
    children: (valueLabel: string | undefined) => React.ReactElement;
}>): React.ReactElement {
    const [secretName, setSecretName] = React.useState<Readonly<{ ref: string; name: string }> | null>(null);
    const onRead = React.useCallback((ref: string, name: string) => setSecretName({ ref, name }), []);
    const type = props.optionCount > 0 || props.value === undefined || props.value === null ? undefined : props.inputType;
    let label: string | undefined;
    let secretRef: string | undefined;
    if (type && 'pluginId' in type) {
        label = props.optionsStatus === 'loading' ? undefined : describePluginPickerValue(props.value);
    } else if (type?.hostType === 'savedSecretReference') {
        secretRef = SharedSavedSecretReferenceSelectionV1Schema.safeParse(props.value).data?.ref;
        label = secretRef === undefined ? undefined : secretName?.ref === secretRef ? secretName.name : t('common.loading');
    } else if (type) {
        label = describeHostInputTypePickerValue(type, props.value) ?? undefined;
    }
    return (
        <>
            {secretRef === undefined ? null : (
                <React.Suspense fallback={null}>
                    <LazySavedSecretNameReader secretRef={secretRef} scope={props.scope} onRead={onRead} />
                </React.Suspense>
            )}
            {props.children(label)}
        </>
    );
}
