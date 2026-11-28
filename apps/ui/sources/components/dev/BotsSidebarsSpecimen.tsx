import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { ScopedTheme, StyleSheet } from 'react-native-unistyles';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } from '@/components/appShell/panes/paneHeaderSlot';
import { SessionCapabilitiesContent } from '@/components/sessions/capabilities/SessionCapabilitiesContent';
import type { SessionCapabilitiesModel, SessionCapabilityRowModel } from '@/components/sessions/capabilities/sessionCapabilitiesModel';
import { SessionAutomationsPaneContent } from '@/components/sessions/panes/SessionAutomationsPane';
import { SessionConnectionAccountsContent } from '@/components/sessions/panes/SessionConnectionAccounts';
import { SessionConnectionsHeader, SessionConnectionsPaneContent } from '@/components/sessions/panes/SessionConnectionsPane';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { TriggerRow } from '@/components/workflows/triggers/TriggerRow';

const noop = () => {};
const rows = [
    { title: 'Check on Apple review', qualifier: 'Today 14:00 · reopens App Store review for rc.2' },
    { title: 'Release readiness', qualifier: 'Fridays 16:00 · Next run: Fri 16:00' },
    { title: 'When a release branch is cut', qualifier: 'GitHub · happier-dev/happier' },
    { title: 'Nightly smoke test', qualifier: 'Every day 02:00 · Next run: in 13 h', failed: true },
    { title: 'Tidy the changelog weekly', qualifier: 'Suggested by the Release captain template', off: true },
];

function AutomationsSpecimen() {
    const [paused, setPaused] = React.useState(false);
    const [suggestions, setSuggestions] = React.useState(false);
    return <SessionAutomationsPaneContent summary={{ enabledCount: 4, failedCount: 1 }}
        bot={{ title: 'Release captain', pause: { value: paused, change: setPaused }, suggestions: { value: suggestions, change: setSuggestions } }}>
        <ItemGroup title="Automations" description="What starts from this session, and what writes into it."
            action={<SectionActionButton icon="plus" title="Automate…" onPress={noop} />}>
            {rows.map(row => <React.Fragment key={row.title}>
                <TriggerRow testID={row.title} title={row.title} qualifier={row.qualifier}
                    enabled={!row.off} glyph={row.failed ? 'warning' : 'calendar'} onToggle={noop} onPress={noop}
                    outcome={row.failed ? { text: 'Failed 9h ago · Pixel 8 was offline', tone: 'danger' } : undefined} />
                {row.failed ? <TextLinkButton label="Open run" onPress={noop} /> : null}
            </React.Fragment>)}
        </ItemGroup>
        <ItemGroup title="Also runs here">
            <Item title="Weekly status digest" subtitle="Workflow · writes its summary here · Mondays 09:00" icon={<Icon name="tree-structure" />} />
        </ItemGroup>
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
                    <Text variant="meta">#releases · @mara · 10:31</Text>
                    <Text variant="body">“Is rc.2 going out today, or should I hold the announcement?”</Text>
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
                { key: 'github', title: 'GitHub', subtitle: 'release-bot · Sign-in expired', onSignIn: noop },
                { key: 'claude', title: 'Claude', subtitle: 'Max · Runs this session · 38% of the 5-hour window', onOpen: noop },
                { key: 'app-store', title: 'App Store Connect', subtitle: 'API key · Happier team', onOpen: noop },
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
                        {pane === 'automations' ? <AutomationsSpecimen /> : <ConnectionsSpecimen />}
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
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    failure: { color: theme.colors.state.danger.textForeground },
}));
