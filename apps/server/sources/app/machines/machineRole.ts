import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Prisma } from '@prisma/client';
import type { MachineAccessClassV1, MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { projectResourceGrantRows, iterateResourceGrantPrincipalAccountIdsFromFacts } from '@/app/teams/resourceGrantAccess';
import { machineGrantRelationsSelect } from './machineGrantRelationsSelect';
export { machineGrantRelationsSelect } from './machineGrantRelationsSelect';
import { isEffectiveTeamMembership } from '@/app/teams/memberships/effectiveMembership';
import { isEffectiveTeamGroupMembership } from '@/app/teams/groups/effectiveGroupMembership';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { inheritManagedControllerRole } from './managed/managedRole';
import type { MachineAdmissionFacts as MachineAdmissionStorageFacts } from './machineAccess';
type MachineAdmissionFacts = MachineAdmissionStorageFacts & ReturnType<typeof projectResourceGrantRows<MachineAdmissionStorageFacts['grants'][number]>>;

// Bulk role maps need current permission facts, not Machine content or key material.
export const MACHINE_PERMISSION_FACTS_SELECT = {
    id: true, kind: true, accountId: true, installationId: true, accessClass: true,
    managedResource: { select: { custodianAccountId: true, controllerMachineId: true } },
    account: { select: { status: true } },
    ...machineGrantRelationsSelect(),
} as const;
type MachinePermissionRow = Prisma.MachineGetPayload<{ select: typeof MACHINE_PERMISSION_FACTS_SELECT }>;
export type MachinePermissionFacts = MachinePermissionRow & ReturnType<typeof projectResourceGrantRows<MachinePermissionRow['grants'][number]>>;

export function buildMachineActorPermissionFactsSelect(actorAccountId: string) {
    return { ...MACHINE_PERMISSION_FACTS_SELECT, ...machineGrantRelationsSelect(actorAccountId) } as const;
}

/** Bulk permission facts and controller closure shared by roles and access-source effects. */
export async function readMachineRoleGraphForMachinesInTx(tx: Tx, machineIds: readonly string[], accountIds: readonly string[]): Promise<Map<string, MachinePermissionFacts>> {
    const byId = new Map<string, MachinePermissionFacts>();
    const actorAccountId = accountIds.length === 1 ? accountIds[0] : undefined;
    const select = actorAccountId === undefined ? MACHINE_PERMISSION_FACTS_SELECT : buildMachineActorPermissionFactsSelect(actorAccountId);
    // Nine relation-projection bindings, including managedResource;
    // singleton reads add actor predicates to grants, membership, and self-restrictions.
    for (const ids of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 1, fixedBindings: actorAccountId === undefined ? 9 : 13 })) {
        const rows = await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: withMachineContentSelect(select) }).then(decodeMachineStoredContent);
        for (const row of rows) byId.set(row.id, { ...row, ...projectResourceGrantRows(row.grants) });
    }
    return readMachineRoleGraphInTx(tx, [...byId.values()], accountIds);
}

export type Contribution = Readonly<{
    grantId: string;
    principal: PrincipalRefV1;
    level: 'view' | 'admin';
    accessClass: MachineAccessClassV1;
    /** Team and Account names remain server-readable; Group names do not. */
    displayName: string | null;
    /** Opaque stored Group label, projected only by the recipient-facing roster. */
    groupNameSerialized?: string;
    selfRestrictedAccounts?: ReadonlySet<string>;
    accountIds: readonly string[];
}>;

function projectMemberRestrictions(
    restrictions: readonly Readonly<{ teamMembershipId: string }>[],
    members: readonly Readonly<{ id: string; accountId: string }>[],
): ReadonlySet<string> | undefined {
    if (restrictions.length === 0) return undefined;
    const restrictedIds = new Set(restrictions.map(restriction => restriction.teamMembershipId));
    return new Set(members.filter(member => restrictedIds.has(member.id)).map(member => member.accountId));
}

