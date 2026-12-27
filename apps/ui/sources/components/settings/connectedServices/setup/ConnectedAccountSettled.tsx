import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useQualifiedConnectedAccountGroups } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountGroups';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { presentQualifiedConnectedAccountTarget } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { isConnectedAccountKeyCheckedAtFirstUse } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import { useConnectedAccountPurposeDefaults } from '@/hooks/server/connectedServices/useConnectedAccountPurposeDefaults';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { listTeamCredentialSourceResources, poolTeamCredentialSource } from '@/sync/ops/teams/teamCredentialOperations';
import { t } from '@/text';

import type { ConnectedServicesIndexModel } from '../model/buildConnectedServicesIndexModel';
import type { ConnectedAccountSetupFacts } from '../account/useConnectedAccountSetupCompletion';
import type { useConnectedServicesIndex } from '../model/useConnectedServicesIndex';
import { selectConnectedAccountSettleOffer, type ConnectedAccountSettleOffer } from './selectConnectedAccountSettleOffer';
import { suggestAgentDefaultForNewAccount } from './suggestAgentDefaultForNewAccount';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';
import { alertConnectedServiceSettingsFailure } from '../connectedServiceSettingsErrors';

type AgentEntries = ReturnType<typeof useConnectedServicesIndex>['agentEntries'];

function sameService(left: Readonly<{ pluginId: string; localId: string }>, right: Readonly<{ pluginId: string; localId: string }>): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

/** Server-backed pools (V4) are reachable without a machine; the pool owner lists and writes them. */

/**
 * Where a connect settles (lab `csvc` A5), under the new account's row: who it connected as (through
 * the one identity presenter, so the privacy setting holds) and the next step — join the pool an
 * agent signs in through ("so Codex moves to it when Personal runs out"), or, where the service has
 * no pool, become an agent's default. Dismissing changes nothing.
 */
export function ConnectedAccountSettled(props: Readonly<{
    account: QualifiedConnectedAccountRef;
    completion?: ConnectedAccountSetupFacts;
    model: ConnectedServicesIndexModel;
    agents: AgentEntries;
    machineId?: string;
    onDismiss: () => void;
    testID?: string;
}>) {
    const labelsByKey = useConnectedMetadataCatalog(undefined, selectConnectedMetadataLabels);
    const { catalog: purposeCatalog, mutateDefaults, execution } = useConnectedAccountPurposeDefaults();
    const { present } = useConnectedAccountIdentityPrivacy();
    const { account, onDismiss } = props;
    const sheet = props.model.sheets.find((candidate) => sameService(candidate.service, account.service)) ?? null;
    const profiles = sheet?.accounts.flatMap((candidate) => candidate.kind === 'qualified' ? [candidate.profile] : []) ?? [];
    const profile = profiles.find((candidate) => candidate.ref.accountId === account.accountId) ?? null;

    const nameFor = (accountId: string) => {
        const match = profiles.find((candidate) => candidate.ref.accountId === accountId);
        if (!match || !sheet) return null;
        return presentQualifiedConnectedAccountTarget({
            target: { kind: 'account', account: match.ref },
            accounts: profiles,
            groups: [],
            labelsByKey,
            serviceTitle: sheet.label,
            presentIdentity: present,
        });
    };
    const name = profile ? nameFor(account.accountId) : null;
    const identity = name?.identityLabel ?? name?.primaryLabel ?? null;

    const agentDefault = purposeCatalog.status === 'ready' && !purposeCatalog.stale && purposeCatalog.value ? suggestAgentDefaultForNewAccount({
        agents: props.agents,
        purposeBindings: purposeCatalog.value,
        account,
    }) : null;
    const offer = selectConnectedAccountSettleOffer({
        account,
        pools: sheet?.pools ?? [],
        agentDefault,
        labelFor: accountId => nameFor(accountId)?.primaryLabel ?? null,
    });
    const scope = useActiveServerAccountScope();
    const groupId = offer?.kind === 'pool' ? offer.groupId : null;
    const { pluginId, localId } = account.service;
    const sharingEnabled = useFeatureEnabled(groupId ? 'teams.credentialResources' : null, {
        scopeKind: 'spawn', serverId: scope?.serverId,
    });
    const shareRead = React.useMemo(() => scope && groupId && sharingEnabled
        ? { scope, source: poolTeamCredentialSource({ groupId, service: { pluginId, localId } }) }
        : null, [scope, groupId, sharingEnabled, pluginId, localId]);
    const [sharedPool, setSharedPool] = React.useState<typeof shareRead>(null);
    React.useEffect(() => {
        if (!shareRead) return;
        const controller = new AbortController();
        void listTeamCredentialSourceResources({ ...shareRead, signal: controller.signal }).then(outcome => {
            if (!controller.signal.aborted) {
                setSharedPool(outcome.kind === 'succeeded' && outcome.value.resources.length ? shareRead : null);
            }
        });
        return () => controller.abort();
    }, [shareRead]);

    const primaryAction = offer?.kind === 'pool' ? (
        <AddToPoolButton account={account} offer={offer} onDone={onDismiss} />
    ) : offer?.kind === 'agentDefault' ? (
        <RoundButton
            testID="connected-services-settle:use"
            size="small"
            title={t('connectedServicesSettings.settleUseForAction', { agent: offer.agentTitle })}
            onPress={async () => {
                try {
                    const written = await mutateDefaults({ kind: 'service', input: {
                        agentId: offer.agentId, service: account.service,
                        ...(props.machineId ? { machineId: props.machineId } : {}),
                        selection: { source: 'connected', selection: 'profile', profileId: account.accountId }, onlyIfUnset: true,
                    } });
                    if (written) onDismiss();
                } catch (error) {
                    alertConnectedServiceSettingsFailure(error);
                }
            }}
        />
    ) : null;
    return <>
        <ConnectedAccountActionApprovalNotice execution={execution} testID="connected-services-settle-approval-pending" />
        <ConnectedAccountSettledView identity={identity}
            keyCheckedAtFirstUse={profile !== null && isConnectedAccountKeyCheckedAtFirstUse(account.service, profile.authenticationModeId)}
            includedApiKey={props.completion?.includesApiKey ?? profile?.includesApiKey} offer={offer}
            hasTeamShares={sharedPool !== null && sharedPool === shareRead} primaryAction={primaryAction} onDismiss={onDismiss} testID={props.testID} />
    </>;
}

