import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { AuthProvider } from '@/auth/providers/types';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

/** What this Home offers the Account as a further way to sign in. */
export type AnotherSignInWays = Readonly<{
    password: boolean;
    providers: readonly AuthProvider[];
    /** Turning encryption on would replace the certificate with a recovery key: not a further way, so never in the sheet. */
    recoveryKeyInstead: boolean;
}>;

type SheetProps = Readonly<{
    ways: AnotherSignInWays;
    onPassword: () => void;
    onProvider: (provider: AuthProvider) => void;
}>;

const PASSWORD = 'email_password';

/** "Add another way to sign in" (lab as5): the ways this Home offers, one of them chosen. */
export function showAnotherSignInWay(props: SheetProps): void {
    Modal.show({
        component: AnotherSignInWaySheet,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { width: 460 }, testID: 'another-sign-in-way' },
        props,
    });
}

function AnotherSignInWaySheet({ ways, onPassword, onProvider, setChrome, onClose }: SheetProps & CustomModalInjectedProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const [picked, pick] = React.useState<string>(ways.password ? PASSWORD : ways.providers[0]?.id ?? PASSWORD);
    const provider = ways.providers.find(row => row.id === picked);
    React.useEffect(() => {
        setChrome?.({
            kind: 'card', header: 'question',
            title: t('settingsAccount.certificateAnotherWayTitle'),
            subtitle: t('settingsAccount.certificateAnotherWayBody'),
            footer: (
                <ModalCardFooterActions note={null} cancel={{ onPress: onClose }}>
                    <RoundButton
                        testID="another-sign-in-way-continue"
                        title={provider
                            ? t('welcome.signUpWithProvider', { provider: provider.displayName ?? provider.id })
                            : t('common.continue')}
                        onPress={() => {
                            onClose();
                            if (provider) onProvider(provider);
                            else onPassword();
                        }}
                    />
                </ModalCardFooterActions>
            ),
        });
    }, [onClose, onPassword, onProvider, provider, setChrome]);
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <HappierRadioChoiceList<string>
                presentation="rows"
                theme={pluginTheme}
                testIDPrefix="another-sign-in-way"
                accessibilityLabel={t('settingsAccount.certificateAnotherWayTitle')}
                value={picked}
                onChange={pick}
                options={[
                    ...(ways.password ? [{ id: PASSWORD, title: t('settingsAccount.nativePassword.securitySectionTitle') }] : []),
                    ...ways.providers.map(row => ({
                        id: row.id,
                        title: row.displayName ?? row.id,
                        description: t('settingsAccount.certificateAnotherWayProvider', { provider: row.displayName ?? row.id }),
                    })),
                ]}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
}));