export function contributions(row: MachinePermissionFacts | MachineAdmissionFacts): Contribution[] {
    return [
        ...row.accountGrants.map(grant => ({ grantId: grant.id, principal: { kind: 'account' as const, accountId: grant.accountId },
            level: grant.accessLevel, accessClass: grant.accessClass,
            selfRestrictedAccounts: grant.accountSelfRestricted ? new Set([grant.accountId]) : undefined,
            displayName: resolveAccountDisplayLabelV1('name' in grant.account ? grant.account : {}),
            accountIds: [...iterateResourceGrantPrincipalAccountIdsFromFacts({ kind: 'account', accountId: grant.accountId,
                active: grant.account.status === 'active' })] })),
        ...row.teamGrants.map(grant => ({
            grantId: grant.id, principal: { kind: 'team' as const, teamId: grant.teamId }, level: grant.accessLevel, accessClass: grant.accessClass,
            displayName: 'name' in grant.team ? grant.team.name : null,
            selfRestrictedAccounts: projectMemberRestrictions(grant.memberRestrictions, grant.team.memberships),
            accountIds: [...iterateResourceGrantPrincipalAccountIdsFromFacts({ kind: 'team', memberships: grant.team.memberships.map(member => ({
                accountId: member.accountId, role: member.role, effective: isEffectiveTeamMembership({
                    accountStatus: member.account.status, membershipStatus: member.status, teamArchivedAt: grant.team.archivedAt,
                }),
            })) })],
        })),
        ...row.groupGrants.map(grant => {
            const members = grant.teamGroup.memberships.map(({ teamMembership }) => teamMembership);
            return { grantId: grant.id, principal: { kind: 'group' as const, teamId: grant.teamGroup.teamId, groupId: grant.teamGroupId },
                level: grant.accessLevel, accessClass: grant.accessClass,
                displayName: null, groupNameSerialized: 'name' in grant.teamGroup ? grant.teamGroup.name : undefined,
                selfRestrictedAccounts: projectMemberRestrictions(grant.memberRestrictions, members),
                accountIds: [...iterateResourceGrantPrincipalAccountIdsFromFacts({ kind: 'group', memberships: members.map(member => ({
                    accountId: member.accountId, effective: isEffectiveTeamGroupMembership({
                        accountStatus: member.account.status, membershipStatus: member.status,
                        teamArchivedAt: grant.teamGroup.team.archivedAt, groupArchivedAt: grant.teamGroup.archivedAt,
                    }),
                })) })],
            };
        }),
    ];
}
export function readMachineCustodianRole(row: Pick<MachinePermissionFacts, 'accountId' | 'account'>,
    actorAccountId: string): 'manage' | null {
    return row.accountId === actorAccountId && row.account.status === 'active' ? 'manage' : null;
}

/** Encrypted Machine content follows its own grants. Controller roles still govern lifecycle. */
export function requiresDirectMachineContentGrant(encryptionMode: 'plain' | 'e2ee' | null): boolean {
    return encryptionMode === 'e2ee';
}

export function buildDirectGrantRoles(sources: readonly Contribution[]): Map<string, MachineAccessRoleV1> {
    const directByAccount = new Map<string, MachineAccessRoleV1>();
    for (const source of sources) {
        const role: MachineAccessRoleV1 = source.level === 'admin' ? 'manage' : 'use';
        for (const accountId of source.accountIds) {
            if (role === 'manage' || !directByAccount.has(accountId)) {
                directByAccount.set(accountId, role);
            }
        }
    }
    return directByAccount;
}

