import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { HostedDeliveryCredential } from '@/components/workflows/triggers/HostedDataViewScheduleFields';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { sayWithComputer } from './checkFormat';
import type { useCheckEdit } from './useCheckEdit';

/** The token the Home writes to the chosen Telegram chat with. Until there is one, a computer can take over instead. */
export function CheckHomeSecret({ lifetime, channel, instead }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    channel: NonNullable<ReturnType<typeof useCheckEdit>['homeChannel']>;
    /** The computer that can look and send; null where none can take over. */
    instead: Readonly<{ computer: string; onChoose: () => void }> | null;
}>) {
    return <>
        <HostedDeliveryCredential testID="view-check.secret" lifetime={lifetime} value={channel.credential} onChange={channel.onCredentialChange} />
        {instead && channel.credential === null ? <CheckComputerCanSend {...instead} /> : null}
    </>;
}

export function CheckComputerCanSend({ computer, onChoose }: Readonly<{ computer: string; onChoose: () => void }>) {
    const styles = stylesheet;
    return <View style={styles.instead}>
        <Text testID="view-check.computer-can-send" variant="meta" style={styles.quiet}>{sayWithComputer(computer, name => t('viewChecks.computerCanSend', { computer: name }))}</Text>
        <TextLinkButton testID="view-check.secret.instead" size="body" label={sayWithComputer(computer, name => t('viewChecks.letComputerLook', { computer: name }))} onPress={onChoose} />
    </View>;
}

/** Said where the places are chosen: with these, a computer looks and sends instead of the Home, or only sends to `places` while the Home goes on looking. */
export function CheckComputerSends({ computer, places }: Readonly<{ computer: string; places?: string }>) {
    return <Text testID="view-check.computer-sends" variant="meta" accessibilityLiveRegion="polite" style={stylesheet.quiet}>{sayWithComputer(computer, name => places === undefined ? t('viewChecks.computerSends', { computer: name }) : t('viewChecks.computerAlsoSends', { computer: name, places }))}</Text>;
}

const stylesheet = StyleSheet.create(theme => ({
    instead: { gap: theme.space.s8, alignItems: 'flex-start' },
    quiet: { color: theme.colors.text.secondary },
}));
