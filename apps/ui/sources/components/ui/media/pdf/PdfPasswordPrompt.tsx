import * as React from 'react';
import { Platform, View, type TextInput } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Shaker, type ShakeInstance } from '@/components/ui/feedback/Shaker';
import { FIELD_INLINE_ACTION_SIZE_PX, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { fileOpenActionLabel } from '@/sync/runtime/files/saveFileBytes';
import { t } from '@/text';

import type { PdfPasswordReason } from './pdfDocumentLoader';

type Challenge = Readonly<{ reason: PdfPasswordReason; busy: boolean }>;

/** Each renderer supplies a one-use answer for the challenge on its current document. */
export function usePdfPasswordPrompt() {
    const [challenge, setChallenge] = React.useState<Challenge | null>(null);
    const answer = React.useRef<((password: string) => void) | null>(null);
    const showChallenge = React.useCallback((reason: PdfPasswordReason, reply: (password: string) => void) => {
        answer.current = reply;
        setChallenge({ reason, busy: false });
    }, []);
    const clearChallenge = React.useCallback(() => {
        answer.current = null;
        setChallenge(null);
    }, []);
    const submitPassword = React.useCallback((password: string) => {
        const reply = answer.current;
        if (!reply || password === '') return;
        answer.current = null;
        setChallenge(current => current && { ...current, busy: true });
        reply(password);
    }, []);
    return { challenge, showChallenge, clearChallenge, submitPassword };
}

export function PdfPasswordPrompt(props: Readonly<{
    challenge: Challenge;
    onSubmit(password: string): void;
    onOpenInDefaultApp?: () => void;
}>) {
    const { challenge, onSubmit, onOpenInDefaultApp } = props;
    const [password, setPassword] = React.useState('');
    const [revealed, setRevealed] = React.useState(false);
    const shaker = React.useRef<ShakeInstance>(null);
    const input = React.useRef<(TextInput & Pick<HTMLInputElement, 'setSelectionRange'>) | null>(null);
    const submittedLength = React.useRef(0);
    const incorrect = challenge.reason === 'incorrect' && !challenge.busy;

    React.useLayoutEffect(() => {
        if (challenge.reason !== 'incorrect' || challenge.busy) return;
        input.current?.focus();
        if (Platform.OS === 'web') input.current?.setSelectionRange(0, submittedLength.current);
        else input.current?.setSelection(0, submittedLength.current);
        if (Platform.OS === 'ios') announceAccessibilityMessage(t('files.viewer.pdfWrongPassword'));
        // A wrong password nudges the field row once; reduced motion keeps it still.
        if (!readReducedMotionPreference()) shaker.current?.shake();
    }, [challenge]);

    const label = t('files.viewer.pdfPassword');
    const submit = () => {
        submittedLength.current = password.length;
        onSubmit(password);
    };
    return (
        <KeyboardAwareScreen style={styles.overlay} mode="centeredModal">
            <SurfaceStateCard
                testID="pdf-viewer-password"
                // A password is an access gate, not a failure: the calm lock glyph, never the failed scene.
                kind="denied"
                size="pane"
                iconName="lock"
                title={t('files.viewer.pdfProtectedTitle')}
                reason={t('files.viewer.pdfProtectedBody')}
                body={(
                    <Shaker ref={shaker} style={styles.controls}>
                        <FieldTextInput
                            ref={input}
                            testID="pdf-viewer-password-input"
                            style={styles.field}
                            value={password}
                            onChangeText={setPassword}
                            placeholder={label}
                            accessibilityLabel={label}
                            error={incorrect ? t('files.viewer.pdfWrongPassword') : null}
                            autoFocus
                            secureTextEntry={!revealed}
                            autoComplete="off"
                            textContentType="none"
                            editable={!challenge.busy}
                            returnKeyType="go"
                            onSubmitEditing={submit}
                            trailing={(
                                <IconButton
                                    testID="pdf-viewer-password-reveal"
                                    iconName={revealed ? 'eye-slash' : 'eye'}
                                    variant="plain"
                                    size={FIELD_INLINE_ACTION_SIZE_PX}
                                    accessibilityLabel={t(revealed ? 'settingsAccount.nativePassword.hidePassword' : 'settingsAccount.nativePassword.showPassword')}
                                    disabled={challenge.busy}
                                    onPress={() => setRevealed(value => !value)}
                                />
                            )}
                        />
                        <RoundButton
                            testID="pdf-viewer-password-action"
                            size="normal"
                            title={t(challenge.busy ? 'files.viewer.pdfUnlocking' : 'files.viewer.pdfUnlock')}
                            loading={challenge.busy}
                            disabled={challenge.busy || password === ''}
                            onPress={submit}
                        />
                    </Shaker>
                )}
                learnMore={onOpenInDefaultApp ? { label: fileOpenActionLabel(), onPress: onOpenInDefaultApp } : undefined}
            />
        </KeyboardAwareScreen>
    );
}

const styles = StyleSheet.create(theme => ({
    overlay: {
        ...StyleSheet.absoluteFillObject,
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.inset,
    },
    controls: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
    },
    field: {
        flex: 1,
        minWidth: 0,
    },
}));
