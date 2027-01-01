import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { approvalProfileChoiceTitle } from '@/components/approvals/ApprovalProfileSelect';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { SessionApprovalProfileSection } from '@/components/sessions/work/SessionApprovalProfileSection';
import { resolveApprovalProfileMachineDefault, useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { Modal } from '@/modal';
import { readSessionApprovalInvolvement } from '@/sync/domains/session/readSessionApprovalInvolvement';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSession, useSessionSelector } from '@/sync/store/hooks';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { t } from '@/text';
import type { PlanCardModel, PlanCardOption } from './planCardModel';

export function usePlanCardContext(sessionId: string | null, serverId: string | null | undefined, editable: boolean):
    Pick<PlanCardModel, 'lead' | 'options' | 'primary'> {
    const context = useSessionSelector(sessionId ?? '', serverId, useShallow(session => {
        if (!session) return null;
        const metadata = readSessionOwnerMetadataView(session);
        // Ask me is recorded on the Session and takes precedence over consent and permission mode.
        const primary: PlanCardModel['primary'] = readSessionApprovalInvolvement(metadata) === 'ask' ? 'save' : 'start';
        return {
            ...getSessionWorkContextParts(session, serverId),
            approvalProfileId: metadata?.approvalProfileId,
            primary,
            path: metadata?.path,
            homeDir: metadata?.homeDir,
            ownMetadata: metadata !== null,
        };
    }));
    const approvalId = context?.approvalProfileId;
    const profiles = useApprovalProfiles(approvalId, context?.ownMetadata ? serverId ?? undefined : null, {
        demand: false, machineId: context?.machineId,
    });
    const lead = context?.agentLabel ? {
        name: context.agentLabel, mark: <AgentMarkGlyph size={16} agentId={context.agentId} />,
    } : null;
    const options: PlanCardOption[] = lead ? [{ id: 'agents', value: lead.name, mark: lead.mark }] : [];
    const path = context?.path ? formatPathRelativeToHome(context.path, context.homeDir) : null;
    const place = context?.machinePhrase ?? context?.locationLabel;
    const where = [place, path].filter(Boolean).join(' · ');
    if (where) options.push({ id: 'where', value: where, ...(place ? { brief: place } : {}) });
    if (context?.ownMetadata) {
        const machineDefault = resolveApprovalProfileMachineDefault(profiles, context.machineId);
        options.push({
            id: 'approvals',
            value: approvalProfileChoiceTitle('session', approvalId ?? null, profiles.displayProfiles, machineDefault),
            onPress: editable && sessionId && serverId ? () => {
                Modal.show({ component: PlanSessionApprovalOptions, props: { sessionId, serverId },
                    chrome: { kind: 'card', title: t('session.planOutput.optionApprovals') } });
            } : undefined,
        });
    }
    return { lead, options, primary: context?.primary ?? 'start' };
}

function PlanSessionApprovalOptions({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string }>) {
    const session = useSession(sessionId, serverId);
    return session ? <SessionApprovalProfileSection session={session} serverId={serverId} /> : null;
}
