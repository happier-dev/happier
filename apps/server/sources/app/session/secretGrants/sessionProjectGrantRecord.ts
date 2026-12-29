import { createHash } from 'node:crypto';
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

export async function retireSessionProjectGrantsForLostMachineAccessInTx(tx: Tx, machineId: string, accountIds: readonly string[]): Promise<void> {
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        await tx.machineSecretGrant.updateMany({
            where: { kind: 'session', machineId, session: { accountId: { in: [...ids] } }, name: { startsWith: sessionProjectGrantNamePrefix } },
            data: retiredProjectContent,
        });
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
