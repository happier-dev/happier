import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { HAPPIER_PRIVACY_POLICY_URL, HAPPIER_TERMS_URL } from '@/constants/legalUrls';
import { Typography } from '@/constants/Typography';
import { t, tLoose } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

/** A deliberate hosted Terms click with the conspicuous liability summary. */
export function HostedTermsConsent(props: Readonly<{
    checked: boolean;
    onChange: (checked: boolean) => void;
    showRequired?: boolean;
    testID: string;
    consentLabel?: string;
}>) {
    return <View style={styles.group}>
        <Text style={styles.summary}>{tLoose('settingsAccount.nativePassword.cloudTermsSummary')}</Text>
        <HappierPressable
            testID={props.testID}
            accessibilityRole="checkbox"
            accessibilityLabel={props.consentLabel ?? tLoose('settingsAccount.nativePassword.cloudTermsConsent')}
            checked={props.checked}
            onPress={() => props.onChange(!props.checked)}
            style={styles.check}
        >
            <SelectionCheckGlyph state={props.checked ? 'checked' : 'unchecked'} size="compact" />
            <Text style={styles.label}>{props.consentLabel ?? tLoose('settingsAccount.nativePassword.cloudTermsConsent')}</Text>
        </HappierPressable>
        <View style={styles.links}>
            <TextLinkButton size="meta" label={t('settings.termsOfService')} onPress={() => void openExternalUrl(HAPPIER_TERMS_URL)} />
            <TextLinkButton size="meta" label={tLoose('planSurface.legalPrivacy')} onPress={() => void openExternalUrl(HAPPIER_PRIVACY_POLICY_URL)} />
        </View>
        {props.showRequired ? <Text accessibilityRole="alert" style={styles.error}>{tLoose('settingsAccount.nativePassword.cloudTermsRequired')}</Text> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    group: { gap: theme.space.s8 },
    summary: { ...Typography.variant('body'), color: theme.colors.text.primary, backgroundColor: theme.colors.surface.elevated, padding: theme.space.s12, borderRadius: theme.borderRadius.md },
    check: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    label: { ...Typography.variant('body'), color: theme.colors.text.primary, flexShrink: 1 },
    links: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    error: { ...Typography.variant('body'), color: theme.colors.status.error },
}));
