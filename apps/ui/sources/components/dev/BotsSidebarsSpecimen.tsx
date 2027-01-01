import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { ScopedTheme, StyleSheet } from 'react-native-unistyles';
import { HappierAutomationsSection } from '@happier-dev/plugin-ui/presentation';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } from '@/components/appShell/panes/paneHeaderSlot';
import { SessionCapabilitiesContent } from '@/components/sessions/capabilities/SessionCapabilitiesContent';
import type { SessionCapabilitiesModel, SessionCapabilityRowModel } from '@/components/sessions/capabilities/sessionCapabilitiesModel';
import { SessionAutomationsPaneContent } from '@/components/sessions/panes/SessionAutomationsPane';
import { confirmBotPause, confirmBotPauseBatch, type BotPauseGroup, type BotPauseNames } from '@/components/sessions/work/useBotPause';
import { WaysToHelpRow } from '@/components/sessions/ways/WaysToHelpRow';
import { SessionConnectionAccountsContent } from '@/components/sessions/panes/SessionConnectionAccounts';
import { SessionConnectionsHeader, SessionConnectionsPaneContent } from '@/components/sessions/panes/SessionConnectionsPane';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { SUBJECT_TRIGGERS_SECTION_BINDINGS } from '@/components/workflows/triggers/SubjectTriggersSection';
import { TriggerRow, type TriggerRowOutcome } from '@/components/workflows/triggers/TriggerRow';
import { t } from '@/text';

const noop = () => {};
const ROW_MENU = [{ id: 'edit', title: 'Edit trigger', icon: 'pencil-simple' as const, onPress: noop }];
const OPEN_RUN = { label: 'Open run', onPress: noop, testID: 'bots-sidebars.open-run' };
const AUTOMATION_ROWS: readonly Readonly<{
    title: string; qualifier: string; glyph: IconName; outcome?: TriggerRowOutcome; failed?: boolean; off?: boolean;
}>[] = [
    { title: 'Check on Apple review', qualifier: 'Today 14:00 · reopens App Store review for rc.2', glyph: 'calendar' },
    { title: 'Release readiness', qualifier: 'Fridays 16:00 · Next run: Fri 16:00', glyph: 'calendar',
        outcome: { text: 'Ran Fri 16:02', tone: 'neutral' } },
    { title: 'When a release branch is cut', qualifier: 'GitHub · happier-dev/happier', glyph: 'lightning',
        outcome: { text: 'Ran Tue 11:20', tone: 'neutral' } },
    { title: 'Nightly smoke test', qualifier: 'Every day 02:00 · Next run: in 13 h', glyph: 'calendar', failed: true,
        outcome: { text: 'Failed 9h ago · Pixel 8 was offline', tone: 'danger' } },
    { title: 'Tidy the changelog weekly', qualifier: 'Suggested by the Release captain template', glyph: 'sparkle', off: true },
];

/** What Pause says first (`?pause=`): press the pane's pause switch to open it. */
const PAUSES: Readonly<Record<string, BotPauseNames>> = {
    several: { stops: ['Check on Apple review', 'Release readiness', 'When a release branch is cut', 'Nightly smoke test'],
        goesOn: [], alreadyOff: [], alreadyHeld: [] },
    running: { stops: ['Release readiness'], goesOn: ['Nightly smoke test'], alreadyOff: [], alreadyHeld: [] },
    off: { stops: ['Release readiness', 'Nightly smoke test'], goesOn: ['Check on Apple review'],
        alreadyOff: ['Tidy the changelog weekly'], alreadyHeld: ['Rewrite the release notes'] },
    unread: { stops: ['Release readiness', 'Nightly smoke test'], goesOn: null, alreadyOff: ['Tidy the changelog weekly'], alreadyHeld: [] },
};

