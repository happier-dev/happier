import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useSurfaceStateSize } from '@/components/ui/surfaces';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { SessionStartPreview } from './resolveSessionStartPreview';

type Fact = Readonly<{ label: string; value: string }>;

/** Where a start that hasn't happened yet will run. */
export function describeStartComputer(runsOn: SessionStartPreview['runsOn']): Fact {
    const label = t('session.collaboration.discussion.controls.startRunsOn');
    if (runsOn.kind === 'noComputerFound') return { label, value: t('session.collaboration.discussion.controls.startNoComputer') };
    return { label, value: runsOn.computerName ? t('session.collaboration.discussion.controls.startAsYourSessions', { computer: runsOn.computerName })
        : t('session.collaboration.discussion.controls.startDecidedLater') };
}

/** "Paid by" only where the payer is known (a Team's key); otherwise what the start runs through. */
export function describeStartAccount(account: NonNullable<SessionStartPreview['account']>): Fact {
    const through = (value: string | null): Fact => ({ label: t('connectedServices.authChip.popoverTitle'),
        value: value ?? t('common.unavailable') });
    switch (account.kind) {
        case 'teamKey': return account.teamName && account.keyName ? { label: t('session.collaboration.discussion.controls.startPaidBy'),
            value: t('session.collaboration.discussion.controls.startTeamKey', { team: account.teamName, key: account.keyName }) } : through(null);
        case 'ownSignIn': return through(account.computerName
            ? t('session.collaboration.discussion.controls.startOwnSignIn', { agent: account.agentName, computer: account.computerName }) : null);
        case 'accountGroup': return through(account.groupName && t('session.collaboration.discussion.controls.startAccountGroup', { name: account.groupName }));
        case 'connectedAccount': return through(account.accountName);
        case 'providerConnection': return through(account.connectionName);
        case 'unavailable': return through(null);
        case 'decidedAtStart': return through(t('session.collaboration.discussion.controls.startDecidedLater'));
    }
}

/** One quiet label and what it says; on a phone the label stands above. */
export function SessionStartFact(props: Readonly<{ label: string; children: React.ReactNode; testID?: string }>) {
    const phone = useSurfaceStateSize() === 'phone';
    return <View testID={props.testID} style={phone ? styles.stacked : styles.fact}>
        <Text variant="meta" style={[styles.label, phone ? null : styles.labelColumn]}>{props.label}</Text>
        <View style={phone ? null : styles.value}>{props.children}</View>
    </View>;
}

/** Where agents that haven't started will run and through whose account, one line per different answer. */
export function SessionStartFacts(props: Readonly<{
    runsOn: readonly Readonly<{ value: SessionStartPreview['runsOn']; memberNames: readonly string[] }>[];
    account: readonly Readonly<{ value: NonNullable<SessionStartPreview['account']>; memberNames: readonly string[] }>[];
    onChooseComputer?: () => void;
    testID?: string;
}>) {
    const lines = [
        ...props.runsOn.map(({ value, memberNames }) => ({ ...describeStartComputer(value), memberNames, missing: value.kind === 'noComputerFound' })),
        ...props.account.map(({ value, memberNames }) => ({ ...describeStartAccount(value), memberNames, missing: false })),
    ];
    const labels = [...new Set(lines.map(line => line.label))];
    return <>{labels.map(label => <SessionStartFact key={label} label={label}>
        {lines.filter(line => line.label === label).map(line => <View key={`${line.value}:${line.memberNames.join()}`} style={styles.line}>
            <Text variant="meta">{joinHappierFacts(line.value, line.memberNames.join(', '))}</Text>
            {line.missing && props.onChooseComputer ? <TextLinkButton testID={props.testID && `${props.testID}.choose-computer`} size="meta"
                label={t('session.collaboration.discussion.controls.startChooseComputer')} onPress={props.onChooseComputer} /> : null}
        </View>)}
    </SessionStartFact>)}</>;
}

const styles = StyleSheet.create(theme => ({
    fact: { flexDirection: 'row', gap: theme.space.s12 },
    stacked: { gap: theme.space.s4 },
    label: { color: theme.colors.text.secondary },
    labelColumn: { width: 98 },
    value: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
}));
