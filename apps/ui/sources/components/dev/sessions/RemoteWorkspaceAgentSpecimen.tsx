import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { SessionIsolationOutcomeLine } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { formatSessionPlaceChipLabel, SessionPlaceChipView } from '@/components/sessions/shell/view/SessionHeaderSandboxChip';
import type { RemoteWorkspaceOutcomeProps } from '@/components/sessions/new/placement/remoteWorkspacePlacementPresentation';
import { describeAgentPlaceRefusal, resolveSessionTargetPlace } from '@/components/sessions/new/placement/sessionTargetPlace';
import { proposeMachineIsolationOutcome } from '@/sync/domains/machines/machineIsolationPolicy';
import { describeSessionIsolationOutcome } from '@/components/sessions/new/placement/sessionIsolationOutcome';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';

export type RemoteWorkspaceAgentSpecimenScene =
    | 'workspace' | 'controller' | 'ssh' | 'offline' | 'refusal' | 'long' | 'unavailable' | 'chip' | 'copy-sandbox' | 'copy-shared' | 'copy-new' | 'copy-existing';

const noop = () => {};
const noSuggestions = async () => [];
const noKinds = [] as const;
const UNSET = { status: 'ready', source: 'default', metadataVersion: 1, policy: { configuredSandboxes: {}, workKinds: {
    sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } } as const;
const SANDBOX = {
    ...UNSET, source: 'stored', policy: {
        configuredSandboxes: {
            node: { provisioner: { pluginId: 'happier.machine.docker-sandboxes', localId: 'docker-sandboxes' }, presetId: 'node-22' },
        },
        workKinds: { ...UNSET.policy.workKinds, sessions: { kind: 'sandbox', configuredSandboxId: 'node', lifecycle: 'fresh' } },
    },
} as const;
const CODER: Omit<RemoteWorkspaceOutcomeProps, 'agent' | 'onSelectAgent'> = {
    workspaceName: 'api-dev', controllerName: 'nl3', rootPath: '/home/coder/api', providerTitle: 'Coder',
    providerPluginId: 'happier.machine.coder', isSsh: false, providerGlyph: 'terminal', placement: 'in_place', copyOptionId: null,
};
const EXISTING_COPY = { kind: 'copy', retainedCopy: { folder: '/home/dev/copies/api', revision: null, localChangeCount: 3,
    observedAtMs: 1, seededAtMs: null, origin: null, comparison: 'unknown' } } as const;
// A real fixture's names: the longest the line has to hold on a phone.
const LONG: typeof CODER = { ...CODER, workspaceName: 'qa-rws-workspace', controllerName: 'NLDW3-5-36-33',
    rootPath: '/home/coder/qa-rws-repo' };
const SSH: typeof CODER = { ...CODER, workspaceName: 'gpu-box', rootPath: '~/train', providerTitle: null,
    providerPluginId: 'happier.machine.ssh', isSsh: true, providerGlyph: 'hard-drives' };

/** Real composer, outcome line and refusal presenter for #890's "Run the agent" (lab remote-ws-agent-1209). No RPC. */
export function RemoteWorkspaceAgentSpecimen({ scene }: Readonly<{ scene: RemoteWorkspaceAgentSpecimenScene }>) {
    const { theme } = useUnistyles();
    const [agent, setAgent] = React.useState<'workspace' | 'controller'>(
        scene === 'workspace' || scene === 'unavailable' ? 'workspace' : 'controller');
    const remoteWorkspace = React.useMemo<RemoteWorkspaceOutcomeProps>(() => ({
        ...(scene === 'ssh' ? SSH : scene === 'long' ? LONG : CODER),
        ...(scene.startsWith('copy-') ? { placement: 'copy', copyOptionId: 'copy_once' } : {}),
        agent, controllerAgent: scene === 'unavailable' ? 'unavailable' : 'available', onSelectAgent: setAgent,
    }), [agent, scene]);
    const snapshot = scene === 'copy-sandbox' ? SANDBOX : UNSET;
    const isolation = proposeMachineIsolationOutcome(snapshot, 'sessions');
    const outcome = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot, outcome: isolation, remoteWorkspace, retainedCopyLookup: scene === 'copy-existing' ? EXISTING_COPY : scene === 'copy-new' ? { kind: 'none' } : undefined,
        offline: scene === 'offline', sharedMachine: scene === 'copy-shared' ? { owner: 'Sam', machine: 'nl3' } : undefined });
    const refusal = scene === 'copy-sandbox' ? describeAgentPlaceRefusal(
        { title: 'Local Agent', runsInSessionTarget: false },
        resolveSessionTargetPlace({ startsElsewhere: false, isolation, remoteWorkspace }),
    ) : null;
    const send = React.useCallback(() => {
        const result = { type: 'error', code: 'spawn_failed', retryable: false, launchError: { kind: 'launch_error',
            code: 'controller_workspace_agent_unavailable', message: 'Controller Agent workspace tools are unavailable' } } as const;
        alertActionFailure({ reason: resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details'), code: result.launchError.code });
    }, []);
    React.useEffect(() => { if (scene === 'refusal') send(); }, [scene, send]);
    if (scene === 'chip') return <SessionPlaceChips />;
    return <View style={styles.root}><View style={styles.composer}>
        <AgentInput autocompleteKinds={noKinds} autocompleteSuggestions={noSuggestions} voiceAffordance="none" engineControls="none"
            value="Fix the flaky token refresh test in internal/auth" placeholder={t('newSession.title')} onChangeText={noop}
            onSend={send} submitAccessibilityLabel={t('common.start')} disabled={Boolean(refusal)}
            connectionStatus={refusal ? { text: refusal, color: theme.colors.text.secondary,
                dotColor: theme.colors.text.secondary, wrapText: true } : undefined} />
        <SessionIsolationOutcomeLine serverId={null} outcome={outcome} reserveSpace />
    </View></View>;
}

/** The Session header's place chip in both Agent locations, at the fixture's names. */
function SessionPlaceChips() {
    const chips = [
        formatSessionPlaceChipLabel({ workspace: { agent: 'workspace' }, launchName: CODER.workspaceName ?? undefined, host: 'nl3' }),
        formatSessionPlaceChipLabel({ workspace: { agent: 'controller' }, launchName: CODER.workspaceName ?? undefined, host: 'nl3' }),
        formatSessionPlaceChipLabel({ workspace: { agent: 'controller' }, launchName: LONG.workspaceName ?? undefined,
            host: LONG.controllerName }),
    ];
    return <View style={styles.root}><View style={[styles.composer, styles.chips]}>
        {chips.map(label => <View key={label} style={styles.chipRow}><SessionPlaceChipView label={label} onPress={noop} /></View>)}
    </View></View>;
}

const styles = StyleSheet.create(theme => ({
    chips: { rowGap: theme.space.s12 },
    chipRow: { flexDirection: 'row' },
    root: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.surface.base, padding: theme.space.s16 },
    composer: { width: '100%', maxWidth: 720, alignSelf: 'center' },
}));