/** Acquire the controller closure in sets. Repeated/cyclic references are read once. */
export async function readMachineRoleGraphInTx(tx: Tx, machines: readonly MachinePermissionFacts[], accountIds: readonly string[]) {
    const graph = new Map(machines.map(row => [row.id, row]));
    const visited = new Set(graph.keys());
    let pending = machines.flatMap(row => row.managedResource?.controllerMachineId ? [row.managedResource.controllerMachineId] : []);
    while (pending.length > 0) {
        const ids = [...new Set(pending)].filter(id => !visited.has(id));
        if (ids.length === 0) break;
        for (const id of ids) visited.add(id);
        pending = [];
        const select = accountIds.length === 1 ? buildMachineActorPermissionFactsSelect(accountIds[0]) : MACHINE_PERMISSION_FACTS_SELECT;
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: accountIds.length === 1 ? 13 : 9 })) {
            const rows = await tx.machine.findMany({ where: { id: { in: [...chunk] } }, select: withMachineContentSelect(select) }).then(decodeMachineStoredContent);
            for (const row of rows) {
                graph.set(row.id, { ...row, ...projectResourceGrantRows(row.grants) });
                if (row.managedResource?.controllerMachineId) pending.push(row.managedResource.controllerMachineId);
            }
        }
    }
    return graph;
}

/** Least fixed point: only actual owner/guest grants seed Manage, including in cycles. */
export function projectMachineRoles(graph: ReadonlyMap<string, MachinePermissionFacts>, accountIds: readonly string[],
    overrides?: ReadonlyMap<string, readonly Contribution[]>): Map<string, Map<string, MachineAccessRoleV1 | null>> {
    const roles = new Map<string, Map<string, MachineAccessRoleV1 | null>>();
    for (const [id, row] of graph) {
        const directByAccount = row.kind === 'persistent'
            ? buildDirectGrantRoles(overrides?.get(id) ?? contributions(row))
            : null;
        const machineRoles = new Map<string, MachineAccessRoleV1 | null>();
        for (const accountId of accountIds) {
            if (row.accountId === accountId) {
                machineRoles.set(accountId, readMachineCustodianRole(row, accountId));
            } else {
                machineRoles.set(accountId, directByAccount?.get(accountId) ?? null);
            }
        }
        roles.set(id, machineRoles);
    }
    return inheritMachineRoles(graph, roles, accountIds);
}

/** Current credential custody follows the same effective grant sources as Machine roles. */
export function projectEffectiveMachineAccessClasses(
    graph: ReadonlyMap<string, MachinePermissionFacts>,
    roles: ReadonlyMap<string, ReadonlyMap<string, MachineAccessRoleV1 | null>>,
    sources: ReadonlyMap<string, readonly Contribution[]> = new Map([...graph].map(([id, row]) => [id, contributions(row)])),
): Map<string, Map<string, MachineAccessClassV1>> {
    const classes = new Map<string, Map<string, MachineAccessClassV1>>();
    for (const [machineId, row] of graph) {
        const byAccount = new Map<string, MachineAccessClassV1>();
        for (const [accountId, role] of roles.get(machineId) ?? []) {
            if (!role) continue;
            const visited = new Set<string>();
            let scope: MachinePermissionFacts | undefined = row;
            let effective: MachineAccessClassV1 = 'full';
            while (scope && !visited.has(scope.id)) {
                visited.add(scope.id);
                if (scope.accessClass === 'restricted' || (scope.accountId !== accountId
                    && (sources.get(scope.id) ?? []).some(source => (source.accessClass === 'restricted'
                        || source.selfRestrictedAccounts?.has(accountId)) && source.accountIds.includes(accountId)))) {
                    effective = 'restricted';
                    break;
                }
                const controllerId: string | null | undefined = scope.managedResource?.controllerMachineId;
                scope = scope.accountId !== accountId && scope.kind === 'persistent' && controllerId
                    && roles.get(controllerId)?.get(accountId) === 'manage' ? graph.get(controllerId) : undefined;
            }
            byAccount.set(accountId, effective);
        }
        classes.set(machineId, byAccount);
    }
    return classes;
}

