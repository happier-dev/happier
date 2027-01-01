import { z } from 'zod/mini';
import { MachinePresenceTransitionsV1Schema, type MachinePresenceTransitionsV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { enqueueAccountChangePublication, markAccountChanged, markAccountsChanged } from '@/app/changes/markAccountChanged';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { buildAccountChangeWakeUpdate } from '@/app/events/eventPayloadBuilders';
import { readAccessibleMachineOpeningsInTx } from '@/app/machines/machineAccess';
import { getDbProviderFromEnv, resolveDbSqlDialect } from '@/config/databaseProvider';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { invalidateManagedWakeControllerInTx } from '@/app/machines/managed/managedWakeAvailability';
import { automationSubjectKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { keepMachineKeyStep } from '@/app/changes/machineKeyStepChangeHint';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { MachinePresenceAutomationOccurrenceV1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from '@happier-dev/protocol/automations/automationEventAdmissionSelectorV1';

const StoredMachinePresenceSchema = z.union([
    MachinePresenceTransitionsV1Schema,
    z.strictObject({
        firstConnectedAt: z.number().check(z.int(), z.minimum(0)),
        transitions: z.nullable(MachinePresenceTransitionsV1Schema),
    }),
]);

async function readPresenceCandidatesInTx(tx: Tx, input: Readonly<{
    serverId: string; machineId: string; transition: 'online' | 'offline'; recipientAccountIds: readonly string[];
}>) {
    const byAccount = new Map<string, MachinePresenceAutomationOccurrenceV1['definitions']>();
    // Seven scalar filter operands and reserve for Prisma pagination and the Automation relation.
    for (const accountIds of portableQueryChunks({ values: [...new Set(input.recipientAccountIds)], bindingsPerValue: 1, fixedBindings: 10 })) {
        const candidates = await tx.automationTrigger.findMany({ where: {
            kind: 'pluginEvent', enabled: true, deletedAt: null,
            eventPluginId: 'happier.machine.services', eventLocalId: `machine-${input.transition}`,
            automation: { enabled: true, deletedAt: null, accountId: { in: [...accountIds] } },
            OR: [{ subjectKind: null, subjectKey: null }, { subjectKind: 'machine',
                subjectKey: automationSubjectKeyV1({ kind: 'machine', serverId: input.serverId, machineId: input.machineId }) }],
        }, select: { id: true, automationId: true, revision: true, sourceSelectorId: true,
            automation: { select: { accountId: true } } }, orderBy: { id: 'asc' } });
        for (const candidate of candidates) {
            const accountId = candidate.automation.accountId;
            if (!candidate.sourceSelectorId) continue;
            const selector = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: candidate.automationId,
                triggerId: candidate.id, triggerRevision: candidate.revision, sourceSelectorId: candidate.sourceSelectorId });
            const definitions = byAccount.get(accountId);
            if (definitions) definitions.push(selector);
            else byAccount.set(accountId, [selector]);
        }
    }
    return byAccount;
}

export async function readMachinePresenceForAccountInTx(tx: Tx, input: Readonly<{ actorAccountId: string; machineId: string }>) {
    const openings = await readAccessibleMachineOpeningsInTx(tx, {
        actorAccountId: input.actorAccountId,
        machineIds: [input.machineId],
        contentProjection: 'none',
        includePresenceTransitions: true,
        includeManagedWakeAvailability: false,
    });
    const opening = openings.get(input.machineId);
    if (!opening) return { kind: 'refused' as const, code: 'machine_unavailable' as const };
    const transitions = parseStoredMachinePresenceTransitions(opening.machine.presenceTransitions);
    const serverId = transitions ? await readCurrentServerIdentityId(process.env, tx) : null;
    const occurrences: MachinePresenceAutomationOccurrenceV1[] = [];
    if (transitions && serverId) {
        const activeTransitions = (['offline', 'online'] as const).filter(transition => transitions[transition] !== null);
        if (activeTransitions.length > 0) {
            const candidates = await tx.automationTrigger.findMany({
                where: {
                    kind: 'pluginEvent', enabled: true, deletedAt: null,
                    eventPluginId: 'happier.machine.services',
                    eventLocalId: activeTransitions.length === 1
                        ? `machine-${activeTransitions[0]!}`
                        : { in: activeTransitions.map(transition => `machine-${transition}`) },
                    automation: { enabled: true, deletedAt: null, accountId: input.actorAccountId },
                    OR: [{ subjectKind: null, subjectKey: null }, { subjectKind: 'machine',
                        subjectKey: automationSubjectKeyV1({ kind: 'machine', serverId, machineId: input.machineId }) }],
                },
                select: { id: true, automationId: true, revision: true, sourceSelectorId: true, eventLocalId: true },
                orderBy: { id: 'asc' },
            });
            const byTransition = new Map<'offline' | 'online', MachinePresenceAutomationOccurrenceV1['definitions']>();
            for (const candidate of candidates) {
                if (!candidate.sourceSelectorId) continue;
                const transition = candidate.eventLocalId === 'machine-offline' ? 'offline'
                    : candidate.eventLocalId === 'machine-online' ? 'online' : null;
                if (!transition) continue;
                const selector = AutomationEventAdmitDefinitionSelectorV1Schema.parse({ automationId: candidate.automationId,
                    triggerId: candidate.id, triggerRevision: candidate.revision, sourceSelectorId: candidate.sourceSelectorId });
                const list = byTransition.get(transition);
                if (list) list.push(selector);
                else byTransition.set(transition, [selector]);
            }
            for (const transition of activeTransitions) {
                const fact = transitions[transition]!;
                const definitions = byTransition.get(transition) ?? [];
                if (definitions.length) occurrences.push({ v: 1, serverId, machineId: input.machineId, transition, ...fact, definitions });
            }
        }
    }
    return { kind: 'present' as const, machineId: input.machineId, transitions, occurrences };
}

/** The containing presence transaction already locks and decides this Machine. */
async function readMachinePresenceInTx(tx: Pick<Tx, '$queryRaw'>, machineId: string) {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const rows = dialect === 'mysql'
        ? await tx.$queryRaw<Array<{ presenceTransitions: string | null }>>`SELECT \`presenceTransitions\` FROM \`Machine\` WHERE \`id\` = ${machineId}`
        : await tx.$queryRaw<Array<{ presenceTransitions: string | null }>>`SELECT "presenceTransitions" FROM "Machine" WHERE "id" = ${machineId}`;
    return parseStoredMachinePresence(rows[0]?.presenceTransitions);
}

function isNonNegativeSafeInt(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPresenceOccurrence(value: unknown): value is Readonly<{ revision: number; occurredAt: number }> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.keys(record).length === 2
        && isNonNegativeSafeInt(record.revision) && record.revision >= 1
        && isNonNegativeSafeInt(record.occurredAt);
}

function readFastPresenceTransitions(value: unknown): MachinePresenceTransitionsV1 | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== 4
        || record.v !== 1
        || !isNonNegativeSafeInt(record.revision) || record.revision < 1
        || (record.offline !== null && !isPresenceOccurrence(record.offline))
        || (record.online !== null && !isPresenceOccurrence(record.online))) return undefined;
    return record as unknown as MachinePresenceTransitionsV1;
}

