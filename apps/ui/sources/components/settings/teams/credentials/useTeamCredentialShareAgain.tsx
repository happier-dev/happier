import * as React from 'react';
import type { TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';

import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useApprovalReferenceReading } from '@/components/approvals/approvalReferenceReading';
import { useTeamCredentialPoolAccounts, type TeamCredentialPoolAccountsRead } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import { useTeamCredentialSourceCandidates } from '@/hooks/teams/useTeamCredentialResources';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { TeamCredentialShareInput, TeamCredentialShareState, TeamCredentialUnencryptedMember } from '@/sync/domains/teams/teamCredentialShareContract';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { updateTeamCredentialResource } from '@/sync/ops/teams/teamCredentialOperations';
import { getTeamMember } from '@/sync/ops/teams/teamMemberOperations';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { teamMemberRefusalLabel } from '../members/teamMemberPresentation';
import type { TeamSectionContext } from '../teamSectionContext';
import { credentialApprovalFailureMessage, credentialFailureMessage } from './teamCredentialPresentation';
import { submitTeamCredentialBrokerShare } from './teamCredentialOfferSubmit';
import { teamCredentialReadableCopyRecipients } from './teamCredentialReadableCopies';
import { teamCredentialPoolIsReviewable, TeamCredentialPoolAccountsSection, teamCredentialReadableCopiesText, TeamCredentialReadableCopiesSection } from './TeamCredentialShareReview';

type ShareAgainResult = Readonly<{ kind: 'shared' | 'waiting' }> | Readonly<{ kind: 'failed'; code: string | null; message: string }>;

const NO_MEMBERS: readonly TeamCredentialUnencryptedMember[] = Object.freeze([]);

type ShareAgainSheetProps = Readonly<{
    scope: TeamSectionContext['scope'];
    name: string;
    source: NonNullable<TeamCredentialResourceSummaryV1['source']>;
    newAccountIds: readonly string[];
    recipients: readonly TeamCredentialUnencryptedMember[];
    unencryptedRecipients: boolean;
    submit: (share: TeamCredentialShareInput) => Promise<ShareAgainResult>;
    /** The account and the Team, in the page's own words. */
    what: string;
    onOutdated: (message: string) => void;
}>;

/** The source as the approval card names it: an account or a Provider connection of the person's own. A Pool is named with its accounts. */
function shareSourceReference(source: TeamCredentialResourceSummaryV1['source']): ApprovalActionReference | undefined {
    if (source === null || source.kind === 'connected_pool') return undefined;
    if (source.kind === 'saved_secret') return { kind: 'savedSecret', id: formatSharedSavedSecretRefV1(source.resourceId) };
    if (source.kind === 'provider_connection') return { kind: 'providerConnection', id: source.connectionId };
    return { kind: 'connectedAccount', id: source.target.account.accountId, service: buildQualifiedPluginContributionKey(source.target.account.service) };
}

/** What sharing again covers: every account in the Pool by name, and the readable copies when they concern anybody. */
function TeamCredentialShareAgainSheet(props: ShareAgainSheetProps & CustomModalInjectedProps) {
    const { scope, source, submit, onClose, setChrome, name, what, onOutdated } = props;
    const pool = useTeamCredentialPoolAccounts(scope.serverId, source);
    const [readable, setReadable] = React.useState(props.unencryptedRecipients);
    const [busy, setBusy] = React.useState(false);
    const [poolChanged, setPoolChanged] = React.useState(false);
    const [message, setMessage] = React.useState<string | null>(null);
    const ready = teamCredentialPoolIsReviewable(pool) && !busy;
    const confirm = React.useCallback(async () => {
        if (!ready) return;
        setBusy(true);
        setMessage(null);
        const result = await submit({
            ...(pool?.accountIds.length ? { poolAccountIds: [...pool.accountIds] } : {}),
            ...(props.recipients.length > 0 ? { unencryptedRecipients: readable } : {}),
        });
        // What this sheet showed no longer holds: back to the page, which says so and reads it again.
        if (result.kind === 'failed' && result.code === 'resource_changed') onOutdated(result.message);
        if (result.kind !== 'failed' || result.code === 'resource_changed') { onClose(); return; }
        setBusy(false);
        const changed = result.code === 'share_pool_accounts_required';
        setPoolChanged(changed);
        if (changed) pool?.reload();
        else setMessage(result.message);
    }, [onClose, onOutdated, pool, props.recipients.length, readable, ready, submit]);
    React.useEffect(() => {
        setChrome?.({
            kind: 'card',
            header: 'question',
            title: t('teams.credentials.share.againTitle', { name }),
            subtitle: what,
            testID: 'team-credential-share-again',
            scrollHost: 'bounded',
            phonePresentation: 'sheet',
            dimensions: { size: 'md' },
            footer: (
                <ModalCardFooterActions cancel={{ onPress: onClose, disabled: busy, testID: 'team-credential-share-again-cancel' }}>
                    <RoundButton size="small" testID="team-credential-share-again-confirm" title={t('teams.credentials.share.again')}
                        loading={busy} disabled={!ready} onPress={() => void confirm()} />
                </ModalCardFooterActions>
            ),
        });
    }, [busy, confirm, name, onClose, ready, setChrome, what]);
    return (
        <>
            {message ? <SurfaceStateCard testID="team-credential-share-again-failed" kind="error" size="line" title={message}
                accessibilitySemantics="alert" /> : null}
            {pool ? <TeamCredentialPoolAccountsSection scope={scope} pool={pool} newAccountIds={props.newAccountIds}
                notice={poolChanged ? t('teams.credentials.share.accountsChanged') : null}
                testIDPrefix="team-credential-share-again-accounts" /> : null}
            <TeamCredentialReadableCopiesSection recipients={props.recipients} value={readable} disabled={busy}
                onChange={setReadable} testIDPrefix="team-credential-share-again" />
        </>
    );
}

