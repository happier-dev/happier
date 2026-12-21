import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldTextBox, resolveHappierFieldTextInputMetrics } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { Text } from '@/components/ui/text/Text';
import { HomeClientCertificatePasswordInput, type HomeClientCertificateControl } from '@/hooks/home/useHomeClientCertificate';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

import { describeHomeCertificateFailure } from './homeClientCertificatePresentation';

/**
 * Plan 1's certificate on the Home address step (lab home-client-certificates r2 "Certificate first"). Everything here
 * renders the address connection's `certificate`: choosing stages a certificate on this device for the typed address,
 * and nothing is saved until Connect carries it (`homes.connect`). No selection logic lives here.
 */

/** "Use a client certificate": offered where this device can add one and none is chosen or being chosen. */
export function canChooseHomeAddressCertificate(certificate: HomeClientCertificateControl): boolean {
    return certificate.availability === 'native' && certificate.phase === 'idle' && !certificate.candidate
        && !certificate.failure && certificate.binding?.locked !== true;
}

export function HomeAddressCertificateLink(props: Readonly<{ onPress: () => void; testID: string }>) {
    // It ends the address's quiet line, so it takes that line's size.
    return <TextLinkButton testID={props.testID} label={t('homesJourneys.certificate.use')} size="meta" onPress={props.onPress} />;
}

/**
 * What sits under the address once a certificate is in play: the device's password question (iOS PKCS#12), the chosen
 * certificate as a card the address's width, or why adding it failed with the one way out.
 */
export function HomeAddressCertificatePanel(props: Readonly<{
    certificate: HomeClientCertificateControl;
    /** Choose (again): the host decides whether Connect then carries on by itself. */
    onChoose: () => void;
    testID: string;
}>) {
    const { certificate, onChoose, testID } = props;
    if (certificate.phase === 'password_required') {
        return <CertificatePassword certificate={certificate} onChoose={onChoose} testID={`${testID}.password`} />;
    }
    if (certificate.candidate) {
        return <CertificateCard certificate={certificate} onChoose={onChoose} testID={`${testID}.card`} />;
    }
    const copy = certificate.phase === 'idle' && certificate.failure ? describeHomeCertificateFailure(certificate.failure.code) : null;
    if (!copy) return null;
    return (
        <View style={styles.notice} testID={`${testID}.failure`}>
            <Text variant="body" emphasis="semiBold" style={styles.noticeTitle} accessibilityRole="alert" accessibilityLiveRegion="polite">{copy.title}</Text>
            <Text variant="body" style={styles.secondary}>{copy.body}</Text>
            {certificate.availability === 'native' ? (
                <TextLinkButton testID={`${testID}.choose-another`} label={t('homesJourneys.certificate.chooseAnother')} onPress={onChoose} />
            ) : null}
        </View>
    );
}

function CertificateCard(props: Readonly<{ certificate: HomeClientCertificateControl; onChoose: () => void; testID: string }>) {
    const { theme } = useUnistyles();
    const { candidate, origin, cancel } = props.certificate;
    const { onChoose } = props;
    const label = candidate?.label.trim() || t('homesJourneys.certificate.unnamed');
    const host = boundHost(origin);
    const issuer = candidate?.issuer?.trim();
    const actions = React.useMemo((): ItemAction[] => [
        { id: 'replace', title: t('homesJourneys.certificate.replace'), icon: 'arrows-clockwise', onPress: onChoose },
        { id: 'remove', title: t('homesJourneys.certificate.remove'), icon: 'trash', destructive: true, onPress: cancel },
    ], [cancel, onChoose]);
    if (!candidate) return null;
    const about = issuer
        ? t('homesJourneys.certificate.aboutIssuer', { issuer, host })
        : t('homesJourneys.certificate.about', { host });
    return (
        <SurfaceCard padding="sm" testID={props.testID}>
            <View style={styles.cardRow}>
                <View style={styles.cardMark}>
                    <Icon name="seal-check" size={18} color={theme.colors.text.secondary} />
                </View>
                <View style={styles.cardText} accessible accessibilityHint={about}>
                    <Text variant="body" emphasis="semiBold" style={styles.primary} numberOfLines={2}>{label}</Text>
                    {candidate.expiresAt !== null ? (
                        <Text variant="meta" style={styles.secondary} numberOfLines={1}>
                            {t('homesJourneys.certificate.validUntil', { date: formatCalendarDate(candidate.expiresAt) })}
                        </Text>
                    ) : issuer ? <Text variant="meta" style={styles.secondary} numberOfLines={1}>{issuer}</Text> : null}
                    {host ? (
                        <Text variant="meta" style={styles.secondary} numberOfLines={1} ellipsizeMode="middle">
                            {t('homesJourneys.certificate.forAddress', { address: host })}
                        </Text>
                    ) : null}
                </View>
                <ItemRowActions
                    title={label}
                    actions={actions}
                    overflowOnly
                    overflowTriggerTestID={`${props.testID}.options`}
                    overflowTriggerAccessibilityLabel={t('homesJourneys.certificate.options')}
                    overflowPhoneSheet={{ subtitle: about }}
                />
            </View>
        </SurfaceCard>
    );
}

