import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { SessionSecretGrantResultV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';

import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import { readProjectAccountRowInTx } from '@/app/projects/projectAccountRowService';
import type { Tx } from '@/storage/inTx';
import { clearSessionProjectGrantInTx, writeSessionProjectGrantContent } from './sessionProjectGrantRecord';

type SessionGrantTarget = Readonly<{ sessionId: string; machineId: string; installationId: string }>;

export function sessionProjectGrantStorageKey(target: SessionGrantTarget): string {
    return machineSecretGrantStorageKey({
        v: 1, kind: 'session', sessionId: target.sessionId, machineId: target.machineId,
        installationId: target.installationId, credential: { kind: 'startProject' },
    });
}

export async function isSessionGrantProjectAvailableInTx(tx: Tx, input: Readonly<{
    accountId: string; machineId: string; project: ProjectAccountWorkspaceRefKeyV1;
}>): Promise<boolean> {
    const result = await readProjectAccountRowInTx(tx, { accountId: input.accountId, key: input.project });
    if (result.status !== 'present' || !result.row.content) return false;
    const content = result.row.content;
    // The Account row owner verifies the mode and binding where visible. The installation opens encrypted content.
    return content.t === 'encrypted' || ('machineId' in content.v.value && content.v.value.machineId === input.machineId);
}

/** The one existing start-Project slot holds the selected Project or its retired content. */
export async function setSessionProjectGrantInTx(tx: Tx, input: SessionGrantTarget & Readonly<{
    accountId: string; project: ProjectAccountWorkspaceRefKeyV1 | null; grants: readonly MachineSessionSecretGrantV1[];
}>): Promise<SessionSecretGrantResultV1> {
    const { accountId, sessionId, machineId, installationId, project, grants } = input;
    const subjectKey = sessionProjectGrantStorageKey(input);
    if (project === null) {
        if (grants.length !== 0) return { ok: false, error: 'grant_invalid' };
        // Keep the used slot empty so replay of the original signed birth cannot bring back its folder Project.
        await clearSessionProjectGrantInTx(tx, subjectKey);
        return { ok: true, grants: [] };
    }
    const [grant] = grants;
    const physicalKey = buildProjectAccountRowPhysicalKeyV1(project);
    if (grants.length !== 1 || grant.credential.kind !== 'startProject' || !grant.credential.workspaceRef
        || buildProjectAccountRowPhysicalKeyV1(grant.credential.workspaceRef) !== physicalKey
        || !await isSessionGrantProjectAvailableInTx(tx, { accountId, machineId, project })) {
        return { ok: false, error: 'grant_invalid' };
    }
    const content = writeSessionProjectGrantContent(physicalKey, grant.sealedContent);
    await tx.machineSecretGrant.upsert({ where: { subjectKey },
        create: { subjectKey, kind: 'session', sessionId, machineId, installationId, ...content },
        update: content, select: { subjectKey: true } });
    return { ok: true, grants: [grant] };
}