/** The shared settle presentation; specimens provide their own simulated action, never live pools. */
export function ConnectedAccountSettledView(props: Readonly<{
    identity: string | null;
    offer: ConnectedAccountSettleOffer | null;
    primaryAction: React.ReactNode;
    hasTeamShares?: boolean;
    onDismiss: () => void;
    /** The connection also created an API key (a Muse device sign-in mints one): said once, as a fact. */
    includedApiKey?: boolean;
    /** The key was only saved: the provider answers at its first use, so nothing is called connected yet. */
    keyCheckedAtFirstUse?: boolean;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const { identity, offer, onDismiss } = props;
    return (
        <View
            testID={props.testID ?? 'connected-services-settle'}
            style={styles.row}
            accessibilityRole="summary"
            accessibilityLiveRegion="polite"
        >
            <Icon name="check-circle" size={15} color={theme.colors.state.success.foreground} />
            <Text style={styles.text}>
                <Text style={styles.strong}>
                    {props.keyCheckedAtFirstUse ? t('connectedServicesSettings.keySavedCheckedAtFirstUse') : identity
                        ? t('connectedServicesSettings.settleConnectedAs', { identity })
                        : t('connectedServicesSettings.settleConnected')}
                </Text>
                {offer ? ` ${describeOffer(offer)}` : ''}
                {offer?.kind === 'pool' && props.hasTeamShares ? ` ${t('teams.credentials.share.addPoolAccountDescription')}` : ''}
            </Text>
            <View style={styles.actions}>
                {offer ? (
                    <RoundButton
                        testID="connected-services-settle:not-now"
                        size="small"
                        display="secondary"
                        title={t('connectedServicesSettings.notNow')}
                        onPress={onDismiss}
                    />
                ) : (
                    <RoundButton
                        testID="connected-services-settle:done"
                        size="small"
                        display="secondary"
                        title={t('common.done')}
                        onPress={onDismiss}
                    />
                )}
                {props.primaryAction}
            </View>
            {props.includedApiKey ? (
                // Its own line under the identity: the key glyph takes the check's column, so both texts
                // share one left edge (the lab's storage line missed it by about 10 px).
                <View testID={`${props.testID ?? 'connected-services-settle'}:included-api-key`} style={styles.note}>
                    <View style={styles.noteGlyph}>
                        <Icon name="key" size={13} color={theme.colors.text.secondary} />
                    </View>
                    <Text style={styles.text}>{t('connectedServicesSettings.settleAlsoCreatedApiKey')}</Text>
                </View>
            ) : null}
        </View>
    );
}

function describeOffer(offer: ConnectedAccountSettleOffer): string {
    if (offer.kind === 'agentDefault') return t('connectedServicesSettings.settleUseFor', { agent: offer.agentTitle });
    return offer.agentTitle && offer.activeLabel
        ? t('connectedServicesSetup.settleAddToPoolWhy', { pool: offer.poolName, agent: offer.agentTitle, active: offer.activeLabel })
        : t('connectedServicesSetup.settleAddToPoolShort', { pool: offer.poolName });
}

/** Adds the account to the pool through the pool owner; mounted only while a pool is offered. */
function AddToPoolButton(props: Readonly<{
    account: QualifiedConnectedAccountRef;
    offer: Extract<ConnectedAccountSettleOffer, { kind: 'pool' }>;
    onDone: () => void;
}>) {
    const scope = useActiveServerAccountScope();
    const pools = useQualifiedConnectedAccountGroups({
        serverId: scope?.serverId ?? '',
        service: props.account.service,
    });
    const group = pools.groups.find((candidate) => candidate.ref.groupId === props.offer.groupId) ?? null;
    const [failed, setFailed] = React.useState(false);
    return (
        <>
        <ConnectedAccountActionApprovalNotice execution={pools.execution} testID="connected-services-settle-pool-approval-pending" />
        <RoundButton
            testID="connected-services-settle:add-to-pool"
            size="small"
            title={failed && pools.error ? pools.error : t('connectedServicesSetup.settleAddToPool', { pool: props.offer.poolName })}
            loading={pools.mutating || pools.status === 'loading'}
            disabled={!group || pools.mutating}
            onPress={async () => {
                if (!group) return;
                const next = await pools.addMember({ group, account: props.account });
                if (next) props.onDone();
                else setFailed(true);
            }}
        />
        </>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s10,
        paddingVertical: theme.space.s10,
        paddingRight: 14,
        paddingLeft: theme.space.s32,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
        backgroundColor: theme.colors.state.success.background,
    },
    text: {
        flex: 1,
        minWidth: 200,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    strong: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    note: {
        flexBasis: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
    },
    noteGlyph: {
        // The check's width, so the note's text starts where the identity's does.
        width: 15,
        alignItems: 'center',
    },
}));