/** `?pause=all`: what Pause all on the Runs page says first, for a Bot that works, one with nothing to stop and one partly unread. */
const PAUSE_ALL: readonly BotPauseGroup[] = [
    { sessionId: 'captain', name: 'Release captain', preview: PAUSES.off! },
    { sessionId: 'reader', name: 'Issue reader', preview: { stops: [], goesOn: [], alreadyOff: [], alreadyHeld: [] } },
    { sessionId: 'keeper', name: 'Docs keeper', preview: { stops: ['Check the links', 'Weekly tidy'], goesOn: null, alreadyOff: [], alreadyHeld: [] } },
];

/** The live pane's composition: the shared automations section through the host's own bindings and rows. */
function AutomationsSpecimen() {
    const params = useLocalSearchParams<{ pause?: string }>();
    const [paused, setPaused] = React.useState(false);
    const changePause = async (next: boolean) => {
        const ask = () => params.pause === 'all'
            ? confirmBotPauseBatch({ groups: PAUSE_ALL, confirmText: t('workflows.destination.now.botsPauseAll'), signal: new AbortController().signal })
            : confirmBotPause('Release captain', PAUSES[params.pause ?? ''] ?? PAUSES.several!);
        if (!next || await ask()) setPaused(next);
    };
    const [suggestions, setSuggestions] = React.useState(false);
    return <SessionAutomationsPaneContent summary={{ enabledCount: 4, failedCount: 1 }}
        bot={{ title: 'Release captain', waysToHelp: <WaysToHelpRow onChoose={noop} />, pause: { value: paused, change: changePause }, suggestions: { value: suggestions, change: setSuggestions } }}>
        <HappierAutomationsSection bindings={SUBJECT_TRIGGERS_SECTION_BINDINGS} page
            title={t('workflows.triggers.section.title')} description={t('workflows.triggers.section.info')}
            controls={{ automateLabel: t('workflows.triggers.section.automate'), linkLabel: t('workflows.triggers.section.link'),
                link: null, addAnchor: noop, linkAnchor: noop, onAutomate: noop }}
            rows={AUTOMATION_ROWS.map(row => <TriggerRow key={row.title} testID={row.title} title={row.title}
                qualifier={row.qualifier} enabled={!row.off} glyph={row.glyph} onToggle={noop} onPress={noop}
                menuActions={ROW_MENU} outcome={row.outcome ?? null} {...(row.failed ? { outcomeAction: OPEN_RUN } : {})} />)}
            also={{ title: t('workflows.triggers.section.alsoRunsHere'), rows: <Item title="Weekly status digest"
                subtitle="Workflow · writes its summary here · Mondays 09:00" icon={<Icon name="tree-structure" />} onPress={noop} /> }} />
    </SessionAutomationsPaneContent>;
}

const MCP_SERVERS = [
    ['App Store Connect', 12], ['Sentry', 6], ['GitHub', 31], ['Linear', 18],
] as const;

