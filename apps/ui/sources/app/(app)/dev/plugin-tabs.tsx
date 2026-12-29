import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PluginUiHostApi, RenderContext, ResourceContent, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { TriageReadSourceSessionLinksResultV1 } from '@happier-dev/triage-protocol/v1';
import { createBundledPluginFixtureHostApi, useBundledPluginSurfaceModule } from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import {
    PaneHeaderSlotProvider,
    PaneHeaderSlotScope,
    usePaneHeaderSlotBinding,
    usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { createPluginSurfaceContext, usePluginSurfaceEnvironment } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { createMountedPluginUiPresentationHost } from '@/components/plugins/surfaces/mountedPluginUiPresentationHost';
import { projectPluginUiHostPalette } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';

/**
 * Plugin tabs round 2 fixture page (lab `plugin-tabs`): the real Channels "External conversations" and Triage
 * "PRs & Issues" session-tab surfaces, mounted through the host's plugin presentation (pane header slot, state size
 * `pane`, disclosure motion, avatar) in a 340 pt pane beside a blank page, fed deterministic fixture Resources. It is
 * the live half of the side-by-side pairs in `.happier/qa/fidelity/plugin-tabs-r2/`.
 *
 * `?tab=channels|triage&state=populated|empty|loading|failed` (expanded rows are opened by pressing them)
 */

const SESSION_ID = 'session-fixture-1';
const NOW = Date.now();

function json(value: unknown): ResourceContent {
    return {
        contentType: 'application/json',
        digest: `sha256:${'a'.repeat(64)}`,
        bytes: new TextEncoder().encode(JSON.stringify(value)),
    };
}

const binding = (overrides: Readonly<Record<string, unknown>>) => ({
    revision: 3,
    connectionId: 'connection-telegram',
    target: { kind: 'session', summary: SESSION_ID },
    inputMode: 'addressedMessages',
    deliveryMode: 'repliesOnly',
    approval: { kind: 'off' },
    enabled: true,
    deletionState: 'none',
    ...overrides,
});

const CHANNELS_CONVERSATIONS = {
    bindings: [
        binding({ bindingId: 'b-dm', endpoint: { audience: 'direct', label: 'Leeroy Brun' }, inputMode: 'allAllowedMessages', deliveryMode: 'mirrorSession' }),
        binding({ bindingId: 'b-dev', connectionId: 'connection-discord', endpoint: { audience: 'shared', label: 'happier-dev' } }),
        binding({ bindingId: 'b-gh', connectionId: 'connection-github', endpoint: { audience: 'shared', label: '#2493 Retry relay handshake on 503' }, inputMode: 'directMentionsOnly', deliveryMode: 'finalResult' }),
        binding({ bindingId: 'b-ops', endpoint: { audience: 'shared', label: 'Ops on-call' }, inputMode: 'directMentionsOnly', deliveryMode: 'finalResult', enabled: false }),
    ],
    attention: [
        { bindingId: 'b-dm', reason: 'transcriptHistoryGap', bindingRevision: 3, frontierRevision: 2 },
        { bindingId: 'b-ops', reason: 'bindingDisabled' },
    ],
    lastDeliveries: [
        { bindingId: 'b-dev', atMs: NOW - 47 * 60_000, outcome: 'delivered' },
        { bindingId: 'b-gh', atMs: NOW - 26 * 3_600_000, outcome: 'delivered' },
    ],
};

const connection = (connectionId: string, providerPluginId: string, label: string) => ({
    connectionId,
    revision: 1,
    authorityEpoch: 1,
    providerPluginId,
    selectedMachineId: 'machine-1',
    selectedTransport: 'checkpointedPull',
    integrationPrincipalLabel: label,
    enabled: true,
    deletionState: 'none',
    attention: {
        historyGap: null,
        pollFailure: null,
        bestEffortBeforeDurableAdmission: false,
        oldTransportStopUnconfirmed: false,
        acceptedPossibleLoss: false,
        outwardDelivery: { retryDue: false, notDelivered: false, partial: false, outcomeUnknown: false },
    },
});

const CHANNELS_CONNECTIONS = {
    connections: [
        connection('connection-telegram', 'happier.channel-telegram', '@happier_ops_bot'),
        connection('connection-discord', 'happier.channel-discord', 'Happier Labs'),
        connection('connection-github', 'happier.scm-github', 'happier-dev app'),
    ],
};

type FixtureState = 'populated' | 'empty' | 'loading' | 'failed';

function readState(value: unknown): FixtureState {
    return value === 'empty' || value === 'loading' || value === 'failed' ? value : 'populated';
}

const githubSource = { pluginId: 'happier.scm-github', localId: 'github' };
const fixtureRepository = 'happier-dev/happier';
const triageLinks: TriageReadSourceSessionLinksResultV1 = {
    kind: 'complete',
    links: [
        { kindId: 'pull-request', entryId: '2502', linkedAtMs: NOW - 12 * 60_000 },
        { kindId: 'pull-request', entryId: '2481', linkedAtMs: NOW - 2 * 3_600_000 },
        { kindId: 'issue', entryId: '2471', linkedAtMs: NOW - 3_600_000 },
    ].map(({ kindId, entryId, linkedAtMs }) => ({
        entryRef: { source: githubSource, kindId, entryId, collisionScope: fixtureRepository },
        sessionId: SESSION_ID,
        linkedAtMs,
        displayPath: `${fixtureRepository}#${entryId}`,
    })),
    lanes: [{
        source: githubSource, sourceInstanceId: '8e2a840c-9c88-4aeb-97d9-053a64ad4c50', displayLabel: 'GitHub',
        kindIds: ['pull-request', 'issue'], health: { kind: 'complete' },
    }],
};

export function createFixtureHostApi(context: SurfaceContext, state: FixtureState): PluginUiHostApi {
    const never = new Promise<never>(() => undefined);
    return createBundledPluginFixtureHostApi(context, {
        readResource: async localId => {
            if (state === 'loading') return await never;
            if (localId === 'session-conversations-v1') {
                return json(state === 'empty' ? { bindings: [] } : CHANNELS_CONVERSATIONS);
            }
            if (localId === 'connections-v1') return json(CHANNELS_CONNECTIONS);
            if (localId === 'session-links-v1') {
                if (state === 'failed') throw new Error('Fixture session links unavailable');
                return json(state === 'empty' ? { ...triageLinks, links: [] } : triageLinks);
            }
            throw new Error(`No fixture Resource ${localId}`);
        },
        executeAction: async () => {
            await new Promise(resolve => setTimeout(resolve, 900));
            return {};
        },
    }, 'plugin tabs');
}

function FixturePane(props: Readonly<{ tab: 'channels' | 'triage'; state: FixtureState; title: string }>) {
    const published = usePublishedPaneHeaderContent(props.tab);
    return (
        <View style={styles.pane}>
            <PaneHeader testID="plugin-tabs-fixture-header" title={props.title} line={published?.line ?? null} actions={published?.action} />
            <PaneHeaderSlotScope slotKey={props.tab}>
                <SurfaceStateSizeProvider size="pane">
                    <FixtureSurface tab={props.tab} state={props.state} />
                </SurfaceStateSizeProvider>
            </PaneHeaderSlotScope>
        </View>
    );
}

function FixtureSurface(props: Readonly<{ tab: 'channels' | 'triage'; state: FixtureState }>) {
    const { theme } = useUnistyles();
    const environment = usePluginSurfaceEnvironment(resolveLocalServicePreviewPlatform());
    const paneHeader = usePaneHeaderSlotBinding();
    const pluginId = props.tab === 'channels' ? 'happier.channels' : 'happier.triage';
    const artifactId = props.tab === 'channels' ? 'channels-app-native' : 'triage-session-entries-native';
    const module = useBundledPluginSurfaceModule(pluginId, artifactId);
    const context = React.useMemo(() => createPluginSurfaceContext({
        mount: {
            kind: 'destination',
            destination: props.tab === 'channels'
                ? { pluginId: 'happier.channels', localId: 'session-conversations' }
                : { pluginId: 'happier.triage', localId: 'session-linked-entries' },
            container: 'rightSidebarTab',
        },
        target: { kind: 'session', sessionId: SESSION_ID },
        // A fixture mount: no Account is read, so the disclosure is a fixed fact rather than a resolved one.
        accountEncryptionMode: 'plain',
        environment,
        translations: {},
        targetedContributions: {
            target: {
                pluginId: props.tab === 'channels' ? 'happier.channels' : 'happier.triage',
                occurrenceId: 'dev-plugin-tabs-fixture',
                sourceCustody: { kind: 'development', registeredRootId: 'dev-plugin-tabs-fixture' },
            },
            points: [],
        },
    } as Parameters<typeof createPluginSurfaceContext>[0]), [environment, props.tab]);
    const presentationHost = React.useMemo(() => createMountedPluginUiPresentationHost(
        { displayName: props.tab === 'channels' ? 'Channels' : 'PRs & Issues' },
        {
            palette: projectPluginUiHostPalette(theme),
            stateSize: 'pane',
            ...(paneHeader === null ? {} : { paneHeader }),
        },
    ), [paneHeader, props.tab, theme]);
    return React.useMemo(() => {
        const renderContext = Object.freeze({
            plugin: Object.freeze({ id: props.tab === 'channels' ? 'happier.channels' : 'happier.triage', version: '0.0.0' }),
            surface: context,
            hostApi: createFixtureHostApi(context, props.state),
            signal: new AbortController().signal,
        }) satisfies RenderContext;
        const entry = module?.renderSurface(renderContext);
        return entry
            ? React.cloneElement(entry as React.ReactElement<Record<string, unknown>>, {
                presentationHost,
            })
            : null;
    }, [context, module, presentationHost, props.state, props.tab]);
}

export default function PluginTabsFixtureScreen() {
    const params = useLocalSearchParams<{ tab?: string; state?: string }>();
    const tab = params.tab === 'triage' ? 'triage' : 'channels';
    const state = readState(params.state);
    return (
        <ScrollView contentContainerStyle={styles.page} testID="plugin-tabs-fixture">
            <PaneHeaderSlotProvider>
                <FixturePane tab={tab} state={state} title={tab === 'channels' ? 'External conversations' : 'PRs & Issues'} />
            </PaneHeaderSlotProvider>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: {
        flexGrow: 1,
        alignItems: 'flex-end',
        backgroundColor: theme.colors.surface.inset,
    },
    pane: {
        width: 340,
        minHeight: 780,
        backgroundColor: theme.colors.surface.base,
        borderLeftWidth: 1,
        borderLeftColor: theme.colors.border.default,
    },
}));
