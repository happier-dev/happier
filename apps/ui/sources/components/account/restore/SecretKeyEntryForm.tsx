import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { encodeBase64 } from '@/encryption/base64';
import { authenticationErrorMessage } from '@/auth/flows/authenticationErrorMessage';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { WelcomeActionCard } from '@/components/onboarding/preAuth/WelcomeActionCard';
import { StepFieldHelp, StepForm, StepQuietAction, type HostedStepPrimary } from '@/components/onboarding/unauthShell/StepFormParts';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { StepActions } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { StepPrimaryButton, useStepBackOverride } from '@/components/onboarding/unauthShell/stepBack';
import { useUnauthShellLayout } from '@/components/onboarding/unauthShell/useUnauthShellLayout';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getClipboardStringTrimmedSafe } from '@/utils/ui/clipboard';
import type { TextInput } from '@/components/ui/text/Text';

import { RecoveryKeyCells } from './RecoveryKeyCells';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

export type SecretKeyEntrySubmitResult =
    | Readonly<{ kind: 'completed' }>
    | Readonly<{ kind: 'invalid_key' }>
    | Readonly<{ kind: 'home_required' }>
    /** `message` says what did not happen when the error names no cause the form knows. */
    | Readonly<{ kind: 'failed'; error?: unknown; home?: string; message?: string }>
    | Readonly<{ kind: 'cancelled' }>;

export type SecretKeyEntryFormProps = Readonly<{
    /** One line under the key saying what it is for, when the host's heading does not already say it. */
    description?: string;
    /** A refusal already received before the recovery form opened. */
    initialError?: string;
    submitTitle: string;
    /** `createAccount` is set only when the person chose to create an Account with a key this Home does not know. */
    onSubmit: (input: Readonly<{ normalizedKey: string; secret: Uint8Array; locator?: Uint8Array; createAccount?: true }>) => Promise<SecretKeyEntrySubmitResult>;
    onBack?: () => void;
    /** A quieter way on (Lost your key?, scanning instead): under Sign in, on a phone under the key. */
    secondaryAction?: Readonly<{ label: string; onPress: () => void; testID?: string }>;
    /** Focus the key on arrival (default). A host offering several ways focuses only the first. */
    autoFocus?: boolean;
    /**
     * A host with its own footer (a flow sheet's choice row) draws Sign in there: the form publishes it and draws the
     * key on the row's edge with the clipboard as a quiet link, and no actions of its own.
     */
    onPrimaryChange?: (primary: HostedStepPrimary | null) => void;
}>;

const DESCRIPTION_ID = 'restore-manual-secret-help';

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        width: '100%',
        alignItems: 'center',
        gap: theme.space.s24,
    },
    help: {
        alignItems: 'center',
        gap: theme.space.s8,
    },
    actions: {
        width: '100%',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    // Under the key: the clipboard (or Show), and on a phone the quiet way on before it, or above it when too long.
    // Two lines stand far enough apart that neither's touch target reaches into the other's.
    keyActions: {
        width: '100%',
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        columnGap: theme.space.s16,
        rowGap: theme.space.s16,
    },
    // In a host's row: the key, its line and the quiet links on one left edge, a field's rhythm apart.
    hosted: {
        width: '100%',
        gap: theme.space.s8,
    },
    hostedLinks: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s16,
    },
}));

/**
 * The one recovery-key entry (lab direction A "Your recovery key"): the key as the printed key's cells, the clipboard
 * one press away while it is empty (then the choice to show it), the step's Sign in with Back to its left, and a quiet
 * way on. The key stays masked until the person shows it.
 */
