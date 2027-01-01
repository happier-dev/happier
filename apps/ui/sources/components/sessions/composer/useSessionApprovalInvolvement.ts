import * as React from 'react';
import { APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1, type ApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { ApprovalInvolvementControl } from '@/components/sessions/agentInput/components/ApprovalInvolvementSection';
import { isStaleSessionIntent } from '@/components/sessions/work/SessionIntentConflictLine';
import { approvalInvolvementNotes } from '@/components/settings/levels/approvalInvolvementWords';
import { useSessionApprovalConsents } from '@/hooks/approvals/useSessionApprovalConsents';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { applyPermissionModeSelection } from '@/sync/domains/permissions/permissionModeApply';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { readSessionApprovalInvolvement } from '@/sync/domains/session/readSessionApprovalInvolvement';
import type { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

/**
 * How much agents ask in a running Session. The Session's record says what counts; a choice saves the level first and
 * then stages the Agent's own mode for the next message, so a refused mode leaves the saved level standing.
 */
export function useSessionApprovalInvolvement(params: Readonly<{
    /** The owner's own composer; nobody else can change what this Session asks. */
    offered: boolean;
    session: Session;
    serverId: string | null;
    metadata: ReturnType<typeof readSessionOwnerMetadataView>;
    /** The mode the next message uses. */
    permissionMode: PermissionMode;
    execute: Parameters<typeof applyPermissionModeSelection>[0]['executeAction'];
    onFailure: (error: unknown) => void;
}>): ApprovalInvolvementControl | undefined {
    const { metadata, permissionMode, serverId, session } = params;
    const offered = params.offered && metadata !== null && serverId !== null;
    const { state: consents } = useSessionApprovalConsents(offered ? { serverId, sessionId: session.id } : null);
    // Shown while the write is on its way; the Session's record answers after it.
    const [saving, setSaving] = React.useState<ApprovalInvolvementV1 | null>(null);
    const rows = consents.status === 'ready' ? consents.rows : [];
    // The mode may still wait for the next message; the level counts with it.
    const recorded = readSessionApprovalInvolvement(metadata && { ...metadata, permissionMode }, { rows });
    const value = saving ?? recorded;
    // "Choose one here to use it instead": a profile somebody put on this Session goes. Ask me stands on top of it, and a Team's stays.
    const replacesProfile = recorded === 'own_rules' && metadata?.approvalProfileId != null && metadata.approvalProfileTeamOrGroupDerived !== true;

    const onChange = useEventCallback(async (level: ApprovalInvolvementV1) => {
        if (saving !== null || serverId === null) return;
        setSaving(level);
        try {
            const saved = await params.execute('session.approval_profile.set', {
                sessionId: session.id, serverId, expectedMetadataRevision: session.metadataVersion, approvalInvolvement: level,
                ...(replacesProfile && level !== 'ask' ? { approvalProfileId: null } : {}),
            }, { surface: 'ui', defaultSessionId: session.id, serverId });
            if (isStaleSessionIntent(saved)) {
                throw new HappyError(t('sessionIntentConflict.changed', { subject: t('leveledSettings.involvement.title') }), false);
            }
            requireActionSuccess(saved);
            const mode = APPROVAL_INVOLVEMENT_PERMISSION_MODES_V1[level];
            if (mode !== permissionMode) {
                await applyPermissionModeSelection({ sessionId: session.id, serverId, mode, applyTiming: 'next_prompt', executeAction: params.execute });
            }
        } catch (error) {
            params.onFailure(error);
        } finally {
            setSaving(null);
        }
    });

    const answered = rows.length > 0;
    return React.useMemo(() => offered ? {
        value,
        notes: approvalInvolvementNotes(value, answered),
        onChange: level => { void onChange(level); },
    } : undefined, [answered, offered, onChange, value]);
}
