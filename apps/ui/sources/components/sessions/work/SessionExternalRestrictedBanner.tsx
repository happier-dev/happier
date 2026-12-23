import * as React from 'react';
import { View } from 'react-native';

import { isExternalRestrictedApprovalProfileIdV1, resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { readSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { ApprovalProfileAction, type ApprovalProfileActionRequest } from '@/components/approvals/ApprovalProfileAction';
import { WarningActionBanner, type WarningActionBannerProps } from '@/components/sessions/shell/view/WarningActionBanner';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { readExternalSessionInputProvenance } from '@/sync/domains/session/input/readExternalSessionInputProvenance';
import { isStaleSessionIntent, SessionIntentConflictLine } from './SessionIntentConflictLine';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type SessionExternalRestrictedBannerProps = Readonly<{
    session: Session;
    serverId: string;
    /** Optional outer frame (e.g., ComposerAuxiliaryFrame) applied only when the banner is visible. */
    frame?: React.ComponentType<Readonly<{ children: React.ReactNode }>>;
}>;

function areSessionExternalRestrictedBannerPropsEqual(
    prev: SessionExternalRestrictedBannerProps,
    next: SessionExternalRestrictedBannerProps,
): boolean {
    if (
        prev.serverId !== next.serverId
        || prev.frame !== next.frame
        || prev.session.id !== next.session.id
        || prev.session.metadataVersion !== next.session.metadataVersion
    ) {
        return false;
    }
    const prevApprovalProfileId = readSessionOwnerMetadataView(prev.session)?.approvalProfileId;
    const nextApprovalProfileId = readSessionOwnerMetadataView(next.session)?.approvalProfileId;
    if (prevApprovalProfileId !== nextApprovalProfileId) {
        return false;
    }
    const prevCanManage = isSessionAccessOwner(prev.session.access, prev.session.accessLevel);
    const nextCanManage = isSessionAccessOwner(next.session.access, next.session.accessLevel);
    return prevCanManage === nextCanManage;
}

const useNoInitialUserMessage = () => null;

/** The viewer can read source provenance even when the owner’s approval profile is private. */
export const SessionExternalRestrictedBanner = React.memo(function SessionExternalRestrictedBanner(
    props: SessionExternalRestrictedBannerProps,
): React.ReactElement | null {
    const metadata = readSessionOwnerMetadataView(props.session);
    const hasExplicitStoredChoice = metadata?.approvalProfileId !== undefined;
    const canManage = isSessionAccessOwner(props.session.access, props.session.accessLevel);
    const source = useOptionalSessionTranscriptSource();
    const useInitialUserMessage = source?.useInitialUserMessage ?? useNoInitialUserMessage;
    const useCurrentTurnUserMessage = source?.useCurrentTurnUserMessage ?? useNoInitialUserMessage;
    const initialInput = useInitialUserMessage(metadata?.approvalProfileId != null || !canManage);
    const turnInput = useCurrentTurnUserMessage(!canManage || (metadata !== null && metadata.approvalProfileId !== null));
    const activeExternalSource = React.useMemo(() => readExternalSessionInputProvenance(turnInput?.meta), [turnInput?.meta]);
    const initialExternalSource = React.useMemo(() => readExternalSessionInputProvenance(initialInput?.meta), [initialInput?.meta]);
    const externalSource = activeExternalSource ?? initialExternalSource;
    const causalAuthority = React.useMemo(() => readSessionInputCausalPermissionAuthorityV1(turnInput?.meta, 'stored'), [turnInput?.meta]);
    const approvalProfileId = metadata === null ? null : resolveSessionApprovalProfileReferenceV1(metadata, causalAuthority);
    const isBuiltInRestricted = isExternalRestrictedApprovalProfileIdV1(approvalProfileId);
    const showProfileNotice = approvalProfileId !== null
        && (isBuiltInRestricted || externalSource !== null || causalAuthority?.sourceAuthority != null);

    const [trustedUndoProfileId, setTrustedUndoProfileId] = React.useState<string | null | undefined>(undefined);

    // Reset local undo state when switching to a different Session.
    const sessionKey = `${props.serverId}:${props.session.id}`;
    const lastSessionKeyRef = React.useRef(sessionKey);
    if (lastSessionKeyRef.current !== sessionKey) {
        lastSessionKeyRef.current = sessionKey;
        if (trustedUndoProfileId !== undefined) setTrustedUndoProfileId(undefined);
    }

    const Frame = props.frame;
    const title = activeExternalSource
        ? activeExternalSource.sourceLabel ?? t('workflows.triggers.guided.profile.title')
        : initialExternalSource
            ? t('session.externalRestricted.bannerTitle', { source: initialExternalSource.sourceLabel ?? t('session.externalRestricted.defaultSource') })
            : t('workflows.triggers.guided.profile.title');
    if (!canManage) {
        if (!externalSource && !isBuiltInRestricted) return null;
        const explanation = <WarningActionBanner testID="session-external-restricted-viewer" tone="neutral"
            iconName="webhooks-logo" title={title} body={t('session.externalRestricted.viewerBody')} />;
        return Frame ? <Frame>{explanation}</Frame> : explanation;
    }
    if (!showProfileNotice && (approvalProfileId !== null || trustedUndoProfileId === undefined)) return null;

    const content = (
        <SessionExternalRestrictedBannerContent
            sessionId={props.session.id}
            metadataVersion={props.session.metadataVersion}
            serverId={props.serverId}
            approvalProfileId={approvalProfileId}
            hasExplicitStoredChoice={hasExplicitStoredChoice}
            profileNoticeTitle={showProfileNotice ? title : null}
            isBuiltInRestricted={isBuiltInRestricted}
            trustedUndoProfileId={trustedUndoProfileId}
            onTrustedUndoProfileIdChange={setTrustedUndoProfileId}
        />
    );
    return Frame ? <Frame>{content}</Frame> : content;
}, areSessionExternalRestrictedBannerPropsEqual);

type SessionExternalRestrictedBannerContentProps = Readonly<{
    sessionId: string;
    metadataVersion: number;
    serverId: string;
    approvalProfileId: string | null;
    profileNoticeTitle: string | null;
    isBuiltInRestricted: boolean;
    hasExplicitStoredChoice: boolean;
    trustedUndoProfileId: string | null | undefined;
    onTrustedUndoProfileIdChange: (profileId: string | null | undefined) => void;
}>;

const SessionExternalRestrictedBannerContent = React.memo(function SessionExternalRestrictedBannerContent(
    props: SessionExternalRestrictedBannerContentProps,
): React.ReactElement {
    const { sessionId, metadataVersion, serverId, approvalProfileId, hasExplicitStoredChoice,
        profileNoticeTitle, isBuiltInRestricted, trustedUndoProfileId } = props;
    const [pending, setPending] = React.useState<ApprovalProfileActionRequest | null>(null);
    const [issue, setIssue] = React.useState<
        | Readonly<{ kind: 'conflict'; nextProfileId: string | null }>
        | Readonly<{ kind: 'refused'; reason: string }>
        | null
    >(null);

    const sessionKey = `${serverId}:${sessionId}`;
    const lastSessionKeyRef = React.useRef(sessionKey);
    if (lastSessionKeyRef.current !== sessionKey) {
        lastSessionKeyRef.current = sessionKey;
        if (pending !== null) setPending(null);
        if (issue !== null) setIssue(null);
    }

    const { binding } = useServerCredentialAccountScopeBinding(serverId);

    const submitProfileChange = (nextProfileId: string | null) => {
        if (pending !== null || !binding) return;
        setIssue(null);
        const showRefusal = (failure: unknown) => setIssue({
            kind: 'refused',
            reason: resolveActionExecutionErrorMessage(failure, t('common.requestFailed'), { closedCodesOnly: true }),
        });
        setPending({
            binding,
            run: async (execute) => {
                try {
                    const result = await execute('session.approval_profile.set', {
                        sessionId,
                        serverId,
                        expectedMetadataRevision: metadataVersion,
                        approvalProfileId: nextProfileId,
                    });
                    if (result.ok) {
                        const undoProfileId = hasExplicitStoredChoice ? approvalProfileId : null;
                        props.onTrustedUndoProfileIdChange(nextProfileId === null ? undoProfileId : undefined);
                    } else if (isStaleSessionIntent(result)) {
                        setIssue({ kind: 'conflict', nextProfileId });
                    } else {
                        showRefusal(result);
                    }
                } catch (error) {
                    showRefusal(error);
                } finally {
                    setPending(null);
                }
            },
        });
    };

    const trustActionLabel = t('session.externalRestricted.trustAction');
    const changeDisabled = pending !== null || issue?.kind === 'conflict';
    const trustBanner: WarningActionBannerProps = {
        testID: 'session-external-restricted-banner',
        tone: 'neutral',
        iconName: 'webhooks-logo',
        title: profileNoticeTitle ?? undefined,
        actionLabel: trustActionLabel,
        actionAccessibilityLabel: trustActionLabel,
        actionTestID: 'session-external-restricted-trust',
        actionBusy: pending !== null,
        disabled: changeDisabled,
        onActionPress: () => submitProfileChange(null),
    };
    const profileNotice = approvalProfileId !== null && profileNoticeTitle !== null
        ? isBuiltInRestricted
            ? <WarningActionBanner {...trustBanner} body={t('session.externalRestricted.bannerSubtitle')} />
            : <CustomExternalProfileNotice profileId={approvalProfileId} serverId={serverId} banner={trustBanner} />
        : null;

    return (
        <View>
            {profileNotice ?? (
                <WarningActionBanner
                    testID="session-external-restricted-trusted"
                    tone="neutral"
                    chrome="none"
                    iconName="shield-check"
                    body={t('session.externalRestricted.trustedBody')}
                    {...(trustedUndoProfileId
                        ? {
                              actionLabel: t('common.undo'),
                              actionAccessibilityLabel: t('common.undo'),
                              actionTestID: 'session-external-restricted-undo',
                              actionBusy: pending !== null,
                              disabled: changeDisabled,
                              onActionPress: () => submitProfileChange(trustedUndoProfileId),
                          }
                        : {})}
                />
            )}
            {pending && <ApprovalProfileAction request={pending} />}
            {issue?.kind === 'conflict' && (
                <SessionIntentConflictLine
                    testID="session-external-restricted-conflict"
                    subject={t('workflows.triggers.guided.profile.title')}
                    onApply={() => submitProfileChange(issue.nextProfileId)}
                    onKeep={() => setIssue(null)}
                />
            )}
            {issue?.kind === 'refused' && (
                <SurfaceFreshnessLine testID="session-external-restricted-save-failed" tone="warning" reason={issue.reason} />
            )}
        </View>
    );
});

function CustomExternalProfileNotice(props: Readonly<{
    profileId: string;
    serverId: string;
    banner: WarningActionBannerProps;
}>) {
    const source = useApprovalProfiles(props.profileId, props.serverId, { demand: false });
    const profile = source.displayProfiles.find(candidate => candidate.id === props.profileId);
    return <WarningActionBanner {...props.banner} body={profile
        ? t('session.externalRestricted.profileBody', { profile: profile.name })
        : t('workflows.triggers.guided.profile.title')} />;
}
