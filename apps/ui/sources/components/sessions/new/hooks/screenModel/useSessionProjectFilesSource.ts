import type { SessionPlacementSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';

import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';

import { readSealedCopySourceMode } from './newSessionCreateAdmission';

/** The computer whose folder a start brings along, as `resolveNewSessionProjectFilesRequirement` reads it. */
export function useSessionProjectFilesSource(placement: SessionPlacementSelectionV1 | undefined) {
    const source = placement?.kind === 'machine' ? placement.projectFilesSource : undefined;
    const target = source && ('workspace' in source
        ? { serverId: source.workspace.serverId, machineId: source.workspace.controller.machineId } : source.target);
    const sourceCustodianAccountId = useServerScopedMachine(target?.serverId, target?.machineId,
        machine => machine === null ? null : machine.access?.custodian.accountId);
    const sealedCopySourceMode = useServerScopedMachine(target?.serverId, target?.machineId, readSealedCopySourceMode);
    return { target, sourceCustodianAccountId, sealedCopySourceMode };
}

/** Whose computer the person's files will be on, and that its owner can read them there. */
export function describeProjectFilesCopy(owner: string | null | undefined): string {
    return owner ? t('newSession.remoteWorkspaceWhere.copiesToOwner', { owner }) : t('newSession.remoteWorkspaceWhere.copiesToOwnerUnnamed');
}
