import * as React from 'react';
import { View } from 'react-native';

import { isExternalRestrictedApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { ApprovalProfileAction, type ApprovalProfileActionRequest } from '@/components/approvals/ApprovalProfileAction';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

export type SessionExternalRestrictedBannerProps = Readonly<{
    session: Session;
    serverId: string;
    /** Optional human-readable external source label (e.g., "external webhook"). */
    sourceLabel?: string | null;
    /** Optional predicate to treat additional custom restricted profile IDs as restricted. */
    isRestrictedProfileId?: (approvalProfileId: string | null) => boolean;
    /** Optional outer frame (e.g., ComposerAuxiliaryFrame) applied only when the banner is visible. */
    frame?: React.ComponentType<Readonly<{ children: React.ReactNode }>>;
}>;

function areSessionExternalRestrictedBannerPropsEqual(
    prev: SessionExternalRestrictedBannerProps,
    next: SessionExternalRestrictedBannerProps,
): boolean {
    if (
        prev.serverId !== next.serverId
        || prev.sourceLabel !== next.sourceLabel
        || prev.isRestrictedProfileId !== next.isRestrictedProfileId
        || prev.frame !== next.frame
        || prev.session.id !== next.session.id
        || prev.session.metadataVersion !== next.session.metadataVersion
    ) {
        return false;
    }
    const prevApprovalProfileId = readSessionOwnerMetadataView(prev.session)?.approvalProfileId ?? null;
    const nextApprovalProfileId = readSessionOwnerMetadataView(next.session)?.approvalProfileId ?? null;
    if (prevApprovalProfileId !== nextApprovalProfileId) {
        return false;
    }
    const prevCanManage = isSessionAccessOwner(prev.session.access, prev.session.accessLevel);
    const nextCanManage = isSessionAccessOwner(next.session.access, next.session.accessLevel);
    return prevCanManage === nextCanManage;
}

/**
 * Calm Session notice banner for Sessions bound to the built-in `"External / Restricted"`
 * Approval Profile (or another restricted external profile). Offers a person-only
 * `"Trust thread"` shortcut with a small inline confirmation and one-line `"Undo"`,
 * routing strictly through the existing `session.approval_profile.set` Action.
 *
 * Mounts zero approval-profile subscriptions or DOM when inactive.
 */
export const SessionExternalRestrictedBanner = React.memo(function SessionExternalRestrictedBanner(
    props: SessionExternalRestrictedBannerProps,
): React.ReactElement | null {
    const metadata = readSessionOwnerMetadataView(props.session);
    const approvalProfileId = metadata?.approvalProfileId ?? null;
    const isRestricted = isExternalRestrictedApprovalProfileIdV1(approvalProfileId)
        || props.isRestrictedProfileId?.(approvalProfileId) === true;

    const [trustedUndoProfileId, setTrustedUndoProfileId] = React.useState<string | null>(null);

    // Reset local undo state when switching to a different Session.
    const sessionKey = `${props.serverId}:${props.session.id}`;
    const lastSessionKeyRef = React.useRef(sessionKey);
    if (lastSessionKeyRef.current !== sessionKey) {
        lastSessionKeyRef.current = sessionKey;
        if (trustedUndoProfileId !== null) setTrustedUndoProfileId(null);
    }

    if (!isRestricted && trustedUndoProfileId === null) {
        return null;
    }

    const canManage = isSessionAccessOwner(props.session.access, props.session.accessLevel);
    const content = (
        <SessionExternalRestrictedBannerContent
            sessionId={props.session.id}
            metadataVersion={props.session.metadataVersion}
            serverId={props.serverId}
            approvalProfileId={approvalProfileId}
            canManage={canManage}
            isRestricted={isRestricted}
            sourceLabel={props.sourceLabel}
            trustedUndoProfileId={trustedUndoProfileId}
            onTrustedUndoProfileIdChange={setTrustedUndoProfileId}
        />
    );
    const Frame = props.frame;
    return Frame ? <Frame>{content}</Frame> : content;
}, areSessionExternalRestrictedBannerPropsEqual);

type SessionExternalRestrictedBannerContentProps = Readonly<{
    sessionId: string;
    metadataVersion: number;
    serverId: string;
    approvalProfileId: string | null;
    canManage: boolean;
    isRestricted: boolean;
    sourceLabel?: string | null;
    trustedUndoProfileId: string | null;
    onTrustedUndoProfileIdChange: (profileId: string | null) => void;
}>;

const SessionExternalRestrictedBannerContent = React.memo(function SessionExternalRestrictedBannerContent(
    props: SessionExternalRestrictedBannerContentProps,
): React.ReactElement {
    const { sessionId, metadataVersion, serverId, approvalProfileId, canManage, isRestricted, trustedUndoProfileId } = props;
    const [confirmingTrust, setConfirmingTrust] = React.useState(false);
    const [pending, setPending] = React.useState<ApprovalProfileActionRequest | null>(null);
    const [saveFailed, setSaveFailed] = React.useState(false);

    const sessionKey = `${serverId}:${sessionId}`;
    const lastSessionKeyRef = React.useRef(sessionKey);
    if (lastSessionKeyRef.current !== sessionKey) {
        lastSessionKeyRef.current = sessionKey;
        if (confirmingTrust) setConfirmingTrust(false);
        if (pending !== null) setPending(null);
        if (saveFailed) setSaveFailed(false);
    }

    const { binding } = useServerCredentialAccountScopeBinding(serverId);

    const submitProfileChange = (nextProfileId: string | null, previousRestrictedId: string | null) => {
        if (pending !== null || !binding) return;
        setSaveFailed(false);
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
                        setConfirmingTrust(false);
                        props.onTrustedUndoProfileIdChange(nextProfileId === null ? previousRestrictedId : null);
                    } else {
                        setSaveFailed(true);
                    }
                } catch {
                    setSaveFailed(true);
                } finally {
                    setPending(null);
                }
            },
        });
    };

    const sourcePhrase = props.sourceLabel?.trim() || t('session.externalRestricted.defaultSource');
    const restrictedBody = t('session.externalRestricted.bannerBody', { source: sourcePhrase });
    const trustActionLabel = t('session.externalRestricted.trustAction');

    return (
        <View>
            {isRestricted && confirmingTrust ? (
                <WarningActionBanner
                    testID="session-external-restricted-confirm"
                    tone="neutral"
                    iconName="shield-check"
                    title={t('session.externalRestricted.confirmTitle')}
                    body={t('session.externalRestricted.confirmBody')}
                    actionLabel={trustActionLabel}
                    actionAccessibilityLabel={trustActionLabel}
                    actionTestID="session-external-restricted-confirm-apply"
                    actionBusy={pending !== null}
                    disabled={pending !== null}
                    onActionPress={() => submitProfileChange(null, approvalProfileId)}
                    secondaryActions={[
                        {
                            key: 'cancel',
                            label: t('common.cancel'),
                            accessibilityLabel: t('common.cancel'),
                            testID: 'session-external-restricted-confirm-cancel',
                            disabled: pending !== null,
                            variant: 'quiet',
                            onPress: () => setConfirmingTrust(false),
                        },
                    ]}
                />
            ) : isRestricted ? (
                <WarningActionBanner
                    testID="session-external-restricted-banner"
                    tone="neutral"
                    iconName="shield-check"
                    body={restrictedBody}
                    {...(canManage
                        ? {
                              actionLabel: trustActionLabel,
                              actionAccessibilityLabel: trustActionLabel,
                              actionTestID: 'session-external-restricted-trust',
                              actionBusy: pending !== null,
                              disabled: pending !== null,
                              onActionPress: () => {
                                  setSaveFailed(false);
                                  setConfirmingTrust(true);
                              },
                          }
                        : {})}
                />
            ) : (
                <WarningActionBanner
                    testID="session-external-restricted-trusted"
                    tone="neutral"
                    chrome="none"
                    iconName="shield-check"
                    body={t('session.externalRestricted.trustedBody')}
                    {...(canManage && trustedUndoProfileId
                        ? {
                              actionLabel: t('common.undo'),
                              actionAccessibilityLabel: t('common.undo'),
                              actionTestID: 'session-external-restricted-undo',
                              actionBusy: pending !== null,
                              disabled: pending !== null,
                              onActionPress: () => submitProfileChange(trustedUndoProfileId, null),
                          }
                        : {})}
                />
            )}
            {pending && <ApprovalProfileAction request={pending} />}
            {saveFailed && (
                <SurfaceFreshnessLine
                    testID="session-external-restricted-save-failed"
                    tone="warning"
                    reason={t('workflows.triggers.guided.profile.saveFailed')}
                />
            )}
        </View>
    );
});
