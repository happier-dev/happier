import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { SETTINGS_TEXT_INPUT_METRICS } from '@/components/ui/forms/settingsTextInputMetrics';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text, TextInput } from '@/components/ui/text/Text';
import {
    fetchAccountSupporter,
    patchSupporterPublicProfile,
    type SupporterPublicProfile,
} from '@/sync/api/account/apiAccountPlan';
import { t } from '@/text';

/** The server's limit on a public name (`PATCH /v1/supporter/profile`). */
const PUBLIC_NAME_MAX = 48;

type Status = 'idle' | 'saving' | 'saved' | 'nameInvalid' | 'failed';

/**
 * Whether this supporter appears in the credits and on the public supporters wall, and under what
 * name. Being listed IS having a public name: the switch on with a name saved puts them there, the
 * switch off clears it. The name is free text, so it works without a username.
 *
 * A name only, by decision: links on the wall are kept for company sponsorships. Every write sends
 * `publicLink: null`, so a link set before that decision does not linger.
 */
export function SupporterCreditsRow(props: Readonly<{ number: number }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [saved, setSaved] = React.useState<SupporterPublicProfile | null>(null);
    const [loadFailed, setLoadFailed] = React.useState(false);
    const [enabled, setEnabled] = React.useState(false);
    const [name, setName] = React.useState('');
    const [status, setStatus] = React.useState<Status>('idle');

    React.useEffect(() => {
        let current = true;
        // The supporter's own record holds the name they chose (Cloud); the public wall is only a copy of it.
        fetchAccountSupporter().then((response) => {
            if (!current) return;
            const publicName = response.record?.publicName ?? null;
            setSaved({ publicName, publicLink: null });
            setEnabled(publicName !== null);
            setName(publicName ?? '');
        }, () => {
            if (current) setLoadFailed(true);
        });
        return () => { current = false; };
    }, [props.number]);

    const write = React.useCallback(async (profile: SupporterPublicProfile) => {
        setStatus('saving');
        try {
            await patchSupporterPublicProfile(profile);
            setSaved(profile);
            setStatus('saved');
        } catch {
            setStatus('failed');
        }
    }, []);

    const toggle = React.useCallback((on: boolean) => {
        setEnabled(on);
        setStatus('idle');
        if (on) return;
        setName('');
        // Off takes the name (and any old link) down; nothing to take down if no name was saved.
        if (saved?.publicName != null) void write({ publicName: null, publicLink: null });
    }, [saved, write]);

    const save = React.useCallback(() => {
        const publicName = name.trim();
        if (publicName.length < 1 || publicName.length > PUBLIC_NAME_MAX) return setStatus('nameInvalid');
        void write({ publicName, publicLink: null });
    }, [name, write]);

    const message = loadFailed ? t('planSurface.creditsOptInLoadFailed')
        : status === 'saved' ? t('planSurface.creditsOptInSaved')
        : status === 'nameInvalid' ? t('planSurface.creditsOptInNameInvalid')
        : status === 'failed' ? t('planSurface.creditsOptInSaveFailed')
        : null;
    const problem = status === 'nameInvalid' || status === 'failed' || loadFailed;

    return (
        <>
            <Item
                testID="plan-supporter-credits"
                title={t('planSurface.creditsOptInTitle')}
                subtitle={t('planSurface.creditsOptInSubtitle')}
                subtitleLines={0}
                icon={<Icon name="users" size={22} color={theme.colors.text.secondary} />}
                showChevron={false}
                rightElement={(
                    <Switch
                        testID="plan-supporter-credits-switch"
                        value={enabled}
                        // Until the current setting is known, a flip could take down a name it never saw.
                        disabled={saved === null || status === 'saving'}
                        onValueChange={toggle}
                        accessibilityLabel={t('planSurface.creditsOptInTitle')}
                    />
                )}
            />
            {enabled ? (
                <View style={styles.form}>
                    <FieldItem label={t('planSurface.creditsOptInNameLabel')}>
                        <TextInput
                            testID="plan-supporter-credits-name"
                            style={styles.input}
                            value={name}
                            onChangeText={(value) => { setName(value); setStatus('idle'); }}
                            placeholder={t('planSurface.creditsOptInNamePlaceholder')}
                            placeholderTextColor={theme.colors.text.tertiary}
                            maxLength={PUBLIC_NAME_MAX}
                            autoCapitalize="words"
                            autoCorrect={false}
                        />
                    </FieldItem>
                    <View style={styles.actions}>
                        {message ? (
                            <Text style={[styles.message, problem ? styles.problem : null]} accessibilityRole={problem ? 'alert' : undefined} accessibilityLiveRegion="polite">
                                {message}
                            </Text>
                        ) : <View style={styles.spacer} />}
                        <RoundButton
                            testID="plan-supporter-credits-save"
                            size="small"
                            display="contrast"
                            title={t('common.save')}
                            loading={status === 'saving'}
                            onPress={save}
                        />
                    </View>
                </View>
            ) : message && problem ? (
                <Text style={[styles.message, styles.problem, styles.standalone]} accessibilityRole="alert">{message}</Text>
            ) : null}
        </>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    form: {
        gap: 12,
        paddingHorizontal: 16,
        paddingTop: 4,
        paddingBottom: 14,
    },
    input: {
        ...SETTINGS_TEXT_INPUT_METRICS,
        backgroundColor: theme.colors.input.background,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: Platform.select({ ios: 10, default: 12 }),
        borderWidth: 0.5,
        borderColor: theme.colors.border.default,
        color: theme.colors.text.primary,
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    spacer: { flex: 1 },
    message: {
        flex: 1,
        color: theme.colors.text.secondary,
    },
    problem: {
        color: theme.colors.state.danger.foreground,
    },
    standalone: {
        paddingHorizontal: 16,
        paddingBottom: 12,
    },
}));