/**
 * Sharing an existing share again: one write to that same share, never a second one. It is one press; a Pool, or people
 * who could get a readable copy, are shown first.
 */
export function useTeamCredentialShareAgain(input: Readonly<{
    context: TeamSectionContext;
    resource: TeamCredentialResourceSummaryV1 | null;
    share: TeamCredentialShareState | null;
    name: string | null;
    /** The share's own page reads it again once the Home and the record have answered. */
    onShared: () => void;
    /** The share is no longer what this page showed. */
    onChanged: () => void;
}>): Readonly<{ what: string | null; newAccounts: string | null; withoutCopy: string | null; ready: boolean; busy: boolean; notice: string | null; press: () => void }> {
    const { context, resource, share } = input;
    const { scope, address } = context;
    const needed = share?.kind === 'share_again' && resource?.source ? resource : null;
    const source = needed?.source ?? null;
    // A share in use whose sharer keeps readable copies off: the page still names who gets none.
    const copiesOff = share?.kind === 'shared' && share.recorded?.unencryptedRecipients === false && resource?.source ? resource : null;
    const read = needed ?? copiesOff;
    const direct = read?.deliveryPolicy.preferredAllowedModes.includes('direct') === true;
    const pool: TeamCredentialPoolAccountsRead | null = useTeamCredentialPoolAccounts(scope.serverId, source);
    // The account's name comes from the person's own accounts, for exactly the source this sends.
    const reference = React.useMemo(() => shareSourceReference(source), [source]);
    const reading = useApprovalReferenceReading(reference, '', scope.serverId);
    const resolving = pool ? pool.status === 'loading' : reading.resolving;
    const what = pool ? pool.status === 'ready' && pool.name !== null
        ? t('teams.credentials.share.againWhatPool', { count: pool.accountIds.length, name: pool.name, team: context.team.name }) : null
        : reference && reading.named && !reading.targetMissing && !resolving
        ? t('teams.credentials.share.againWhat', { account: reading.text, team: context.team.name }) : null;
    const sources = useTeamCredentialSourceCandidates({ scope, address, enabled: direct });
    const [busy, setBusy] = React.useState(false);
    const [notice, setNotice] = React.useState<string | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const { onShared, onChanged } = input;

    const submit = React.useCallback(async (shareInput: TeamCredentialShareInput): Promise<ShareAgainResult> => {
        if (!needed || !source) return { kind: 'failed', code: null, message: t('teams.errors.generic') };
        const failed = (code: string | null, message: string | null): ShareAgainResult =>
            ({ kind: 'failed', code, message: message ?? t('teams.errors.generic') });
        const hostedCandidate = (source.kind === 'connected_account' || source.kind === 'saved_secret') && needed.custodianAccountId === scope.accountId
            && needed.brokerPlacement === null && needed.deliveryPolicy.preferredAllowedModes.includes('brokered') ? source : null;
        // The revision fence binds the audience shown at the press.
        const audience = hostedCandidate && needed.capabilities.manageAudience ? {
            allMembersAllowedRoutes: needed.allMembersAllowedRoutes,
            groupGrants: needed.groupGrants,
            memberGrants: needed.memberGrants,
        } : undefined;
        try {
            const selectedAccountIds: string[] = [];
            const giveValue = source.kind === 'connected_account' && needed.deliveryPolicy.preferredAllowedModes.includes('direct');
            const included = (routes: readonly string[]) => routes.includes('brokered') || (giveValue && routes.includes('direct'));
            if (audience && !included(audience.allMembersAllowedRoutes ?? [])
                && !audience.groupGrants.some(grant => included(grant.allowedRoutes))) {
                const members = await Promise.all(audience.memberGrants
                    .filter(grant => included(grant.allowedRoutes))
                    .map(grant => getTeamMember({ scope, address, membershipId: grant.teamMembershipId })));
                for (const member of members) {
                    if (member.kind === 'failed') return failed(member.failure.code, teamMemberRefusalLabel(member.failure));
                    selectedAccountIds.push(member.value.accountId);
                }
            }
            const finishShare = async (resourceRevision: number): Promise<ShareAgainResult> => {
                const failure = hostedCandidate ? await submitTeamCredentialBrokerShare({
                    scope, source: hostedCandidate, teamId: address.teamId, resourceId: needed.id,
                    selectedAccountIds, existingOffer: true,
                    ...(giveValue ? { giveValue: { resourceRevision } } : {}),
                }) : null;
                if (failure) return failed(failure.code, credentialFailureMessage(failure));
                if (mounted.current) onShared();
                return { kind: 'shared' };
            };
            const outcome = await updateTeamCredentialResource({
                scope,
                address,
                resourceId: needed.id,
                expectedRevision: needed.revision,
                confirmedByPresentUser: true,
                replacement: {
                    custodian: {
                        source,
                        deliveryPolicy: { preferredAllowedModes: [...needed.deliveryPolicy.preferredAllowedModes] },
                        brokerPlacement: needed.brokerPlacement,
                    },
                    ...audience,
                },
                // Always the Team the person has open and read about; another one is answered as changed.
                share: { ...shareInput, teamId: address.teamId },
                handlers: {
                    onApprovalSucceeded: async value => {
                        const result = await finishShare(value.revision);
                        if (mounted.current && result.kind === 'failed') setNotice(result.message);
                    },
                    onApprovalFailed: code => { if (mounted.current) setNotice(credentialApprovalFailureMessage(code)); },
                },
            });
            if (outcome.kind === 'failed' && outcome.failure.code === 'resource_changed') onChanged();
            if (outcome.kind === 'failed') return failed(outcome.failure.code, credentialFailureMessage(outcome.failure));
            return await finishShare(outcome.value.revision);
        } catch (cause) {
            if (isTeamActionApprovalPendingError(cause)) {
                context.requestApproval(cause.registration);
                return { kind: 'waiting' };
            }
            return failed(null, null);
        }
    }, [address, context, needed, onChanged, onShared, scope, source]);

    const recipients = read ? teamCredentialReadableCopyRecipients({
        members: sources.unencryptedMembers,
        deliveryRoutes: read.deliveryPolicy.preferredAllowedModes,
        audience: read.capabilities.manageAudience ? {
            allMembers: read.allMembersAllowedRoutes,
            groups: read.groupGrants.map(grant => grant.allowedRoutes),
            members: new Map(read.memberGrants.map(grant => [grant.teamMembershipId, grant.allowedRoutes])),
        } : null,
    }) : NO_MEMBERS;
    const newAccountIds = share?.kind === 'share_again' ? share.newPoolAccountIds : [];
    const newNames = pool?.accounts.flatMap(account => account.accountId !== null && account.name !== null
        && newAccountIds.includes(account.accountId) ? [account.name] : []) ?? [];
    const press = () => {
        if (!needed || !source || busy || what === null) return;
        if (direct && !sources.hasObservation) {
            if (sources.error) {
                setNotice(credentialFailureMessage(sources.error) ?? t('teams.errors.generic'));
                void sources.reload();
            }
            return;
        }
        setNotice(null);
        if (pool || recipients.length > 0) {
            Modal.show({
                component: TeamCredentialShareAgainSheet,
                props: {
                    scope, source, recipients, submit, newAccountIds, what, onOutdated: setNotice,
                    name: input.name ?? t('teams.credentials.unnamedCredential'),
                    unencryptedRecipients: share?.kind === 'share_again' && share.recorded?.unencryptedRecipients === true,
                },
                closeOnBackdrop: true,
                webPlacement: 'top',
                chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', dimensions: { size: 'md' } },
            });
            return;
        }
        setBusy(true);
        void submit({}).then(result => {
            if (!mounted.current) return;
            setBusy(false);
            if (result.kind === 'failed') setNotice(result.message);
        });
    };
    return {
        what: needed === null ? null : what ?? (resolving ? null : t('teams.credentials.share.sourceUnnamed')),
        newAccounts: newNames.length > 0 ? t('teams.credentials.share.againNewAccounts', { names: joinList(newNames) }) : null,
        withoutCopy: copiesOff && recipients.length > 0
            ? teamCredentialReadableCopiesText('copiesNone', recipients) : null,
        // Who could get a readable copy is part of what the person agrees to, so it is known before they press.
        ready: needed !== null && what !== null && (!direct || sources.hasObservation || sources.error !== null),
        busy, notice, press,
    };
}
