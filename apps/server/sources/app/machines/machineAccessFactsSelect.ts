import { ACCOUNT_DISPLAY_PROFILE_SELECT } from '@/app/account/profile/accountDisplayProfile';
import { machineGrantRelationsSelect } from './machineGrantRelationsSelect';

export const MACHINE_RESOURCE_FACTS_SELECT = {
    id: true, kind: true, accountId: true, accessClass: true, metadata: true, metadataVersion: true,
    managedResource: { select: { custodianAccountId: true, controllerMachineId: true, observation: true } },
    daemonState: true, daemonStateVersion: true, dataEncryptionKey: true,
    installationId: true, active: true, lastActiveAt: true, revokedAt: true, replacedByMachineId: true,
    operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true,
    account: { select: { ...ACCOUNT_DISPLAY_PROFILE_SELECT, encryptionMode: true, status: true } },
} as const;

export function machineAccessGrantRelationsSelect(actorAccountId?: string) {
    const { grants } = machineGrantRelationsSelect(actorAccountId);
    return { grants: { ...grants,
        ...(actorAccountId === undefined ? {} : { where: { ...grants.where,
            machine: { accountId: { not: actorAccountId } },
        } }),
        select: { ...grants.select,
            account: { select: { status: true, ...ACCOUNT_DISPLAY_PROFILE_SELECT } },
            team: { select: { ...grants.select.team.select, name: true } },
            teamGroup: { select: { ...grants.select.teamGroup.select, name: true } },
        },
    } } as const;
}

export const MACHINE_ACCESS_FACTS_SELECT = { ...MACHINE_RESOURCE_FACTS_SELECT, ...machineAccessGrantRelationsSelect() } as const;

/** Same current Machine graph for exact Session binding and Machine admission. */
export function buildMachineAdmissionFactsSelect(actorAccountId: string) {
    return { ...MACHINE_RESOURCE_FACTS_SELECT, ...machineAccessGrantRelationsSelect(actorAccountId) } as const;
}
