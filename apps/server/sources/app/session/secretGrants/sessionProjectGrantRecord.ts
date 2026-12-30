import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1, parseProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

export const sessionProjectGrantNamePrefix = PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1;

/** MySQL's short, case-insensitive name column can index an exact Account row key by digest. */
export function sessionProjectGrantName(physicalKey: string): string {
    return sessionProjectGrantNamePrefix + createHash('sha256').update(physicalKey).digest('hex');
}

const retiredProjectContent = { name: null, contentEnvelope: '' } as const;

export async function clearSessionProjectGrantInTx(tx: Tx, subjectKey: string): Promise<void> {
    await tx.machineSecretGrant.updateMany({ where: { subjectKey }, data: retiredProjectContent });
}

export async function retireSessionProjectGrantsForRemovedRowsInTx(tx: Tx, accountId: string, physicalKeys: readonly string[]): Promise<void> {
    for (const names of portableQueryChunks({ values: physicalKeys.map(sessionProjectGrantName), bindingsPerValue: 1, fixedBindings: 3 })) {
        await tx.machineSecretGrant.updateMany({
            where: { kind: 'session', session: { accountId }, name: { in: [...names] } },
            data: retiredProjectContent,
        });
    }
}

function retireNamedSessionProjectGrantsInTx(tx: Tx, where: Pick<Prisma.MachineSecretGrantWhereInput, 'machine' | 'machineId' | 'session'>) {
    return tx.machineSecretGrant.updateMany({
        where: { ...where, kind: 'session', name: { startsWith: sessionProjectGrantNamePrefix } },
        data: retiredProjectContent,
    });
}

/** Clear selected Projects when an Account goes inactive or Machine access changes. */
export async function retireSessionProjectGrantsForChangedMachineAccessInTx(tx: Tx,
    scope: ReadonlyMap<string, ReadonlySet<string>> | Readonly<{ foreignMachinesForAccountId: string }>): Promise<void> {
    if ('foreignMachinesForAccountId' in scope) {
        const accountId = scope.foreignMachinesForAccountId;
        await retireNamedSessionProjectGrantsInTx(tx, { session: { accountId }, machine: { accountId: { not: accountId } } });
        return;
    }
    const machineIdsByAccount = new Map<string, string[]>();
    for (const [machineId, accountIds] of scope) {
        for (const accountId of accountIds) {
            const machineIds = machineIdsByAccount.get(accountId);
            if (machineIds) machineIds.push(machineId);
            else machineIdsByAccount.set(accountId, [machineId]);
        }
    }
    const groups = new Map<string, { machineIds: readonly string[]; accountIds: string[] }>();
    for (const [accountId, machineIds] of machineIdsByAccount) {
        const key = JSON.stringify(machineIds);
        const group = groups.get(key);
        if (group) group.accountIds.push(accountId);
        else groups.set(key, { machineIds, accountIds: [accountId] });
    }
    for (const { machineIds, accountIds } of groups.values()) {
        for (const machines of portableQueryChunks({ values: machineIds, bindingsPerValue: 2, fixedBindings: 8 })) {
            for (const accounts of portableQueryChunks({ values: accountIds, bindingsPerValue: 2, fixedBindings: 8 })) {
                await retireNamedSessionProjectGrantsInTx(tx, {
                    machineId: { in: [...machines] }, session: { accountId: { in: [...accounts] } },
                });
            }
        }
    }
}

/** The long content column carries the exact key alongside the sealed grant. */
export function writeSessionProjectGrantContent(physicalKey: string, sealedContent: string) {
    return { name: sessionProjectGrantName(physicalKey), contentEnvelope: JSON.stringify([physicalKey, sealedContent]) };
}

export function readSessionProjectGrantContent(row: Readonly<{ name: string | null; contentEnvelope: string }>) {
    if (!row.name?.startsWith(sessionProjectGrantNamePrefix) || !row.contentEnvelope) return null;
    let record: unknown;
    try { record = JSON.parse(row.contentEnvelope); } catch { return null; }
    if (!Array.isArray(record) || record.length !== 2) return null;
    const [physicalKey, sealedContent] = record;
    if (typeof physicalKey !== 'string' || typeof sealedContent !== 'string' || !sealedContent
        || sessionProjectGrantName(physicalKey) !== row.name) return null;
    const project = parseProjectAccountRowPhysicalKeyV1(physicalKey);
    return project?.kind === 'workspace-ref' ? { project, sealedContent } : null;
}