export function parseStoredMachinePresence(stored: string | null | undefined) {
    if (stored == null) return { firstConnectedAt: null, transitions: null };
    const raw: unknown = JSON.parse(stored);
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        const record = raw as Record<string, unknown>;
        if ('firstConnectedAt' in record) {
            if (Object.keys(record).length === 2 && isNonNegativeSafeInt(record.firstConnectedAt)) {
                if (record.transitions === null) {
                    return { firstConnectedAt: record.firstConnectedAt, transitions: null };
                }
                const transitions = readFastPresenceTransitions(record.transitions);
                if (transitions !== undefined) {
                    return { firstConnectedAt: record.firstConnectedAt, transitions };
                }
            }
        } else {
            const transitions = readFastPresenceTransitions(record);
            if (transitions !== undefined) return { firstConnectedAt: null, transitions };
        }
    }
    const presence = StoredMachinePresenceSchema.parse(raw);
    return 'firstConnectedAt' in presence ? presence : { firstConnectedAt: null, transitions: presence };
}

export function parseStoredMachinePresenceTransitions(stored: string | null | undefined) {
    return parseStoredMachinePresence(stored).transitions;
}

async function writeMachinePresenceInTx(tx: Tx, machineId: string, firstConnectedAt: number | null, transitions: MachinePresenceTransitionsV1 | null) {
    const stored = JSON.stringify(firstConnectedAt === null ? transitions : { firstConnectedAt, transitions });
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    // Like the owning presence write, this must leave content clocks untouched.
    if (dialect === 'mysql') await tx.$executeRaw`UPDATE \`Machine\` SET \`presenceTransitions\` = ${stored} WHERE \`id\` = ${machineId}`;
    else await tx.$executeRaw`UPDATE "Machine" SET "presenceTransitions" = ${stored} WHERE "id" = ${machineId}`;
}