function ConnectionsSpecimen() {
    const [enabled, setEnabled] = React.useState<ReadonlySet<string>>(() => new Set(['App Store Connect', 'Sentry', 'GitHub']));
    const mcpRows = MCP_SERVERS.map(([title, toolCount]): SessionCapabilityRowModel => ({
        key: title, id: title, title, kind: 'mcp_server', mark: { mcpServerId: title },
        line2: { kind: 'cost', cost: { toolCount } }, scope: '', dimmed: !enabled.has(title), readOnlyReason: null,
        action: enabled.has(title) ? { kind: 'remove' } : { kind: 'turn_on', state: 'on' },
    }));
    const model: SessionCapabilitiesModel = {
        counts: { skills: 0, mcp: enabled.size }, chipLabel: '', attention: false,
        groups: [{ kind: 'mcp', title: 'MCP servers', trailing: '', rows: mcpRows, nativeRow: null }],
        addItems: [], applyNotice: null, pendingNote: null, costLine: '', costKnown: true, state: 'ready',
    };
    return <>
        <SessionConnectionsHeader conversations={[{ text: '1 needs you', attention: true }, '3 conversations']} mcpCount={enabled.size} />
        <SessionConnectionsPaneContent linkAction={<SectionActionButton icon="plus" title="Link" onPress={noop} />}
            conversations={<>
                <View style={styles.attention}>
                    <Text variant="meta" style={styles.meta}>#releases · @mara · 10:31</Text>
                    <Text variant="body" style={styles.body}>“Is rc.2 going out today, or should I hold the announcement?”</Text>
                    <Text variant="meta" style={styles.failure}>Claude usage limit reached. Nothing was posted to Slack.</Text>
                    <View style={styles.actions}>
                        <TextLinkButton label="Resume" onPress={noop} />
                        <TextLinkButton label="Answer myself" onPress={noop} />
                        <TextLinkButton label="Show in chat" onPress={noop} />
                    </View>
                </View>
                <Item title="#releases" subtitle="Slack · Happier bot · Mara, Lee and Sam may ask · replies only" icon={<Icon name="chat-circle-dots" />} />
                <Item title="Release DM" subtitle="Telegram · @happier_release_bot · Only you · mirrors this session" icon={<Icon name="paper-plane-tilt" />} />
                <Item title="#ship-room" subtitle="Discord · Paused by you · Mon" icon={<Icon name="chat-circle-dots" />}
                    rightElement={<TextLinkButton label="Resume" onPress={noop} />} />
            </>}
            mcp={<SessionCapabilitiesContent kind="mcp" presentation="connections" model={model}
                renderMark={() => <Icon name="wrench" />} testID="session-mcp"
                onChange={async ({ id, state }) => setEnabled(current => {
                    const next = new Set(current);
                    if (state === 'off') next.delete(id);
                    else next.add(id);
                    return next;
                })} />}
            accounts={<SessionConnectionAccountsContent accounts={[
                { key: 'github', title: 'GitHub', qualifier: 'release-bot', subtitle: 'Sign-in expired', attention: true,
                    service: { pluginId: 'happier.scm.forge.github', localId: 'github' }, onSignIn: noop },
                { key: 'claude', title: 'Claude', qualifier: 'Max', subtitle: 'Runs this session · 38% of the 5-hour window',
                    service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, onOpen: noop },
                { key: 'app-store', title: 'App Store Connect', qualifier: 'API key', subtitle: 'Happier team', onOpen: noop },
            ]} />} />
    </>;
}

function SpecimenHeader(props: Readonly<{ pane: 'automations' | 'connections' }>) {
    const header = usePublishedPaneHeaderContent(props.pane);
    return <PaneHeader title={props.pane === 'automations' ? 'Automations' : 'Connections'} line={header?.line ?? undefined} />;
}

export default function BotsSidebarsSpecimen() {
    const params = useLocalSearchParams<{ pane?: string; theme?: string }>();
    const pane = params.pane === 'connections' ? 'connections' : 'automations';
    return <ScopedTheme name={params.theme === 'dark' ? 'dark' : 'light'}>
        <View style={styles.stage} testID="bots-sidebars-specimen">
            <View style={styles.pane}>
                <PaneHeaderSlotProvider>
                    <PaneHeaderSlotScope slotKey={pane}>
                        <SpecimenHeader pane={pane} />
                        {/* The body providers `SessionRightPanel` sets under its pane header. */}
                        <SurfaceStateSizeProvider size="pane"><SidePaneBodyProvider>
                            {pane === 'automations' ? <AutomationsSpecimen /> : <ConnectionsSpecimen />}
                        </SidePaneBodyProvider></SurfaceStateSizeProvider>
                    </PaneHeaderSlotScope>
                </PaneHeaderSlotProvider>
            </View>
        </View>
    </ScopedTheme>;
}

const styles = StyleSheet.create(theme => ({
    stage: { flex: 1, alignItems: 'flex-end', backgroundColor: theme.colors.surface.base },
    pane: { flex: 1, width: '100%', maxWidth: 440, backgroundColor: theme.colors.surface.base },
    attention: { padding: theme.space.s12, gap: theme.space.s6 },
    // Their own inks, so the card reads in the scoped dark theme too (`Text`'s default ink follows the app theme).
    meta: { color: theme.colors.text.secondary },
    body: { color: theme.colors.text.primary },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    failure: { color: theme.colors.state.danger.textForeground },
}));
