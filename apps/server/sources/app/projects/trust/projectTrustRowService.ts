import {
    assertProjectTrustRowContentForModeV1, assertProjectTrustValueBindingV1, ProjectTrustChangeHintV1Schema,
    PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1,
    ProjectTrustInventoryRowV1Schema, ProjectTrustRowContentV1Schema, PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
    StoredProjectTrustRowContentV1Schema, type ProjectTrustRowContentV1, type ProjectTrustInventoryRowV1,
    type ProjectTrustRowScopeV1, type QualifiedProjectTrustProjectV1,
} from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';

import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { PROJECT_TRUST_ACCOUNT_KV_PREFIX, PROJECT_WORKFLOW_TRUST_PHYSICAL_SUFFIX, buildProjectTrustPhysicalKey, parseProjectTrustPhysicalKey } from '@/app/kv/accountScopedKv';
import {
    listReservedAccountScopedKvRowsInTx, mutateReservedAccountScopedKvRowInTx, readReservedAccountScopedKvRowInSnapshot,
    readReservedAccountScopedKvRowMutationConflict,
    type ReservedAccountScopedKvRowDomain, type ReservedAccountScopedKvRowFailure,
    type ReservedAccountScopedKvRowReadResult, type ReservedAccountScopedKvRowMutationResult,
    type ReservedAccountScopedKvRowMutationInTxResult,
} from '@/app/kv/reservedAccountScopedKvRow';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

export function isProjectTrustContentBoundToProject(content: ProjectTrustRowContentV1 | null, scope: ProjectTrustRowScopeV1): boolean {
    if (content === null || content.t === 'encrypted') return true;
    if (('digestsByPath' in content.v) !== (scope.purpose === PROJECT_WORKFLOW_TRUST_PURPOSE_V1)) return false;
    try { assertProjectTrustValueBindingV1(content.v, scope.project); return true; } catch { return false; }
}

/** Grammar and mode only; the server cannot inspect opaque E2EE project binding. */
export const projectTrustDomain: ReservedAccountScopedKvRowDomain<ProjectTrustRowContentV1> = Object.freeze({
    label: 'Project Trust',
    parseStoredEnvelope: value => { const parsed = StoredProjectTrustRowContentV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
    parseCandidateEnvelope: value => { const parsed = ProjectTrustRowContentV1Schema.safeParse(value); return parsed.success ? parsed.data : null; },
    assertEnvelopeForMode: (envelope, mode) => { assertProjectTrustRowContentForModeV1(envelope, mode); },
    readAccountScopedCiphertext: envelope => envelope.t === 'encrypted'
        ? { kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, ciphertext: envelope.c }
        : null,
});

function domainForProject(scope: ProjectTrustRowScopeV1): ReservedAccountScopedKvRowDomain<ProjectTrustRowContentV1> {
    const bound = (content: ProjectTrustRowContentV1 | null) => content && isProjectTrustContentBoundToProject(content, scope) ? content : null;
    return { ...projectTrustDomain,
        parseStoredEnvelope: value => bound(projectTrustDomain.parseStoredEnvelope(value)),
        parseCandidateEnvelope: value => bound(projectTrustDomain.parseCandidateEnvelope(value)),
    };
}

export async function markProjectTrustChangedInTx(tx: Tx, input: ProjectTrustRowScopeV1 & Readonly<{ accountId: string; revision: number }>): ReturnType<typeof markAccountChanged> {
    return await markAccountChanged(tx, { accountId: input.accountId, kind: 'account', entityId: buildProjectTrustPhysicalKey(input),
        hint: ProjectTrustChangeHintV1Schema.parse({ projectTrust: true, project: input.project, revision: input.revision,
            ...(input.purpose === undefined ? {} : { purpose: input.purpose }) }),
    });
}

export async function readProjectTrustInTx(tx: Tx, input: ProjectTrustRowScopeV1 & Readonly<{ accountId: string }>): Promise<ReservedAccountScopedKvRowReadResult<ProjectTrustRowContentV1>> {
    return await readReservedAccountScopedKvRowInSnapshot(tx, { accountId: input.accountId, physicalKey: buildProjectTrustPhysicalKey(input), domain: domainForProject(input) });
}

export async function listProjectTrustInTx(tx: Tx, input: Readonly<{ accountId: string; project?: QualifiedProjectTrustProjectV1; includeWorkflows?: boolean }>): Promise<Readonly<{ status: 'listed'; rows: readonly ProjectTrustInventoryRowV1[] }> | ReservedAccountScopedKvRowFailure> {
    if (input.project && !input.includeWorkflows) {
        const row = await readProjectTrustInTx(tx, { accountId: input.accountId, project: input.project });
        if (row.status === 'absent') return { status: 'listed', rows: [] };
        if (row.status === 'present' || row.status === 'deleted') return { status: 'listed', rows: [ProjectTrustInventoryRowV1Schema.parse({
            project: input.project, revision: row.revision, content: row.status === 'present' ? row.envelope : null,
        })] };
        return row;
    }
    const result = await listReservedAccountScopedKvRowsInTx(tx, { accountId: input.accountId, physicalPrefix: PROJECT_TRUST_ACCOUNT_KV_PREFIX, domain: projectTrustDomain,
        ...(!input.includeWorkflows ? { excludedPhysicalKeySuffix: PROJECT_WORKFLOW_TRUST_PHYSICAL_SUFFIX } : {}),
        ...(input.project ? { physicalKeys: [buildProjectTrustPhysicalKey({ project: input.project }),
            buildProjectTrustPhysicalKey({ project: input.project, purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1 })] } : {}),
    });
    if (result.status !== 'listed') return result;
    const rows: ProjectTrustInventoryRowV1[] = [];
    for (const row of result.rows) {
        const scope = parseProjectTrustPhysicalKey(row.physicalKey);
        if (!scope || !isProjectTrustContentBoundToProject(row.envelope, scope)) return { status: 'invalid-stored-content' };
        rows.push(ProjectTrustInventoryRowV1Schema.parse({ ...scope, revision: row.revision, content: row.envelope }));
    }
    return { status: 'listed', rows };
}

export async function mutateProjectTrustInTx(tx: Tx, input: ProjectTrustRowScopeV1 & Readonly<{ accountId: string; expectedRevision: number | 'absent'; content: ProjectTrustRowContentV1 | null }>): Promise<ReservedAccountScopedKvRowMutationInTxResult> {
    return await mutateReservedAccountScopedKvRowInTx(tx, { accountId: input.accountId, physicalKey: buildProjectTrustPhysicalKey(input),
        expectedRevision: input.expectedRevision, envelope: input.content, domain: domainForProject(input),
        markChanged: ({ tx: changeTx, revision }) => markProjectTrustChangedInTx(changeTx, { ...input, revision }),
    });
}

export async function readProjectTrust(input: Parameters<typeof readProjectTrustInTx>[1]): ReturnType<typeof readProjectTrustInTx> { return await inReadSnapshot(tx => readProjectTrustInTx(tx, input)); }
export async function listProjectTrust(input: Parameters<typeof listProjectTrustInTx>[1]): ReturnType<typeof listProjectTrustInTx> { return await inReadSnapshot(tx => listProjectTrustInTx(tx, input)); }
export async function mutateProjectTrust(input: Parameters<typeof mutateProjectTrustInTx>[1]): Promise<ReservedAccountScopedKvRowMutationResult> {
    try { return await inTx(tx => mutateProjectTrustInTx(tx, input)); }
    catch (error) {
        const conflict = await readReservedAccountScopedKvRowMutationConflict(error);
        if (conflict) return conflict;
        throw error;
    }
}
