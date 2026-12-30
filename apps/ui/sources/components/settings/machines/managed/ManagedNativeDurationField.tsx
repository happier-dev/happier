import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { askPolicyCustomValue } from '@/components/machines/policy/askPolicyCustomValue';
import { formatPolicyDurationInput, parsePolicyDuration } from '@/components/machines/policy/policyDuration';
import { t } from '@/text';
import { formatRetentionDuration } from './managedRetentionPresentation';

/** A contribution-declared native duration edits its launch operand in human units, without rounding it. */
export function ManagedNativeDurationField(props: Readonly<{
    testID: string;
    value: unknown;
    unit: 'seconds' | 'milliseconds';
    /** The provider's own words for what ends; absent, "Running duration". */
    label?: string;
    description?: string;
    disabled: boolean;
    required?: boolean;
    onChange: (value: number | '') => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const current = typeof props.value === 'number' ? props.value : null;
    const milliseconds = current === null ? null : current * (props.unit === 'seconds' ? 1000 : 1);
    // The retention label speaks whole minutes. Preserve an exact odd-second or millisecond value instead of rounding.
    const value = milliseconds === null ? t('common.choose')
        : milliseconds > 0 && milliseconds % 60_000 === 0 ? formatRetentionDuration(milliseconds) : formatPolicyDurationInput(milliseconds);
    const id = current === null ? null : String(current);
    const label = props.label ?? t('managedRetention.runningDuration');
    return <HappierField label={label} description={props.description} theme={pluginTheme}>
        <PolicyValueSelect testID={props.testID} label={label} value={value}
            choices={id === null ? [] : [{ id, title: value }]} selectedId={id}
            onSelect={selected => props.onChange(Number(selected))} disabled={props.disabled} fieldSpan="row"
            onCustom={async () => {
                const next = await askPolicyCustomValue({ title: label, body: t('managedRetention.durationCustomBody'),
                    invalid: t('managedRetention.durationCustomInvalid'),
                    defaultValue: milliseconds === null ? '' : formatPolicyDurationInput(milliseconds),
                    // The Action schema still owns its range; the shared parser only converts exact stored units.
                    parse: raw => !props.required && raw.trim() === '' ? ''
                        : parsePolicyDuration(raw, { unit: props.unit === 'seconds' ? 's' : 'ms', minimum: 0 }) });
                if (next !== null) props.onChange(next);
            }} />
    </HappierField>;
}
