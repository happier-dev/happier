import { isDeepStrictEqual } from 'node:util';
import type { MachineAccessClassV1, MachineAccessRoleV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1 } from '@happier-dev/protocol/changes';

import { acquireAccountChangePublicationLocksInTx, markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { publishAutomationAssignmentResidencyChangesInTx } from "@/app/automations/automationChangePublisher";
import { afterTx, inTx, type Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";
import { recordMachineAccessWithdrawalOnStoppedSessions } from "@/app/presence/sessionPublisherPresence";
import { dispatchMachineAccessLossCustody, endSignInWithoutFullMachineAccess } from "./machineAccessCustody";
import { contributions, expandMachineIdsWithManagedGuestsInTx, projectEffectiveMachineAccessClasses, projectMachineRoles, readMachineRoleGraphForMachinesInTx, type Contribution } from './machineRole';
import { readMachineAudienceAccountIdsForMachinesInTx } from './machineRecipientWork';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import {
    listMachineCandidatesInTx,
    resolveEffectiveMachineAccessForMachinesInTx,
} from "./machineAccess";

import { clearRequesterSignInRenewalInTx, publishRequesterSignInRenewalInTx } from '@/app/session/secretGrants/requesterSignInRenewal';
import { publishPlainGuestInputWakeForAccessChangeInTx } from '@/app/session/pending/publishPendingMutation';
import { deleteSessionRequesterSignInGrantsInTx } from '@/app/session/secretGrants/requesterSignInGrant';
import { retireSessionProjectGrantsForChangedMachineAccessInTx } from '@/app/session/secretGrants/sessionProjectGrantRecord';

const captured = Symbol("Machine access impact");

/** Account erasure follows retained grants, including grants authored on foreign Machines. */
export async function readMachineAccessGrantsForAccountErasureInTx(tx: Tx, accountId: string): Promise<string[]> {
    const owned = await tx.machine.findMany({ where: { accountId }, select: { id: true } });
    const received = await tx.machineGrant.findMany({ where: { accountId }, select: { machineId: true } });
    const authored = await tx.machineGrant.findMany({ where: { createdByAccountId: accountId }, select: { machineId: true } });
    return [...new Set([...owned.map(machine => machine.id), ...received.map(grant => grant.machineId),
        ...authored.map(grant => grant.machineId)])];
}

interface MachineAccessProjection {
    readonly role: MachineAccessRoleV1 | null;
    readonly effectiveAccessClass: MachineAccessClassV1 | null;
    readonly sources: ReadonlySet<Readonly<{ principal: PrincipalRefV1; accessClass?: MachineAccessClassV1; selfRestricted?: boolean }>>;
}

function projectMachineAccessProjections(
    machineIds: readonly string[],
    accountIds: readonly string[],
    roles: ReturnType<typeof projectMachineRoles>,
    sources: ReadonlyMap<string, readonly Contribution[]>,
    classes: ReturnType<typeof projectEffectiveMachineAccessClasses>,
): Map<string, Map<string, MachineAccessProjection>> {
    const accountIdSet = new Set(accountIds);
    const projections = new Map<string, Map<string, MachineAccessProjection>>();
    for (const machineId of machineIds) {
        const sourcesByAccount = new Map<string, Set<Readonly<{ principal: PrincipalRefV1; accessClass?: MachineAccessClassV1; selfRestricted?: boolean }>>>();
        for (const source of sources.get(machineId) ?? []) {
            const seenAccounts = source.accountIds.length > 1 ? new Set<string>() : null;
            for (const accountId of source.accountIds) {
                if (!accountIdSet.has(accountId)) continue;
                if (seenAccounts) {
                    if (seenAccounts.has(accountId)) continue;
                    seenAccounts.add(accountId);
                }
                let accountSources = sourcesByAccount.get(accountId);
                if (!accountSources) {
                    accountSources = new Set();
                    sourcesByAccount.set(accountId, accountSources);
                }
                accountSources.add({
                    principal: source.principal,
                    accessClass: source.accessClass,
                    selfRestricted: source.selfRestrictedAccounts?.has(accountId) ?? false,
                });
            }
        }
        const machineRoles = roles.get(machineId);
        const machineClasses = classes.get(machineId);
        const byAccount = new Map<string, MachineAccessProjection>();
        for (const accountId of accountIds) {
            byAccount.set(accountId, {
                role: machineRoles?.get(accountId) ?? null,
                effectiveAccessClass: machineClasses?.get(accountId) ?? null,
                sources: sourcesByAccount.get(accountId) ?? new Set(),
            });
        }
        projections.set(machineId, byAccount);
    }
    return projections;
}

async function readMachineAccessProjectionsInTx(tx: Tx, machineIds: readonly string[], accountIds: readonly string[]): Promise<Map<string, Map<string, MachineAccessProjection>>> {
    const graph = await readMachineRoleGraphForMachinesInTx(tx, machineIds, accountIds);
    const sources = new Map([...graph].map(([id, row]) => [id, contributions(row)]));
    const roles = projectMachineRoles(graph, accountIds, sources);
    const classes = projectEffectiveMachineAccessClasses(graph, roles, sources);
    return projectMachineAccessProjections(machineIds, accountIds, roles, sources, classes);
}

/** Transaction-local structural before-state, never persisted or supplied by a caller over transport. */
export interface MachineAccessImpact {
    readonly [captured]: Readonly<{
        tx: Tx;
        accountId: string;
        machines: ReadonlyMap<string, MachineAccessProjection>;
    }>;
}

async function readMachineManageRecipientsInTx(tx: Tx, machineIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const audiences = await readMachineAudienceAccountIdsForMachinesInTx(tx, machineIds);
    const accountIds = [...new Set([...audiences.values()].flat())];
    const current = await resolveEffectiveMachineAccessForMachinesInTx(tx, { machineIds, accountIds });
    return new Map([...audiences].map(([id, recipients]) => [id, recipients.filter(accountId => current.get(id)?.get(accountId) === 'manage')]));
}

/**
 * A member's first post-quantum Account key makes the Machine keys owed to them deliverable.
 * Wake the Manage holders of every Machine another person shares with them, through the
 * recipient-access change their daemons already prepare keys from (Sessions use
 * publishSessionRecipientReadinessWake). Run after the Account mutation commits.
 */
export async function publishMachineRecipientReadinessWake(accountId: string): Promise<void> {
    await inTx(async (tx: Tx) => {
        const candidates = await listMachineCandidatesInTx(tx, accountId);
        const shared: string[] = [];
        for (const ids of portableQueryChunks({ values: candidates, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.machine.findMany({ where: { id: { in: [...ids] }, accountId: { not: accountId }, revokedAt: null },
                select: { id: true } });
            for (const row of rows) shared.push(row.id);
        }
        if (shared.length === 0) return;
        const managers = await readMachineManageRecipientsInTx(tx, shared);
        const publications = new Map(shared.flatMap(machineId => {
            const recipients = managers.get(machineId) ?? [];
            return recipients.length > 0 ? [[machineId, recipients] as const] : [];
        }));
        if (publications.size === 0) return;
        await acquireAccountChangePublicationLocksInTx(tx, [...new Set([...publications.values()].flat())]);
        await markAccountProjectionChanges(tx, MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1, publications);
    });
}

/** Pure complete publication/lifecycle census before an enclosing membership mutation. */
export async function readMachineAccessImpactPublicationAudienceInTx(
    tx: Tx, input: Readonly<{ machineIds: readonly string[]; accountIds: readonly string[] }>,
): Promise<readonly string[]> {
    const machineIds = await expandMachineIdsWithManagedGuestsInTx(tx, input.machineIds);
    const accountIds = new Set(input.accountIds);
    for (const ids of portableQueryChunks({ values: machineIds, bindingsPerValue: 1 })) {
        const machines = await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: { accountId: true } });
        for (const machine of machines) accountIds.add(machine.accountId);
    }
    for (const recipients of (await readMachineManageRecipientsInTx(tx, machineIds)).values()) {
        for (const accountId of recipients) accountIds.add(accountId);
    }
    return [...accountIds].sort();
}

export async function captureMachineAccessImpactsInTx(
    tx: Tx,
    input: Readonly<{
        machineIds: readonly string[];
        accountIds: readonly string[];
        expandedMachineIds?: readonly string[];
    }>,
): Promise<ReadonlyMap<string, MachineAccessImpact>> {
    const accountIds = [...new Set(input.accountIds)];
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, { includeSingleAccount: true });
    const machineIds = input.expandedMachineIds
        ? [...input.expandedMachineIds]
        : await expandMachineIdsWithManagedGuestsInTx(tx, input.machineIds);
    const access = accountIds.length === 0 || machineIds.length === 0
        ? new Map<string, Map<string, MachineAccessProjection>>()
        : await readMachineAccessProjectionsInTx(tx, machineIds, accountIds);
    return new Map(accountIds.map(accountId => [accountId, {
        [captured]: { tx, accountId, machines: new Map(machineIds.map(machineId => [machineId, access.get(machineId)!.get(accountId)!])) },
    }]));
}

export interface AppliedMachineAccessImpactsWithPostState {
    readonly changedAccountIds: readonly string[];
    readonly revokedAccountIds: readonly string[];
    readonly roles: ReadonlyMap<string, ReadonlyMap<string, MachineAccessRoleV1 | null>>;
    readonly sources: ReadonlyMap<string, ReturnType<typeof contributions>>;
}

/**
 * One grant/membership transition producer. The canonical Machine access owner
 * supplies both unions; only their final difference can revoke sockets. Session
 * history and AccessKey material remain intact. Socket eviction is an access
 * consequence, not a claim that a runtime or process has settled.
 */
export async function applyMachineAccessImpactsInTx(
    tx: Tx,
    input: Readonly<{
        impacts: Iterable<MachineAccessImpact>;
        grantRosterChanged?: boolean;
    }>,
): Promise<Readonly<{ changedAccountIds: readonly string[]; revokedAccountIds: readonly string[] }>> {
    const { changedAccountIds, revokedAccountIds } = await applyMachineAccessImpactsWithPostStateInTx(tx, input);
    return { changedAccountIds, revokedAccountIds };
}

/** Same canonical transition producer, also exposing its computed post-mutation role graph. */
export async function applyMachineAccessImpactsWithPostStateInTx(
    tx: Tx,
    input: Readonly<{
        impacts: Iterable<MachineAccessImpact>;
        grantRosterChanged?: boolean;
    }>,
): Promise<AppliedMachineAccessImpactsWithPostState> {
    const beforeByMachine = new Map<string, Map<string, MachineAccessProjection>>();
    for (const wrapper of input.impacts) {
        const impact = wrapper[captured];
        if (impact.tx !== tx) throw new Error("Machine access impact must be applied in its capture transaction");
        for (const [machineId, beforeAccess] of impact.machines) {
            const before = beforeByMachine.get(machineId) ?? new Map<string, MachineAccessProjection>();
            before.set(impact.accountId, beforeAccess);
            beforeByMachine.set(machineId, before);
        }
    }
    if (beforeByMachine.size === 0) return { changedAccountIds: [], revokedAccountIds: [], roles: new Map(), sources: new Map() };

    const machineIds = [...beforeByMachine.keys()];
    const accountIds = [...new Set([...beforeByMachine.values()].flatMap(before => [...before.keys()]))];
    const audiences = await readMachineAudienceAccountIdsForMachinesInTx(tx, machineIds);
    const allAccountIds = [...new Set([...accountIds, ...[...audiences.values()].flat()])];
    const graph = await readMachineRoleGraphForMachinesInTx(tx, machineIds, allAccountIds);
    const sources = new Map([...graph].map(([id, row]) => [id, contributions(row)]));
    const roles = projectMachineRoles(graph, allAccountIds, sources);
    const classes = projectEffectiveMachineAccessClasses(graph, roles, sources);
    const after = projectMachineAccessProjections(machineIds, accountIds, roles, sources, classes);
    const managers = new Map([...audiences].map(([id, recipients]) => [id, recipients.filter(accountId => roles.get(id)?.get(accountId) === 'manage')]));
    const changedAccountIds = new Set<string>();
    const revokedAccountIds = new Set<string>();
    const publications: Array<{ machineId: string; recipients: string[]; revoked: Set<string>; narrowed: Set<string> }> = [];
    const retiredProjectAccountsByMachine = new Map<string, Set<string>>();
    const residencyChanges: string[] = [];
    const fullEnded = new Map<string, string[]>();
    const fullRestored = new Map<string, string[]>();
    const restrictedAfterFull = new Map<string, string[]>();
    for (const [machineId, before] of beforeByMachine) {
        const changed = new Set<string>();
        const revoked = new Set<string>();
        const narrowed = new Set<string>();
        let residencyChanged = input.grantRosterChanged === true;
        for (const [accountId, beforeAccess] of before) {
            const afterAccess = after.get(machineId)!.get(accountId)!;
            const beforeRole = beforeAccess.role;
            const afterRole = afterAccess.role;
            if (isDeepStrictEqual(beforeAccess, afterAccess)) continue;
            residencyChanged = true;
            if (beforeAccess.effectiveAccessClass === 'full' && afterAccess.effectiveAccessClass !== 'full') {
                fullEnded.set(accountId, [...fullEnded.get(accountId) ?? [], machineId]);
                if (afterAccess.effectiveAccessClass === 'restricted') {
                    restrictedAfterFull.set(machineId, [...restrictedAfterFull.get(machineId) ?? [], accountId]);
                }
            } else if (beforeAccess.effectiveAccessClass === 'restricted' && afterAccess.effectiveAccessClass === 'full') {
                fullRestored.set(machineId, [...fullRestored.get(machineId) ?? [], accountId]);
            }
            changed.add(accountId);
            changedAccountIds.add(accountId);
            if (beforeRole !== null && afterRole === null) {
                revoked.add(accountId);
                revokedAccountIds.add(accountId);
            }
            if ((beforeRole === null) !== (afterRole === null)) {
                const accounts = retiredProjectAccountsByMachine.get(machineId) ?? new Set<string>();
                accounts.add(accountId);
                retiredProjectAccountsByMachine.set(machineId, accounts);
            }
            if (beforeRole === 'manage' && afterRole === 'use'
                || beforeAccess.effectiveAccessClass === 'full' && afterAccess.effectiveAccessClass === 'restricted') narrowed.add(accountId);
        }
        if (residencyChanged) residencyChanges.push(machineId);
        if (changed.size === 0 && !input.grantRosterChanged) continue;

        // Current Manage holders consume the same changed-Machine projection to
        // refresh sharing and current recipient work; this creates no key queue.
        for (const accountId of managers.get(machineId) ?? []) changed.add(accountId);
        publications.push({ machineId, recipients: [...changed], revoked, narrowed });
    }

    const residencyRecipients = residencyChanges.flatMap(machineId => {
        const custodian = graph.get(machineId)?.accountId;
        return custodian === undefined ? [] : [custodian];
    });
    await acquireAccountChangePublicationLocksInTx(tx, [
        ...publications.flatMap(publication => publication.recipients), ...residencyRecipients,
    ]);
    await markAccountProjectionChanges(tx, MACHINE_RECIPIENT_ACCESS_CHANGE_KIND_V1,
        new Map(publications.map(({ machineId, recipients }) => [machineId, recipients])));
    if (fullEnded.size > 0) {
        await deleteSessionRequesterSignInGrantsInTx(tx, fullEnded);
        await clearRequesterSignInRenewalInTx(tx, fullEnded);
    }
    for (const [machineId, accountIds] of fullRestored) {
        const installationId = graph.get(machineId)?.installationId;
        if (installationId) await publishRequesterSignInRenewalInTx(tx, { machineId, accountIds, installationId });
    }
    await publishAutomationAssignmentResidencyChangesInTx(tx, residencyChanges);
    // A Project save already admitted before withdrawal can commit while the
    // withdrawal is publishing. Clear its slot before restored access makes it
    // readable again. Until restoration commits, new saves cannot gain access.
    await retireSessionProjectGrantsForChangedMachineAccessInTx(tx, retiredProjectAccountsByMachine);
    for (const { machineId, revoked, narrowed } of publications) {
        const machine = graph.get(machineId);
        if (!machine) continue;
        for (const accountId of new Set([...revoked, ...narrowed])) {
            afterTx(tx, () => {
                // Retire open Machine access, but retain the admitted Session
                // publisher until its work ends. New Send/reconnect admits anew.
                if (revoked.has(accountId)) {
                    eventRouter.disconnectMachineAndSessionSockets({ accountId, machineId, sessionBindings: [] });
                    void recordMachineAccessWithdrawalOnStoppedSessions({ accountId, machineId }).catch(() => {
                        log({ module: "machine-access", level: "warn", machineId, subjectAccountId: accountId },
                            "Stopped Sessions don't say that access was withdrawn");
                    });
                }
                if (!machine.installationId) {
                    log({ module: "machine-access", level: "warn", machineId, subjectAccountId: accountId,
                        reason: "installation_unavailable" }, "Requester Session access-loss cleanup remains incomplete: installation unavailable");
                    void endSignInWithoutFullMachineAccess({ machineId, subjectAccountId: accountId });
                    return;
                }
                void dispatchMachineAccessLossCustody({ machineId, subjectAccountId: accountId,
                    expectedCustodianAccountId: machine.accountId, expectedInstallationId: machine.installationId,
                }).then(outcome => {
                    log({ module: "machine-access", level: outcome.kind === "settled" ? "info" : "warn", machineId,
                        subjectAccountId: accountId, ...(outcome.kind === "incomplete" ? { reason: outcome.reason } : {}) },
                        `Requester Session access-loss cleanup ${outcome.kind}`);
                }).catch(() => {
                    log({ module: "machine-access", level: "warn", machineId, subjectAccountId: accountId,
                        reason: "custody_unavailable" }, "Requester Session access-loss cleanup remains incomplete");
                });
            });
        }
    }
    for (const machineId of new Set([...fullRestored.keys(), ...restrictedAfterFull.keys()])) {
        const computer = graph.get(machineId);
        if (!computer?.installationId) continue;
        await publishPlainGuestInputWakeForAccessChangeInTx(tx, {
            machineId, custodianAccountId: computer.accountId, installationId: computer.installationId,
        }, [...fullRestored.get(machineId) ?? [], ...restrictedAfterFull.get(machineId) ?? []]);
    }
    return { changedAccountIds: [...changedAccountIds], revokedAccountIds: [...revokedAccountIds], roles, sources };
}
