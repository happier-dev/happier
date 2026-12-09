import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { SessionIsolationOutcomeLine } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import type { RemoteWorkspaceOutcomeProps } from '@/components/sessions/new/placement/remoteWorkspacePlacementPresentation';
import { describeSessionIsolationOutcome } from '@/components/sessions/new/placement/sessionIsolationOutcome';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';

export type RemoteWorkspaceAgentSpecimenScene = 'workspace' | 'controller' | 'ssh' | 'offline' | 'refusal';

const noop = () => {};
const noSuggestions = async () => [];
const noKinds = [] as const;
const UNSET = { status: 'ready', source: 'default', metadataVersion: 1, policy: { configuredSandboxes: {}, workKinds: {
    sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } } } as const;
const CODER: Omit<RemoteWorkspaceOutcomeProps, 'agent' | 'onSelectAgent'> = {
    workspaceName: 'api-dev', controllerName: 'nl3', rootPath: '/home/coder/api', providerTitle: 'Coder',
    providerPluginId: 'happier.machine.coder', isSsh: false, providerGlyph: 'terminal', placement: 'in_place', copyOptionId: null,
};
const SSH: typeof CODER = { ...CODER, workspaceName: 'gpu-box', rootPath: '~/train', providerTitle: null,
    providerPluginId: 'happier.machine.ssh', isSsh: true, providerGlyph: 'hard-drives' };

/** Real composer, outcome line and refusal presenter for #890's "Run the agent" (lab remote-ws-agent-1209). No RPC. */
export function RemoteWorkspaceAgentSpecimen({ scene }: Readonly<{ scene: RemoteWorkspaceAgentSpecimenScene }>) {
    const [agent, setAgent] = React.useState<'workspace' | 'controller'>(scene === 'workspace' ? 'workspace' : 'controller');
    const remoteWorkspace = React.useMemo<RemoteWorkspaceOutcomeProps>(() => ({ ...(scene === 'ssh' ? SSH : CODER),
        agent, onSelectAgent: setAgent }), [agent, scene]);
    const outcome = describeSessionIsolationOutcome({ machineName: 'nl3', snapshot: UNSET, remoteWorkspace,
        offline: scene === 'offline' });
    const send = React.useCallback(() => {
        const result = { type: 'error', code: 'spawn_failed', retryable: false, launchError: { kind: 'launch_error',
            code: 'controller_workspace_agent_unavailable', message: 'Controller Agent workspace tools are unavailable' } } as const;
        alertActionFailure({ reason: resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details'), code: result.launchError.code });
    }, []);
    React.useEffect(() => { if (scene === 'refusal') send(); }, [scene, send]);
    return <View style={styles.root}><View style={styles.composer}>
        <AgentInput autocompleteKinds={noKinds} autocompleteSuggestions={noSuggestions} voiceAffordance="none" engineControls="none"
            value="Fix the flaky token refresh test in internal/auth" placeholder={t('newSession.title')} onChangeText={noop}
            onSend={send} submitAccessibilityLabel={t('common.start')} />
        <SessionIsolationOutcomeLine serverId={null} outcome={outcome} reserveSpace />
    </View></View>;
}

const styles = StyleSheet.create(theme => ({
    root: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.surface.base, padding: theme.space.s16 },
    composer: { width: '100%', maxWidth: 720, alignSelf: 'center' },
}));