export const SecretKeyEntryForm = React.memo(function SecretKeyEntryForm(props: SecretKeyEntryFormProps) {
    const styles = stylesheet;
    const compact = useUnauthShellLayout() === 'compact';
    const inputRef = React.useRef<React.ElementRef<typeof TextInput>>(null);
    const submitInFlightRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    const [secretKey, setSecretKey] = React.useState('');
    const [revealed, setRevealed] = React.useState(false);
    const [error, setError] = React.useState<string | null>(props.initialError ?? null);
    // The Home knows no Account for this key: the person may create one with it instead, never implicitly.
    const [offerCreateAccount, setOfferCreateAccount] = React.useState(false);
    const [submitPending, setSubmitPending] = React.useState(false);
    const onBack = useEventCallback(() => props.onBack?.());
    useStepBackOverride(props.onBack ? onBack : undefined);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const changeKey = React.useCallback((value: string) => {
        setSecretKey(value);
        setError(null);
        setOfferCreateAccount(false);
    }, []);

    const pasteFromClipboard = React.useCallback(async () => {
        const pasted = await getClipboardStringTrimmedSafe();
        if (!mountedRef.current || !pasted) return;
        changeKey(pasted);
    }, [changeKey]);

    const submitKey = React.useCallback(async (createAccount: boolean) => {
        if (submitInFlightRef.current) return;
        submitInFlightRef.current = true;
        setSubmitPending(true);
        try {
            const trimmedKey = secretKey.trim();
            if (!trimmedKey) {
                setError(t('connect.enterSecretKey'));
                inputRef.current?.focus();
                return;
            }

            const recovery = parseRecoveryKey(trimmedKey);
            if (!recovery.ok) {
                setError(t('connect.invalidSecretKey'));
                inputRef.current?.focus();
                return;
            }
            const { bytes: secret, locator } = recovery;
            const normalizedKey = encodeBase64(secret, 'base64url');

            setError(null);
            setOfferCreateAccount(false);
            let result: SecretKeyEntrySubmitResult;
            try {
                result = await props.onSubmit({
                    normalizedKey, secret, ...(locator ? { locator } : {}), ...(createAccount ? { createAccount: true as const } : {}),
                });
            } finally {
                secret.fill(0);
            }
            if (result.kind === 'completed') {
                setSecretKey('');
                return;
            }
            if (result.kind === 'cancelled') return;
            if (result.kind === 'invalid_key') {
                setError(t('connect.invalidSecretKey'));
            } else if (result.kind === 'home_required') {
                setError(t('connect.recoveryKeyHomeRequired'));
            } else if (result.error instanceof AccountRecipientKeyUnavailableError && result.error.reason === 'encryption_inconsistent') {
                setError(t('connect.recoveryKeyContactHomeOperator'));
            } else if (result.error instanceof HappyError && result.error.kind === 'auth') {
                setError(authenticationErrorMessage(result.error, result.home, { isRecoveryKeySignIn: true }));
                // A rotated key always belongs to an existing Account, so it never offers a new one.
                setOfferCreateAccount(result.error.code === 'account-not-found' && !locator);
            } else {
                setError(result.error instanceof TypeError
                    || result.error instanceof HappyError && (result.error.kind === 'network' || result.error.kind === 'server')
                    ? t('welcome.serverUnavailableTitle') : result.message ?? describeSignInError(result.error).title);
            }
            inputRef.current?.focus();
        } finally {
            submitInFlightRef.current = false;
            if (mountedRef.current) setSubmitPending(false);
        }
    }, [props, secretKey]);
    const submit = React.useCallback(() => submitKey(false), [submitKey]);
    const createAccountInstead = React.useCallback(() => { void submitKey(true); }, [submitKey]);

    // A host's footer draws Sign in: publish what it shows; its press reads the latest submit.
    const { onPrimaryChange, submitTitle } = props;
    const submitRef = React.useRef(submit);
    submitRef.current = submit;
    // Sign in waits for a key: with nothing entered it could only say so.
    const keyEmpty = secretKey.trim().length === 0;
    React.useLayoutEffect(() => {
        onPrimaryChange?.({ label: submitTitle, loading: submitPending, disabled: keyEmpty, onPress: () => submitRef.current() });
    }, [keyEmpty, onPrimaryChange, submitPending, submitTitle]);
    React.useLayoutEffect(() => (onPrimaryChange ? () => onPrimaryChange(null) : undefined), [onPrimaryChange]);

    const helpLine = error
        ? <StepFieldHelp testID="restore-manual-secret-error" nativeID={DESCRIPTION_ID} tone="error">{error}</StepFieldHelp>
        : props.description
            ? <StepFieldHelp nativeID={DESCRIPTION_ID}>{props.description}</StepFieldHelp>
            : null;
    const createAccountAction = error && offerCreateAccount ? (
        <TextLinkButton testID="restore-manual-create-account" size="meta"
            label={t('connect.createAccountWithKeyInstead')} onPress={createAccountInstead} />
    ) : null;

    const keyCells = (
        <RecoveryKeyCells
            ref={inputRef}
            align={onPrimaryChange ? 'start' : 'center'}
            testID="restore-manual-secret-input"
            accessibilityLabel={t('connect.secretKeyInputLabel')}
            accessibilityDescribedBy={helpLine ? DESCRIPTION_ID : undefined}
            value={secretKey}
            onChangeText={changeKey}
            onSubmitEditing={() => { void submit(); }}
            invalid={error !== null}
            secureTextEntry={!revealed}
            autoFocus={props.autoFocus !== false}
            // Standalone, the field's line stands on the key's own left edge, not centred under the wider column.
            footer={onPrimaryChange ? undefined : helpLine}
        />
    );
    // One slot: the clipboard while the key is empty, then the choice to show what was entered.
    const clipboardOrReveal = secretKey.length === 0
        ? { testID: 'restore-manual-paste', icon: 'clipboard' as const, label: t('connect.pasteFromClipboard'), onPress: () => { void pasteFromClipboard(); } }
        : { testID: 'restore-manual-secret-reveal', icon: revealed ? 'eye-slash' as const : 'eye' as const,
            label: revealed ? t('settingsAccount.hideRecoveryKey') : t('settingsAccount.showRecoveryKey'), onPress: () => setRevealed((value) => !value) };

    if (onPrimaryChange) {
        // Lab home-signin-1204 s1: the key on the row's text column, its line, then the clipboard as a quiet link.
        return (
            <View style={styles.hosted}>
                {keyCells}
                {helpLine}
                <View style={styles.hostedLinks}>
                    {createAccountAction}
                    <TextLinkButton testID={clipboardOrReveal.testID} size="meta" icon={clipboardOrReveal.icon}
                        label={clipboardOrReveal.label} onPress={clipboardOrReveal.onPress} />
                    {props.secondaryAction ? (
                        <TextLinkButton testID={props.secondaryAction.testID ?? 'restore-manual-secondary'} size="meta"
                            label={props.secondaryAction.label} onPress={props.secondaryAction.onPress} />
                    ) : null}
                </View>
            </View>
        );
    }

    const quietWayOn = props.secondaryAction ? (
        <StepQuietAction
            testID={props.secondaryAction.testID ?? 'restore-manual-secondary'}
            label={props.secondaryAction.label}
            onPress={props.secondaryAction.onPress}
        />
    ) : null;

    return (
        <View style={styles.root}>
            {/* The key stands in the step's field column, like every other signed-out field, and lays itself out by it. */}
            <StepForm>{keyCells}</StepForm>
            {createAccountAction ? <View style={styles.help}>{createAccountAction}</View> : null}
            <View style={styles.actions}>
                <View style={styles.keyActions}>
                    {/* On a phone a replaced key pushes the actions down to the planet, where quiet words don't read. */}
                    {compact ? quietWayOn : null}
                    <WelcomeActionCard
                        testID={clipboardOrReveal.testID}
                        presentation="pill"
                        iconName={clipboardOrReveal.icon}
                        title={clipboardOrReveal.label}
                        escape
                        onPress={clipboardOrReveal.onPress}
                    />
                </View>
                <StepActions onBack={props.onBack ? onBack : undefined}>
                    <StepPrimaryButton
                        testID="restore-manual-submit"
                        title={props.submitTitle}
                        onPress={submit}
                        loading={submitPending}
                        disabled={keyEmpty}
                    />
                    {compact ? null : quietWayOn}
                </StepActions>
            </View>
        </View>
    );
});
