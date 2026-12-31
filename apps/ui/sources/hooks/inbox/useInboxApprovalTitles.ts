import * as React from 'react';

import { readActionApprovalSubject } from '@/components/approvals/actionApprovalPresentation';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { readApprovalArtifactTitleInput, resolveApprovalRequestTitle } from '@/components/approvals/resolveApprovalRequestTitle';
import { readAdmittedApprovalArtifactBody, type ListedOpenApproval } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { machineInventoryPresentation } from '@/sync/store/machineInventoryPresentation';
import { useServerScopedMachineRecordSelection, useSessionDisplayNameProjections } from '@/sync/store/hooks';
import { getStorage } from '@/sync/domains/state/storageStore';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { readableSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

/**
 * What each approval is called wherever the Inbox model names it (the Next bar, bulk actions, inbox.get): the title of
 * its own row. A machine or Session is named only from what this device already holds; without a name the Action's
 * title stands alone, so listing approvals never asks the Home for anything.
 */
export function useInboxApprovalTitles(
    openApprovals: readonly ListedOpenApproval[],
    failedReceipts: readonly DecryptedArtifact[],
    accountServerId: string | null,
    isRecordingVisible: (address: Readonly<{ serverId: string; sessionId: string }>) => boolean,
): ReadonlyMap<string, string> {
    const language = usePreferredLanguage();
    const requests = React.useMemo(() => {
        const titleRequest = (artifact: DecryptedArtifact, header: DecryptedArtifact['header'],
            parsed: Parameters<typeof readApprovalArtifactTitleInput>[1]) => {
            const input = readApprovalArtifactTitleInput({ header, title: artifact.title }, parsed);
            const serverId = resolveApprovalHomeServerId(header, artifact.sourceServerId ?? accountServerId) || (accountServerId ?? '');
            return { id: artifact.id, input, serverId, subject: readActionApprovalSubject({ ...input, actionId: input.actionId ?? '' }) };
        };
        return [
            ...openApprovals.map(({ artifact, header, admitted }) => titleRequest(artifact, header, admitted?.parsed ?? null)),
            ...failedReceipts.map(artifact => titleRequest(artifact, artifact.header, readAdmittedApprovalArtifactBody(artifact)?.parsed ?? null)),
        ];
    }, [openApprovals, failedReceipts, accountServerId]);
    const machineTargets = React.useMemo(() => requests.flatMap(({ subject, serverId }) =>
        subject?.kind === 'machine' ? [{ serverId, machineId: subject.id }] : []), [requests]);
    const machineNames = useServerScopedMachineRecordSelection(machineTargets, state => machineTargets.map(({ serverId, machineId }) =>
        getSettledMachineDisplayName(resolveServerScopedMachine(state, serverId, machineId),
            machineInventoryPresentation(getStorage()).home(state, serverId, 'name') ?? undefined)), true);
    const sessionAddresses = React.useMemo(() => requests.flatMap(({ subject, serverId }) => {
        const home = subject?.kind === 'session' ? subject.serverId ?? serverId : null;
        return subject?.kind === 'session' && home ? [{ serverId: home, sessionId: subject.id }] : [];
    }), [requests]);
    const sessionNames = useSessionDisplayNameProjections(sessionAddresses, readableSessionDisplayTitle);
    return React.useMemo(() => {
        const machines = new Map(machineTargets.map((target, index) => [JSON.stringify([target.serverId, target.machineId]), machineNames[index]]));
        const sessions = new Map(sessionAddresses.map((address, index) => [JSON.stringify([address.serverId, address.sessionId]),
            isRecordingVisible(address) ? sessionNames[index] : null]));
        return new Map(requests.map(({ id, input, serverId, subject }) => {
            const name = subject?.kind === 'machine' ? machines.get(JSON.stringify([serverId, subject.id]))
                : subject?.kind === 'session' ? sessions.get(JSON.stringify([subject.serverId ?? serverId, subject.id])) : null;
            return [id, resolveApprovalRequestTitle({ ...input, serverId, subject: name ?? null }).title] as const;
        }));
    }, [requests, machineTargets, machineNames, sessionAddresses, sessionNames, isRecordingVisible, language]);
}
