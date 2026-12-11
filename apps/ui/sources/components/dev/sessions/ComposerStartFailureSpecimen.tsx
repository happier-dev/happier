import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { buildConnectedAccountDefaultsBlockLine } from '@/components/sessions/new/modules/useNewSessionConnectedServices';
import { buildNewSessionTeamModelBlockLine } from '@/components/sessions/new/hooks/screenModel/useNewSessionTeamCredentialModelState';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';

const noop = () => {};
const noSuggestions = async () => [];
const noKinds = [] as const;
/** Real composer and refusal presenter; local fixture recovery issues no RPC or account writes. */
export function ComposerStartFailureSpecimen({ cause }: Readonly<{ cause: 'catalog' | 'launch' | 'workspace' | 'teamModel' }>) {
    const { theme } = useUnistyles();
    const [blocked, setBlocked] = React.useState(true);
    const retry = React.useCallback(() => setBlocked(false), []);
    const line = !blocked ? null : cause === 'catalog' ? buildConnectedAccountDefaultsBlockLine('connected_account_purpose_catalog_unavailable', retry)
        : cause === 'teamModel' ? buildNewSessionTeamModelBlockLine({ providerErrorCode: 'provider_incompatible_with_agent' }, 'Codex', retry) : null;
    const showFailure = React.useCallback(() => {
        const failureCause = cause === 'workspace'
            ? { code: 'workspace_access_denied', phase: 'workspace', failureReason: 'workspace_preparation_failed' } as const
            : { code: 'AGENT_START_FAILED', phase: 'client_start', failureReason: 'unknown' } as const;
        const result = { type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: failureCause.code, message: 'Session launch failed', failureCause } } as const;
        alertActionFailure({ reason: resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details'), code: result.launchError.code });
    }, [cause]);
    React.useEffect(() => { if (cause !== 'catalog' && cause !== 'teamModel') showFailure(); }, [cause, showFailure]);
    return <View style={styles.root}><View style={styles.composer}>
        <AgentInput autocompleteKinds={noKinds} autocompleteSuggestions={noSuggestions} voiceAffordance="none" engineControls="none" value="Help me finish the storefront" placeholder={t('newSession.title')} onChangeText={noop}
            onSend={cause !== 'catalog' && cause !== 'teamModel' ? showFailure : noop} disabled={Boolean(line)}
            submitAccessibilityLabel={t('common.start')}
            connectionStatus={line ? { ...line, color: theme.colors.text.secondary, dotColor: theme.colors.text.secondary } : undefined} />
    </View></View>;
}
const styles = StyleSheet.create(theme => ({
    root: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.surface.base, padding: theme.space.s16 },
    composer: { width: '100%', alignSelf: 'center' },
}));