/** Workload authority is the Team grant itself, never one member's personal grant. */
export function projectMachineTeamRoles(graph: ReadonlyMap<string, MachinePermissionFacts>, teamId: string): Map<string, MachineAccessRoleV1 | null> {
    const roles = new Map([...graph].map(([id, row]) => {
        const grant = row.kind === 'persistent' ? row.teamGrants.find(candidate => candidate.teamId === teamId
            && candidate.team.archivedAt === null) : undefined;
        const role: MachineAccessRoleV1 | null = grant ? grant.accessLevel === 'admin' ? 'manage' : 'use' : null;
        return [id, new Map([[teamId, role]])];
    }));
    return new Map([...inheritMachineRoles(graph, roles, [teamId])].map(([id, map]) => [id, map.get(teamId) ?? null]));
}

function inheritMachineRoles(graph: ReadonlyMap<string, MachinePermissionFacts>,
    roles: Map<string, Map<string, MachineAccessRoleV1 | null>>, accountIds: readonly string[]) {
    const children = new Map<string, string[]>();
    const pending: Array<Readonly<{ machineId: string; accountId: string }>> = [];
    for (const [id, row] of graph) {
        const controller = row.managedResource?.controllerMachineId;
        if (controller && row.kind === 'persistent') {
            const siblings = children.get(controller) ?? [];
            siblings.push(id);
            children.set(controller, siblings);
        }
        for (const accountId of accountIds) if (roles.get(id)?.get(accountId) === 'manage') pending.push({ machineId: id, accountId });
    }
    for (let index = 0; index < pending.length; index += 1) {
        const { machineId, accountId } = pending[index];
        for (const id of children.get(machineId) ?? []) {
            const current = roles.get(id)!.get(accountId) ?? null;
            const role = inheritManagedControllerRole(roles.get(machineId)?.get(accountId) ?? null, current);
            if (role === current) continue;
            roles.get(id)!.set(accountId, role);
            pending.push({ machineId: id, accountId });
        }
    }
    return roles;
}

/** Every stored controller → enrolled guest edge reachable from `machineIds`, read once per level. */
export async function readManagedGuestEdgesInTx(tx: Tx, machineIds: readonly string[]): Promise<Map<string, string[]>> {
    const guestsByController = new Map<string, string[]>();
    const visited = new Set(machineIds);
    let pending = [...visited];
    while (pending.length > 0) {
        const next: string[] = [];
        // SQLite's Prisma query binds its default LIMIT and OFFSET.
        for (const ids of portableQueryChunks({ values: pending, bindingsPerValue: 1, fixedBindings: 2 })) {
            const guests = await tx.managedMachine.findMany({ where: { controllerMachineId: { in: [...ids] }, enrolledMachineId: { not: null } },
                select: { controllerMachineId: true, enrolledMachineId: true } });
            for (const guest of guests) {
                if (!guest.enrolledMachineId || !guest.controllerMachineId) continue;
                let list = guestsByController.get(guest.controllerMachineId);
                if (!list) {
                    list = [];
                    guestsByController.set(guest.controllerMachineId, list);
                }
                list.push(guest.enrolledMachineId);
                if (!visited.has(guest.enrolledMachineId)) { visited.add(guest.enrolledMachineId); next.push(guest.enrolledMachineId); }
            }
        }
        pending = next;
    }
    return guestsByController;
}

/** The Machines reachable from `machineIds` through already-read controller edges. */
export function closeOverManagedGuests(machineIds: readonly string[], guestsByController: ReadonlyMap<string, readonly string[]>): string[] {
    const result = new Set(machineIds);
    const pending = [...result];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
        for (const guest of guestsByController.get(id) ?? []) if (!result.has(guest)) { result.add(guest); pending.push(guest); }
    }
    return [...result].sort();
}

/** Candidate discovery and grant/membership effects follow the same stored controller edges. */
export async function expandMachineIdsWithManagedGuestsInTx(tx: Tx, machineIds: readonly string[]): Promise<string[]> {
    return closeOverManagedGuests(machineIds, await readManagedGuestEdgesInTx(tx, machineIds));
}
