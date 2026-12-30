import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { TurnFailureRecovery } from './TurnFailureRecovery';
import { isSharedConnectionRefusalCodeV1 } from '@happier-dev/protocol/providers/sharedConnectionRefusalV1';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { useOpenedTeamCredentialDisplayNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';
import { isTeamCredentialShareAgainReason } from '@/components/settings/teams/credentials/sourceHealthPresentation';
import { presentSessionTeamCredentialDenial } from '@/components/sessions/presentation/sessionTeamCredentialDenialPresentation';
import { useSessionModelPickerEntry } from '@/components/sessions/presentation/useSessionModelPickerEntry';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readTeamCredentialResourceCatalogs, subscribeTeamsSnapshots } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

export const TEAM_CREDENTIAL_DENIAL_RECOVERY_TEST_ID = 'transcript-event-runtime-issue-recovery';

/**
 * What a refused turn's historical notice adds to its shared display text: the credential's name when this
 * viewer's already-loaded Team catalog carries it, and the presenter's recovery. Choosing another credential
 * is the composer's own model picker, asked through the presentation-target registry; the row decides
 * nothing about who may change the model beyond the permission the transcript already reads.
 */
export function TeamCredentialDenialRecovery(props: Readonly<{
    issue: SessionRuntimeIssueV1;
    address: SessionAddress | null;
}>) {
    const source = useSessionTranscriptSource();
    const viewerScope = source.useAuthorship().viewerScope;
    const picker = useSessionModelPickerEntry(props.address);
    const resourceId = props.issue.teamCredential?.resourceId ?? null;
    // Withdrawal hides the recipient catalog. History currently carries no admitted credential label;
    // do not reopen even a still-cached catalog name after access has been removed.
    const accessRemoved = props.issue.teamCredential?.reasonCode === 'access_removed';
    const accountId = viewerScope?.accountId ?? null;
    const scopeServerId = viewerScope ? resolveServerProfileScopeIdForIdentifier(viewerScope.serverId) : null;
    const scope = React.useMemo(() => accountId && scopeServerId ? { serverId: scopeServerId, accountId } : null,
        [accountId, scopeServerId]);
    const readResource = React.useCallback(() => !accessRemoved && resourceId && scope
        ? readTeamCredentialResourceCatalogs(scope).find((resource) => resource.id === resourceId) ?? null
        : null, [accessRemoved, resourceId, scope]);
    const subscribe = React.useCallback((listener: () => void) =>
        accessRemoved ? () => {} : subscribeTeamsSnapshots(listener, { scopes: scope ? [scope] : [], slices: ['credentialCatalog'] }), [accessRemoved, scope]);
    const resource = React.useSyncExternalStore(subscribe, readResource, readResource);
    const resources = React.useMemo(() => resource ? [resource] : [], [resource]);
    const openedNames = useOpenedTeamCredentialDisplayNames({ scope, resources });
    const credentialName = !accessRemoved && resourceId ? openedNames[resourceId] ?? null : null;
    const denial = presentSessionTeamCredentialDenial({ issue: props.issue, resolveResourceDisplayName: () => credentialName });
    // The row above says what happened; only this viewer's catalog knows whom to ask.
    const reason = props.issue.teamCredential?.reasonCode;
    const sharer = (isTeamCredentialShareAgainReason(reason) || isSharedConnectionRefusalCodeV1(reason)) && resource?.sourceOwnerDisplayName
        ? t('session.sharing.sharedBy', { name: resource.sourceOwnerDisplayName }) : null;
    if (!denial) return null;
    // Only a viewer who can change the model is offered the choice; a read-only viewer reads the refusal alone,
    // never a disabled step they cannot take.
    const offered = picker.offered;
    // The same message can go out again on another model, or once the lender has signed in.
    if ((accessRemoved || props.issue.source === 'auth_error') && presentSessionRuntimeIssue(props.issue).recoveryAction === 'choose_model') {
        return <TurnFailureRecovery issue={props.issue} address={props.address} />;
    }
    return (
        <View style={styles.footer}>
            {credentialName ? <Text variant="meta" selectable style={styles.name}>{credentialName}</Text> : null}
            {sharer ? <Text variant="meta" selectable style={styles.name}>{sharer}</Text> : null}
            {offered ? (
                <RoundButton
                    testID={TEAM_CREDENTIAL_DENIAL_RECOVERY_TEST_ID}
                    size="small"
                    display="secondary"
                    title={denial.actionLabel}
                    onPress={picker.open}
                    style={styles.action}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    footer: {
        gap: theme.space.s6,
        marginTop: theme.space.s2,
        alignItems: 'flex-start',
    },
    name: {
        color: theme.colors.text.tertiary,
    },
    action: {
        alignSelf: 'flex-start',
    },
}));
