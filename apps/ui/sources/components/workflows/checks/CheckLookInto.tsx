import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Icon } from '@/components/ui/icons/Icon';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { WorkflowAccountLifetimeProvider } from '@/components/workflows/workflowAccountScope';
import { t } from '@/text';

/** The Agent's card brings the Workflow editor with it, so it loads with the first check that asks an Agent. */
const CheckLookAgent = retryableLazy(async () => ({ default: (await import('./CheckLookAgent')).CheckLookAgent }));

/** What follows a crossing. Both begin with the message; only an Agent uses AI. */
export function CheckThenChoice(props: Readonly<{ look: boolean; phone: boolean; onChange: (look: boolean) => void }>) {
    return <SelectionTiles value={props.look ? 'look' : 'tell'} onChange={id => { if (id !== null) props.onChange(id === 'look'); }}
        options={[{ id: 'tell', title: t('viewChecks.tellMe'), icon: 'bell' }, { id: 'look', title: t('viewChecks.lookInto'), icon: 'magnifying-glass' }]}
        accessibilityLabel={t('viewChecks.then')} testIdPrefix="view-check.then" selectionMark="outline" density="compact" glyphPlacement={props.phone ? 'beside' : 'above'} tileGap="tight"
        minimumColumns={2} minimumTileWidth={96} />;
}

/** What comes when, the Agent that looks into it, and the computer it needs. */
export function CheckLooksInto(props: React.ComponentProps<typeof CheckLookAgent> & Readonly<{
    computer: string;
    /** An encrypted Account's Home writes a notice without the check's name, so what was found stands with the check. */
    apart: boolean;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { computer, apart, ...agent } = props;
    return <>
        <Text variant="meta" style={styles.quiet}>{t(apart ? 'viewChecks.lookOrderApart' : 'viewChecks.lookOrder')}</Text>
        <React.Suspense fallback={<View style={styles.room}><SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /></View>}>
            {/* The check's own Home answers which Agents and workspaces there are. */}
            <WorkflowAccountLifetimeProvider value={agent.lifetime}><CheckLookAgent {...agent} /></WorkflowAccountLifetimeProvider>
        </React.Suspense>
        <View style={styles.line}>
            <Icon name="desktop" size={14} color={theme.colors.text.secondary} />
            <Text testID="view-check.look.computer" variant="meta" style={[styles.quiet, styles.words]}>{t('viewChecks.startsWhenOn', { computer })}</Text>
        </View>
    </>;
}

const stylesheet = StyleSheet.create(theme => ({
    room: { minHeight: 200 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    words: { flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
}));
