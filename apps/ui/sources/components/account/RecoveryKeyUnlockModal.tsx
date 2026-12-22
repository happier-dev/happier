import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { describeEmailPasswordFailure, resolveEmailPasswordProblemMessage } from '@/components/account/auth/emailPassword/emailPasswordFormModel';
import { PasswordField } from '@/components/account/auth/emailPassword/PasswordField';
import { resolveHomeDisplayAddressForUrl } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text, TextInput } from '@/components/ui/text/Text';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { type PasswordEnvelopeKdfV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { recoverPasswordEnvelopeSecret, withPasswordRecoveryEnvelope, type PasswordUnlockAddress } from '@/auth/password/recoverPasswordEnvelopeSecret';
import type { ServerFetch } from '@/sync/http/client';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { t } from '@/text';
import type { CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

type Props = CustomModalInjectedProps & Readonly<{
    /** The sign-in email when the caller knows it; null asks for it (an account-service Account). */
    email: string | null;
    request: ServerFetch;
    /** Where `request` goes now; read before each request, because the dialog can stay open. */
    readAddress(): PasswordUnlockAddress;
    unlockWithPhone?(signal: AbortSignal, close: () => void): Promise<'cancelled' | 'failed' | 'unlocked'>;
}> & (Readonly<{
    onUnlocked(secret: Uint8Array | string): void | Promise<void>;
    onPasswordVerified?: never;
}> | Readonly<{
    onUnlocked?: never;
    /** The derived keys remain valid only while this callback prepares the replacement. */
    onPasswordVerified(
        backup: string,
        password: Readonly<{ authKey: Uint8Array; wrappingKey: Uint8Array; kdf: PasswordEnvelopeKdfV1 }>,
        accountId: string,
    ): Promise<void>;
}>);

export function RecoveryKeyUnlockModal(props: Props) {
    const { theme } = useUnistyles();
    const [password, setPassword] = React.useState('');
    const [typedEmail, setTypedEmail] = React.useState('');
    const email = props.email ?? typedEmail.trim();
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [phoneFailed, setPhoneFailed] = React.useState(false);
    const abortRef = React.useRef<AbortController | null>(null);
    const passwordRef = React.useRef<{ focus(): void } | null>(null);

    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        title: t('settingsAccount.secretKey'),
        testID: 'recovery-key-unlock-modal',
        bodyScroll: 'auto' as const,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.85, size: 'dialog' as const },
    }), []));

    React.useEffect(() => () => {
        abortRef.current?.abort();
    }, []);

    const submit = React.useCallback(async () => {
        if (!email || !password || abortRef.current) {
            if (email) passwordRef.current?.focus();
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setPending(true);
        setFailure(null);
        setPhoneFailed(false);
        let secret: Uint8Array | string | undefined;
        try {
            const input = { request: props.request, readAddress: props.readAddress, email, password, signal: controller.signal };
            if (props.onPasswordVerified) {
                const prepare = props.onPasswordVerified;
                await withPasswordRecoveryEnvelope(input, async ({ secret, locator, authKey, wrappingKey, kdf, accountId }) => {
                    if (controller.signal.aborted) return;
                    setPassword('');
                    // Keep the modal open while preparing so dismissal still cancels native password work.
                    await prepare(formatRecoveryKey(secret, locator), { authKey, wrappingKey, kdf }, accountId);
                    if (!controller.signal.aborted) props.onClose();
                });
            } else {
                secret = await recoverPasswordEnvelopeSecret(input);
                if (controller.signal.aborted) return;
                setPassword('');
                props.onClose();
                await props.onUnlocked(secret);
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                const address = props.readAddress();
                const problem = describeEmailPasswordFailure(error,
                    address ? { homeLabel: resolveHomeDisplayAddressForUrl(address.serverUrl) } : {});
                // Refused or unreachable: nothing was sent, so nothing was wrong with what the person typed.
                const unsent = problem.messageKey === 'errors.homeIdentityMismatch'
                    || error instanceof ServerScopedTransportUnavailableError || error instanceof TypeError;
                setFailure(unsent ? resolveEmailPasswordProblemMessage(problem) : t('settingsAccount.nativePassword.signInFailed'));
                passwordRef.current?.focus();
            }
        } finally {
            if (secret instanceof Uint8Array) secret.fill(0);
            if (!controller.signal.aborted) {
                setPassword('');
                setPending(false);
            }
            if (abortRef.current === controller) abortRef.current = null;
        }
    }, [email, password, props]);

    const submitPhone = React.useCallback(async () => {
        if (!props.unlockWithPhone || abortRef.current) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setPending(true);
        setPhoneFailed(false);
        try {
            const outcome = await props.unlockWithPhone(controller.signal, props.onClose);
            if (!controller.signal.aborted) setPhoneFailed(outcome === 'failed');
        } finally {
            if (!controller.signal.aborted) setPending(false);
            abortRef.current = null;
        }
    }, [props]);

    return <View style={styles.body}>
        <Text style={styles.description}>{t(props.unlockWithPhone
            ? 'settingsAccount.backupDescription' : 'settingsAccount.nativePassword.currentPasswordRequired')}</Text>
        {props.email === null ? (
            <FieldItem label={t('settingsAccount.nativePassword.email')}>
                <TextInput
                    testID="recovery-key-unlock-email"
                    accessibilityLabel={t('settingsAccount.nativePassword.email')}
                    style={[styles.input, { color: theme.colors.text.primary, borderColor: theme.colors.border.default }]}
                    value={typedEmail}
                    onChangeText={setTypedEmail}
                    placeholder={t('settingsAccount.nativePassword.emailPlaceholder')}
                    placeholderTextColor={theme.colors.text.secondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    inputMode="email"
                    autoComplete="username"
                    textContentType="username"
                    editable={!pending}
                    returnKeyType="next"
                    onSubmitEditing={() => passwordRef.current?.focus()}
                />
            </FieldItem>
        ) : null}
        <PasswordField
            testID="recovery-key-unlock-password"
            inputRef={passwordRef}
            label={t('settingsAccount.nativePassword.currentPassword')}
            value={password}
            onChangeText={setPassword}
            editable={!pending}
            autoComplete="current-password"
            returnKeyType="go"
            onSubmitEditing={submit}
            error={failure}
        />
        {pending ? <Text accessibilityLiveRegion="polite" style={[styles.description, { color: theme.colors.text.secondary }]}>
            {t('settingsAccount.nativePassword.working')}
        </Text> : null}
        <RoundButton testID="recovery-key-unlock-submit" title={t('settingsAccount.nativePassword.continue')} action={submit} size="normal" disabled={pending} />
        {props.unlockWithPhone ? (
            <RoundButton testID="recovery-key-unlock-phone" title={t('settingsAccount.unlockWithPhone')}
                action={submitPhone} display="secondary" size="normal" disabled={pending} />
        ) : null}
        {phoneFailed ? <Text accessibilityLiveRegion="polite" variant="bodySmall">
            {t('settingsAccount.phoneUnlockFailed')}
        </Text> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    body: { padding: theme.space.s16, gap: 14 },
    description: { color: theme.colors.text.secondary, fontSize: 14, lineHeight: 20 },
    input: {
        borderWidth: 1,
        borderRadius: 12,
        backgroundColor: theme.colors.surface.base,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s10,
        minHeight: 44,
    },
}));
