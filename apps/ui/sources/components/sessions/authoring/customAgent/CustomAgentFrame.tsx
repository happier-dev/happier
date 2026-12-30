import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { Checkbox } from '@happier-dev/plugin-ui/components';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/**
 * The one Custom agent editor's frame, wherever an agent is set up in place: its name, the host's setup chips, and
 * the two ways to take it. "Use here" keeps it with its host; "Save as a preset" also keeps it for elsewhere, and the
 * host then uses that preset. Cancel leaves the host as it was.
 */
export function CustomAgentFrame(props: Readonly<{
    testID: string;
    /** Who uses it ("Used by this row only"). */
    subtitle?: string;
    /** `plain` inside a surface that already frames it (a popover). */
    surface?: 'card' | 'plain';
    /** The host's chips; `saving` holds them while a preset is written. */
    children: (saving: boolean) => React.ReactNode;
    /** Why the last save was refused, where the host doesn't say it elsewhere. */
    notice?: React.ReactNode;
    /** The setup can't be used yet (no Agent chosen, its Machine is away). */
    disabled?: boolean;
    onUse: () => void;
    /** Saves the preset under this name and uses it, also when this editor is gone by then. `false` when refused. */
    onSavePreset: (name: string) => Promise<boolean>;
    onCancel: () => void;
}>) {
    const { testID, disabled = false } = props;
    const [keep, setKeep] = React.useState(false);
    const [name, setName] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [refused, setRefused] = React.useState(false);
    const trimmed = name.trim();
    const saveAsPreset = async () => {
        setSaving(true);
        try {
            setRefused(!await props.onSavePreset(trimmed));
        } finally {
            setSaving(false);
        }
    };
    return <View testID={testID} style={[styles.root, props.surface === 'plain' ? null : styles.card]}>
        <View style={styles.heading}>
            <Text variant="body" emphasis="semiBold">{t('crews.customAgent')}</Text>
            {props.subtitle ? <Text variant="meta" style={styles.quiet}>{props.subtitle}</Text> : null}
        </View>
        {props.children(saving)}
        {props.notice}
        <View style={styles.foot}>
            <CorePluginUiPresentationScope>
                <Checkbox testID={`${testID}.keep`} checked={keep} disabled={saving} label={t('crews.saveAsPreset')}
                    {...(keep ? {} : { hint: t('crews.saveAsPresetHint') })}
                    onChange={next => { setKeep(next); setRefused(false); }} />
            </CorePluginUiPresentationScope>
            {keep ? <View style={styles.name}>
                <FieldTextInput testID={`${testID}.name`} value={name} onChangeText={setName} autoFocus editable={!saving}
                    accessibilityLabel={t('crews.presetName')} placeholder={t('crews.presetName')} />
            </View> : null}
            <View style={styles.actions}>
                <RoundButton testID={`${testID}.cancel`} size="small" display="inverted" title={t('common.cancel')}
                    disabled={saving} onPress={props.onCancel} />
                {keep ? <RoundButton testID={`${testID}.use`} size="small" loading={saving} disabled={disabled || trimmed.length === 0}
                    title={refused ? t('common.retry') : t('crews.saveAndUse')} action={saveAsPreset} />
                    : <RoundButton testID={`${testID}.use`} size="small" title={t('crews.useHere')} disabled={disabled} onPress={props.onUse} />}
            </View>
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    root: { padding: theme.space.s12, gap: theme.space.s10 },
    card: { borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    heading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.tertiary },
    foot: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s10,
        paddingTop: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.subtle,
    },
    name: { flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0 },
    actions: { flexDirection: 'row', gap: theme.space.s6, marginStart: 'auto' },
}));