/** Retain only decided changes, with identity independent of heartbeat clocks.
 * Initial enrollment changes inventory without inventing an outage occurrence. */
export async function retainMachinePresenceTransitionInTx(tx: Tx, input: Readonly<{
    machineId: string; active: boolean; occurredAt: number; recipientAccountIds: readonly string[];
}>): Promise<void> {
    const { firstConnectedAt, transitions: previous } = await readMachinePresenceInTx(tx, input.machineId);
    // Publication is queued until the containing transaction finishes domain
    // writes, including the first inactive→active inventory change.
    await invalidateManagedWakeControllerInTx(tx, input.machineId);
    if (input.active && previous === null) {
        if (firstConnectedAt === null) await writeMachinePresenceInTx(tx, input.machineId, input.occurredAt, null);
        if (input.recipientAccountIds.length > 0) {
            await markAccountsChanged(tx, { accountIds: input.recipientAccountIds, kind: 'machine', entityId: input.machineId });
        }
        return;
    }
    const revision = (previous?.revision ?? 0) + 1;
    const occurrence = { revision, occurredAt: input.occurredAt };
    const transitions = MachinePresenceTransitionsV1Schema.parse({ v: 1, revision,
        offline: input.active ? previous?.offline ?? null : occurrence,
        online: input.active ? occurrence : previous?.online ?? null });
    await writeMachinePresenceInTx(tx, input.machineId, firstConnectedAt, transitions);
    const serverId = await readCurrentServerIdentityId(process.env, tx);
    const transition = input.active ? 'online' : 'offline';
    const byAccount = serverId === null ? new Map<string, MachinePresenceAutomationOccurrenceV1['definitions']>() : await readPresenceCandidatesInTx(tx,
        { serverId, machineId: input.machineId, transition, recipientAccountIds: input.recipientAccountIds });
    const uniqueRecipientAccountIds = [...new Set(input.recipientAccountIds)].sort();
    const hintedEntries: Array<{
        accountId: string;
        hint: {
            machinePresence: {
                v: 1;
                serverId: string | null;
                machineId: string;
                transition: 'online' | 'offline';
                revision: number;
                occurredAt: number;
                definitions: MachinePresenceAutomationOccurrenceV1['definitions'];
            };
        };
    }> = [];
    const hintlessAccountIds: string[] = [];
    for (const accountId of uniqueRecipientAccountIds) {
        const definitions = byAccount.get(accountId) ?? [];
        if (definitions.length === 0) {
            hintlessAccountIds.push(accountId);
            continue;
        }
        hintedEntries.push({
            accountId,
            hint: {
                machinePresence: {
                    v: 1,
                    serverId,
                    machineId: input.machineId,
                    transition,
                    revision,
                    occurredAt: input.occurredAt,
                    definitions,
                },
            },
        });
    }
    if (hintedEntries.length === 1) {
        const only = hintedEntries[0]!;
        await markAccountChanged(tx, {
            accountId: only.accountId,
            kind: 'machine',
            entityId: input.machineId,
            hint: only.hint,
        });
    } else if (hintedEntries.length > 1) {
        const hintedAccountIds = hintedEntries.map((entry) => entry.accountId);
        enqueueAccountChangePublication(tx, hintedAccountIds, async (transaction) => {
            const changedAt = new Date();
            const machineRow = await transaction.machine.findUnique({
                where: { id: input.machineId },
                select: { id: true },
            });
            const linkedMachineId = machineRow?.id ?? null;

            for (const chunk of portableQueryChunks({ values: hintedAccountIds, bindingsPerValue: 1, fixedBindings: 100 })) {
                const updated = await transaction.account.updateMany({
                    where: { id: { in: [...chunk] } },
                    data: { seq: { increment: 1 } },
                });
                if (updated.count !== chunk.length) {
                    throw new Error("retainMachinePresenceTransitionInTx: every Account recipient must exist");
                }
            }

            const cursorByAccountId = new Map<string, number>();
            for (const chunk of portableQueryChunks({ values: hintedAccountIds, bindingsPerValue: 1, fixedBindings: 100 })) {
                const rows = await transaction.account.findMany({
                    where: { id: { in: [...chunk] } },
                    select: { id: true, seq: true },
                });
                for (const row of rows) cursorByAccountId.set(row.id, row.seq);
            }

            const retainedHintByAccountId = new Map<string, unknown>();
            for (const chunk of portableQueryChunks({ values: hintedAccountIds, bindingsPerValue: 1, fixedBindings: 100 })) {
                const rows = await transaction.accountChange.findMany({
                    where: { kind: 'machine', entityId: input.machineId, accountId: { in: [...chunk] } },
                    select: { accountId: true, hint: true },
                });
                for (const row of rows) retainedHintByAccountId.set(row.accountId, row.hint);
                await transaction.accountChange.deleteMany({
                    where: { kind: 'machine', entityId: input.machineId, accountId: { in: [...chunk] } },
                });
            }

            const createRows = hintedEntries.map(({ accountId, hint }) => {
                const cursor = cursorByAccountId.get(accountId);
                if (cursor === undefined) {
                    throw new Error("retainMachinePresenceTransitionInTx: failed to read every Account cursor");
                }
                return {
                    accountId,
                    kind: 'machine' as const,
                    entityId: input.machineId,
                    machineId: linkedMachineId,
                    cursor,
                    changedAt,
                    hint: keepMachineKeyStep(retainedHintByAccountId.get(accountId), hint),
                };
            });

            for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 7, fixedBindings: 10 })) {
                await transaction.accountChange.createMany({ data: [...chunk] });
            }

            afterTx(transaction, () => {
                for (const row of createRows) {
                    eventRouter.emitUpdate({
                        userId: row.accountId,
                        accountChangeFromCursor: row.cursor,
                        accountChangeRows: [{
                            cursor: row.cursor,
                            kind: 'machine',
                            entityId: input.machineId,
                            changedAt,
                            hint: row.hint,
                        }],
                        payload: buildAccountChangeWakeUpdate(row.cursor, randomKeyNaked(12), {
                            changeKinds: ['machine'],
                            entityIds: [input.machineId],
                        }),
                        recipientFilter: { type: 'account-stored-content-v3' },
                    });
                }
            });
        });
    }
    if (hintlessAccountIds.length > 0) {
        await markAccountsChanged(tx, { accountIds: hintlessAccountIds, kind: 'machine', entityId: input.machineId });
    }
}
