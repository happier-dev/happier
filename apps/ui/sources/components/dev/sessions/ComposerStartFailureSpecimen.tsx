import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { presentAgentSessionStartBlockLine } from '@/components/machines/agents/agentSessionStartBlockLine';
import { AgentInput } from '@/components/sessions/agentInput/AgentInput';
import { pendingActivationLineCopy } from '@/components/sessions/pending/pendingActivationLineCopy';
import { buildConnectedAccountDefaultsBlockLine } from '@/components/sessions/new/modules/useNewSessionConnectedServices';
import { buildNewSessionTeamModelBlockLine } from '@/components/sessions/new/hooks/screenModel/useNewSessionTeamCredentialModelState';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';

const noop = () => {};
const noSuggestions = async () => [];
const noKinds = [] as const;
const UNREADABLE_KEY = 'provider_secret_unavailable';
const CONNECTION = 'Work gateway';
/** Real composer and refusal presenter; local fixture recovery issues no RPC or account writes. */
export function ComposerStartFailureSpecimen({ cause }: Readonly<{ cause: 'catalog' | 'launch' | 'workspace' | 'teamModel' | 'unreadableKey' | 'sharedUnreadableKey' | 'olderTerminal' }>) {
    const { theme } = useUnistyles();
    const [blocked, setBlocked] = React.useState(true);
    const retry = React.useCallback(() => setBlocked(false), []);
    const line = !blocked ? null : cause === 'catalog' ? buildConnectedAccountDefaultsBlockLine('connected_account_purpose_catalog_unavailable', retry)
        : cause === 'teamModel' ? buildNewSessionTeamModelBlockLine({ providerErrorCode: 'provider_incompatible_with_agent' }, 'Codex', retry)
        : cause === 'sharedUnreadableKey' ? { text: resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code: UNREADABLE_KEY, message: UNREADABLE_KEY } }, undefined, 'details',
        { connectionName: CONNECTION, sharedBy: 'Ada' }), wrapText: true, action: { label: t('common.retry'), onPress: retry },
        secondaryAction: { label: t('approvals.technicalDetails'), onPress: noop } } : null;
    const alerts = cause === 'launch' || cause === 'workspace';
    const waits = cause === 'olderTerminal' ? pendingActivationLineCopy('open_in_older_terminal', 'Studio Mac') : null;
    const showFailure = React.useCallback(() => {
        const failureCause = cause === 'workspace'
            ? { code: 'workspace_access_denied', phase: 'workspace', failureReason: 'workspace_preparation_failed' } as const
            : { code: 'AGENT_START_FAILED', phase: 'client_start', failureReason: 'unknown' } as const;
        const result = { type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code: failureCause.code, message: 'Session launch failed', failureCause } } as const;
        alertActionFailure({ reason: resolveSessionSpawnNewResultFailureMessage(result, undefined, 'details'), code: result.launchError.code });
    }, [cause]);
    React.useEffect(() => { if (alerts) showFailure(); }, [alerts, showFailure]);
    return <View style={styles.root}><View style={styles.composer}>
        {cause === 'unreadableKey' && blocked ? <ItemGroup><ProviderErrorItems error={createProviderErrorV1(UNREADABLE_KEY)} retry={retry}
            reason={t('settingsProviders.errors.keyUnreadableOwn', { connection: CONNECTION })} /></ItemGroup> : null}
        <AgentInput autocompleteKinds={noKinds} autocompleteSuggestions={noSuggestions} voiceAffordance="none" engineControls="none" value="Help me finish the storefront" placeholder={t('newSession.title')} onChangeText={noop}
            onSend={alerts ? showFailure : noop} disabled={Boolean(line)}
            submitAccessibilityLabel={t('common.start')}
            connectionStatus={waits ? { ...waits, wrapText: true, color: theme.colors.text.secondary, dotColor: theme.colors.text.secondary, isPulsing: false } : line ? presentAgentSessionStartBlockLine(line, theme.colors.state.warning) : undefined} />
    </View></View>;
}
const styles = StyleSheet.create(theme => ({
    root: { flex: 1, justifyContent: 'center', backgroundColor: theme.colors.surface.base, padding: theme.space.s16 },
    composer: { width: '100%', alignSelf: 'center' },
}));