/**
 * The address the choice is bound to, as host and any non-default port ("harbor.dev:8443"): the hook binds a choice
 * to one origin and drops it when the typed address leaves that origin, so this always names the current address.
 */
function boundHost(origin: string | null): string {
    if (!origin) return '';
    try {
        return new URL(origin).host;
    } catch {
        return origin;
    }
}

function CertificatePassword(props: Readonly<{ certificate: HomeClientCertificateControl; onChoose: () => void; testID: string }>) {
    const { theme } = useUnistyles();
    const { failure, registerImportPasswordInput, submitImportPassword, cancel } = props.certificate;
    const wrong = failure?.code === 'client_certificate_import_authentication';
    const PasswordInput = HomeClientCertificatePasswordInput;
    const metrics = resolveHappierFieldTextInputMetrics({});
    const chooseAnother = React.useCallback(() => {
        cancel();
        props.onChoose();
    }, [cancel, props.onChoose]);
    return (
        <SurfaceCard padding="md" testID={props.testID}>
            <View style={styles.password}>
                <View style={styles.passwordWords}>
                    <Text variant="heading" emphasis="semiBold" style={styles.primary} accessibilityRole="header">
                        {t(wrong ? 'homesJourneys.certificate.wrongPasswordTitle' : 'homesJourneys.certificate.passwordTitle')}
                    </Text>
                    <Text variant="body" style={styles.secondary}>
                        {t(wrong ? 'homesJourneys.certificate.wrongPasswordBody' : 'homesJourneys.certificate.passwordBody')}
                    </Text>
                </View>
                {PasswordInput ? (
                    <HappierFieldTextBox colors={resolveFieldBoxColors(theme, wrong ? 'invalid' : 'idle')}>
                        <PasswordInput
                            ref={registerImportPasswordInput}
                            accessibilityLabel={t('homesJourneys.certificate.passwordLabel')}
                            style={{ flex: 1, minHeight: metrics.minHeight }}
                        />
                    </HappierFieldTextBox>
                ) : null}
                <View style={styles.passwordActions}>
                    {wrong ? (
                        <View style={styles.passwordAside}>
                            <TextLinkButton testID={`${props.testID}.choose-another`} label={t('homesJourneys.certificate.chooseAnother')} onPress={chooseAnother} />
                        </View>
                    ) : <View style={styles.passwordAside} />}
                    <RoundButton testID={`${props.testID}.cancel`} display="secondary" size="normal" title={t('common.cancel')} onPress={cancel} />
                    <RoundButton testID={`${props.testID}.import`} size="normal" title={t('homesJourneys.certificate.import')}
                        onPress={() => { void submitImportPassword(); }} />
                </View>
            </View>
        </SurfaceCard>
    );
}

const styles = StyleSheet.create((theme) => ({
    cardRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    cardMark: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.inset,
    },
    cardText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    primary: {
        color: theme.colors.text.primary,
    },
    secondary: {
        color: theme.colors.text.secondary,
    },
    notice: {
        gap: theme.space.s4,
        alignItems: 'flex-start',
    },
    noticeTitle: {
        color: theme.colors.state.danger.textForeground,
    },
    password: {
        gap: theme.space.s12,
    },
    passwordWords: {
        gap: theme.space.s4,
    },
    passwordActions: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
    },
    passwordAside: {
        flexGrow: 1,
    },
}));
