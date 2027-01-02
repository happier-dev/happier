import {
    PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_MIGRATION_LIST_PATH_V1, PROJECT_TRUST_ROUTE_V1, PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
    ProjectTrustInventoryResponseV1Schema, ProjectTrustStorageUnavailableV1Schema,
    projectTrustRowsForRevocationV1, ProjectTrustMutationRequestV1Schema, ProjectTrustMutationResponseV1Schema, ProjectWorkflowTrustMutationRequestV1Schema,
    ProjectTrustReadResponseV1Schema, ProjectWorkflowTrustReadResponseV1Schema, ProjectTrustValueV1Schema, ProjectWorkflowTrustValueV1Schema, QualifiedProjectTrustProjectV1Schema,
    StoredProjectTrustValueV1Schema, StoredProjectWorkflowTrustValueV1Schema, assertProjectTrustRowContentForModeV1, assertProjectTrustValueBindingV1,
    type ProjectTrustContentV1, type ProjectTrustRowContentV1, type ProjectTrustMutationResponseV1, type ProjectTrustRowMutationRequestV1, type ProjectTrustValueV1,
    replaceProjectWorkflowTrustDigestsV1, type ProjectTrustRevocationInputV1, type ProjectTrustRevocationListRowV1, type ProjectWorkflowTrustValueV1, type QualifiedProjectTrustProjectV1,
} from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createAccountScopedBlobHistoryReader, openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext,
    type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { AccountEncryptionReadUsage } from '@/sync/api/account/apiAccountEncryptionMode';
import { captureEncryptionGenerationCurrentness } from '@/sync/encryption/encryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';

const StoredReadSchema = createStoredReadSchema(ProjectTrustReadResponseV1Schema);
const StoredWorkflowReadSchema = createStoredReadSchema(ProjectWorkflowTrustReadResponseV1Schema);
const WorkflowMigrationValueSchema = createStoredReadSchema(ProjectWorkflowTrustValueV1Schema);
const StoredInventorySchema = createStoredReadSchema(ProjectTrustInventoryResponseV1Schema);
export type OpenedProjectTrustRead =
    | Readonly<{ status: 'present'; revision: number; value: ProjectTrustValueV1 }>
    | Readonly<{ status: 'absent' }>
    | Readonly<{ status: 'deleted'; revision: number }>;
export type OpenedProjectTrustRow = Readonly<{ project: QualifiedProjectTrustProjectV1; revision: number; value: ProjectTrustValueV1 }>;
export type OpenedProjectTrustInventoryRow = OpenedProjectTrustRow | Readonly<{
    purpose: typeof PROJECT_WORKFLOW_TRUST_PURPOSE_V1;
    project: QualifiedProjectTrustProjectV1;
    revision: number;
    value: ProjectWorkflowTrustValueV1;
}>;
export type SavedWorkflowFiles = Readonly<ProjectWorkflowTrustValueV1 & {
    expectedRevision: number | 'absent';
    storedValue?: ProjectWorkflowTrustValueV1;
}>;
export type RememberReviewedProjectEffect = Readonly<ProjectTrustValueV1 & {
    currentEffectDigest: string; expectedRevision: number | 'absent';
}>;
type ProjectTrustErrorCode = 'project_trust_storage_unavailable' | 'project_trust_content_mode_mismatch'
    | 'project_trust_encryption_material_unavailable' | 'project_trust_identity_mismatch'
    | 'project_setup_effect_changed' | 'action_account_scope_changed' | 'present_user_required'
    | 'unauthorized' | 'forbidden' | 'unsupported' | 'cancelled' | 'not_dispatched' | 'outcome_unknown';
export class ProjectTrustOperationError extends Error {
    constructor(readonly code: ProjectTrustErrorCode) {
        super(code); this.name = 'ProjectTrustOperationError';
    }
}
type Account = Pick<LazyActionAccountContext, 'serverId' | 'accountId' | 'credentials' | 'request' | 'assertCurrent' | 'resolveAccountEncryption'> & Readonly<{ endpointUrl?: string }>;
type TrustRequest = (path: string, init?: RequestInit) => Promise<Response>;
function failure(code: ProjectTrustErrorCode): never { throw new ProjectTrustOperationError(code); }
function preserveScopeFailure(error: unknown): void {
    if (error instanceof Error && ('code' in error ? error.code : error.message) === 'action_account_scope_changed') failure('action_account_scope_changed');
}
async function openContentPayload(input: ProjectTrustRowContentV1, mode: 'plain' | 'e2ee', material: AccountScopedContentCryptoMaterial | null,
    open = openAccountScopedBlobCiphertextWithHistory): Promise<unknown> {
    let content: ProjectTrustRowContentV1;
    try { content = assertProjectTrustRowContentForModeV1(input, mode); }
    catch { return failure('project_trust_content_mode_mismatch'); }
    if (content.t === 'plain') return content.v;
    if (!material) return failure('project_trust_encryption_material_unavailable');
    return (await open({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, material, ciphertext: content.c }))?.value;
}
function bindOpened<T extends { project: QualifiedProjectTrustProjectV1 }>(
    parsed: { success: true; data: T } | { success: false }, project: QualifiedProjectTrustProjectV1,
): T {
    if (!parsed.success) return failure('project_trust_storage_unavailable');
    try { return assertProjectTrustValueBindingV1(parsed.data, project); }
    catch { return failure('project_trust_identity_mismatch'); }
}
async function openContent(project: QualifiedProjectTrustProjectV1, input: ProjectTrustContentV1, mode: 'plain' | 'e2ee',
    material: AccountScopedContentCryptoMaterial | null, open = openAccountScopedBlobCiphertextWithHistory): Promise<ProjectTrustValueV1> {
    return bindOpened(StoredProjectTrustValueV1Schema.safeParse(await openContentPayload(input, mode, material, open)), project);
}
async function responseJson(response: Response): Promise<unknown> {
    if (!response.ok) {
        if (response.status === 401) return failure('unauthorized');
        if (response.status === 403) {
            const body: unknown = await response.json().catch(() => null);
            if (body && typeof body === 'object' && 'error' in body && body.error === 'present_user_required') return failure('present_user_required');
            return failure('forbidden');
        }
        if (response.status === 404) return failure('unsupported');
        return failure('project_trust_storage_unavailable');
    }
    try { return await response.json(); }
    catch { return failure('project_trust_storage_unavailable'); }
}
const requestInit = (body: unknown, signal?: AbortSignal): RequestInit => ({
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
});
async function readResponse(request: TrustRequest, path: string, body: unknown, signal?: AbortSignal, assertCurrent?: () => void): Promise<Response> {
    try { return await request(path, requestInit(body, signal)); }
    catch (error) {
        assertCurrent?.();
        preserveScopeFailure(error);
        if (signal?.aborted) return failure('cancelled');
        // Native HTTP errors may retain request credentials; never export their message/config/cause.
        return failure('project_trust_storage_unavailable');
    }
}

/** Approved Projects available for withdrawal. */
export async function fetchProjectTrustInventory(params: Readonly<{
    material: AccountScopedContentCryptoMaterial | null; mode: 'plain' | 'e2ee'; request: TrustRequest;
    project?: QualifiedProjectTrustProjectV1; assertCurrent?: () => void; signal?: AbortSignal;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>): Promise<readonly ProjectTrustRevocationListRowV1[]> {
    const project = params.project === undefined ? undefined : QualifiedProjectTrustProjectV1Schema.parse(params.project);
    params.assertCurrent?.();
    const response = await readResponse(params.request, PROJECT_TRUST_MIGRATION_LIST_PATH_V1, project ? { project } : {}, params.signal, params.assertCurrent);
    params.assertCurrent?.();
    const raw = await responseJson(response); params.assertCurrent?.();
    const parsed = StoredInventorySchema.safeParse(raw);
    if (!parsed.success) return failure('project_trust_storage_unavailable');
    const history = createAccountScopedBlobHistoryReader(params.readPredecessorHistory);
    try {
        const rows = await Promise.all(projectTrustRowsForRevocationV1(parsed.data.rows).map(async row => {
            if (project && (row.project.serverId !== project.serverId || row.project.projectId !== project.projectId)) return failure('project_trust_identity_mismatch');
            const { project: qualifiedProject, revision } = row;
            if ('purpose' in row) return { project: qualifiedProject, revision, purpose: row.purpose };
            return { project: qualifiedProject, revision, value: await openContent(qualifiedProject, row.content, params.mode, params.material, history.open) };
        }));
        params.assertCurrent?.();
        return rows;
    } finally {
        history.dispose();
    }
}

/** Account conversion requires every purpose at the captured Home. */
export async function fetchProjectTrustMigrationInventory(params: Readonly<{
    material: AccountScopedContentCryptoMaterial | null; mode: 'plain' | 'e2ee'; request: TrustRequest;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>): Promise<readonly OpenedProjectTrustInventoryRow[]> {
    const { material } = params;
    const response = await readResponse(params.request, PROJECT_TRUST_MIGRATION_LIST_PATH_V1, {});
    if (!response.ok) throw await homeDomainReadResponseError(
        response, 'Project Trust migration census is unavailable', ProjectTrustStorageUnavailableV1Schema,
    );
    const parsed = StoredInventorySchema.safeParse(await responseJson(response));
    if (!parsed.success) return failure('project_trust_storage_unavailable');
    const history = createAccountScopedBlobHistoryReader(params.readPredecessorHistory);
    try {
        return await Promise.all(parsed.data.rows.flatMap((row): Promise<OpenedProjectTrustInventoryRow>[] => {
            if (row.content === null) return [];
            const { project, revision } = row;
            if ('purpose' in row) {
                return [openContentPayload(row.content, params.mode, material, history.open).then(payload => ({ project, revision, purpose: row.purpose,
                    value: bindOpened(WorkflowMigrationValueSchema.safeParse(payload), project) }))];
            }
            return [openContent(project, row.content, params.mode, material, history.open).then(value => ({ project, revision, value }))];
        }));
    } finally { history.dispose(); }
}

/** Internal port for the already-admitted projectAction family, using that invocation's captured Account. */
export function createProjectTrustClientForAccount(account: Account) {
    async function modeContext(usage: AccountEncryptionReadUsage = 'fresh-authority', signal?: AbortSignal) {
        try {
            const { encryption } = await account.resolveAccountEncryption(signal);
            const lifetime = captureEncryptionGenerationCurrentness(encryption);
            const context = await resolveAccountScopedStorageContext(account.credentials, { encryption, request: account.request,
                serverId: account.serverId, serverUrl: account.endpointUrl, usage, signal });
            account.assertCurrent();
            if (signal?.aborted || !lifetime.isCurrent()) return failure('project_trust_encryption_material_unavailable');
            return context;
        } catch (error) {
            preserveScopeFailure(error);
            if (error instanceof ProjectTrustOperationError) throw error;
            return failure('project_trust_encryption_material_unavailable');
        }
    }
    async function verifyReadMode(mode: 'plain' | 'e2ee', signal?: AbortSignal) {
        const current = await modeContext('fresh-authority', signal);
        if (current.mode !== mode) failure('project_trust_content_mode_mismatch');
        account.assertCurrent();
    }
    async function readRow<T extends { project: QualifiedProjectTrustProjectV1 }>(projectInput: QualifiedProjectTrustProjectV1,
        purpose: Readonly<{ purpose?: typeof PROJECT_WORKFLOW_TRUST_PURPOSE_V1 }>, readValue: (value: unknown) => { success: true; data: T } | { success: false },
        signal?: AbortSignal): Promise<Readonly<{ status: 'present'; revision: number; value: T }> | Exclude<OpenedProjectTrustRead, { status: 'present' }>> {
        const project = QualifiedProjectTrustProjectV1Schema.parse(projectInput);
        const context = await modeContext('identity', signal);
        const response = await readResponse((path, init) => account.request(path, init, { retry: 'none' }), `${PROJECT_TRUST_ROUTE_V1}/read`, { project, ...purpose }, signal, account.assertCurrent);
        account.assertCurrent();
        const raw = await responseJson(response); account.assertCurrent();
        const parsed = (purpose.purpose ? StoredWorkflowReadSchema : StoredReadSchema).safeParse(raw);
        if (!parsed.success) return failure('project_trust_storage_unavailable');
        const row = parsed.data;
        const result = row.status === 'present'
            ? { status: row.status, revision: row.revision, value: bindOpened(readValue(await openContentPayload(row.content, context.mode, context.material,
                args => openAccountScopedBlobCiphertextWithHistory({ ...args, readPredecessorHistory: context.readPredecessorHistory }))), project) } : row;
        await verifyReadMode(context.mode, signal);
        return result;
    }
    const read = (project: QualifiedProjectTrustProjectV1, signal?: AbortSignal): Promise<OpenedProjectTrustRead> =>
        readRow(project, {}, value => StoredProjectTrustValueV1Schema.safeParse(value), signal);
    async function mutate(body: ProjectTrustRowMutationRequestV1, signal?: AbortSignal): Promise<ProjectTrustMutationResponseV1> {
        account.assertCurrent(); signal?.throwIfAborted();
        let response: Response;
        try { response = await account.request(`${PROJECT_TRUST_ROUTE_V1}/mutate`, requestInit(body, signal), { retry: 'none' }); }
        catch (error) {
            preserveScopeFailure(error);
            return failure(classifyHttpMutationRequestFailure({ error, issued: true, signal }));
        }
        // An external acknowledgement remains true for this invoker even if the Home/Account retired meanwhile.
        let raw: unknown;
        if (response.ok) {
            try { raw = await response.json(); }
            catch { return failure('outcome_unknown'); }
        } else raw = await responseJson(response);
        const parsed = ProjectTrustMutationResponseV1Schema.safeParse(raw);
        if (!parsed.success) return failure('outcome_unknown');
        return parsed.data;
    }
    async function sealValue(value: ProjectTrustValueV1 | ProjectWorkflowTrustValueV1, signal?: AbortSignal) {
        const context = await modeContext('fresh-authority', signal);
        return context.mode === 'plain' ? { t: 'plain' as const, v: value } : { t: 'encrypted' as const,
            c: sealAccountScopedBlobCiphertext({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1,
                material: context.material ?? failure('project_trust_encryption_material_unavailable'), payload: value, randomBytes: getRandomBytes,
                writePolicy: context.writePolicy }) };
    }
    return {
        read,
        /** The Workflow files of this Project the person agreed to, by path. */
        async readWorkflowFiles(project: QualifiedProjectTrustProjectV1, signal?: AbortSignal): Promise<SavedWorkflowFiles> {
            const row = await readRow(project, { purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1 },
                value => StoredProjectWorkflowTrustValueV1Schema.safeParse(value), signal);
            if (row.status !== 'present') return { project, expectedRevision: row.status === 'absent' ? 'absent' : row.revision, digestsByPath: {} };
            const { digestsByPath, earlierDigestsByPath } = row.value;
            return { project, expectedRevision: row.revision, digestsByPath,
                ...(earlierDigestsByPath ? { earlierDigestsByPath } : {}),
                ...(Object.keys(row.value).some(key => !Object.hasOwn(ProjectWorkflowTrustValueV1Schema.shape, key)) ? { storedValue: row.value } : {}) };
        },
        async rememberWorkflowFiles(saved: SavedWorkflowFiles, nextDigestsByPath: Record<string, string>, signal?: AbortSignal): Promise<ProjectTrustMutationResponseV1> {
            const { project, expectedRevision } = saved;
            return mutate(ProjectWorkflowTrustMutationRequestV1Schema.parse({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, project, expectedRevision,
                content: await sealValue(replaceProjectWorkflowTrustDigestsV1(saved, nextDigestsByPath, saved.storedValue), signal) }), signal);
        },
        async list(project?: QualifiedProjectTrustProjectV1, signal?: AbortSignal): Promise<readonly ProjectTrustRevocationListRowV1[]> {
            const context = await modeContext('identity', signal);
            const rows = await fetchProjectTrustInventory({ ...context,
                request: (path, init) => account.request(path, init, { retry: 'none' }), project, signal, assertCurrent: account.assertCurrent });
            await verifyReadMode(context.mode, signal);
            return rows;
        },
        async remember(decision: RememberReviewedProjectEffect, signal?: AbortSignal): Promise<ProjectTrustMutationResponseV1> {
            if (decision.reviewedEffectDigest !== decision.currentEffectDigest) return failure('project_setup_effect_changed');
            const value = ProjectTrustValueV1Schema.parse({ project: decision.project, reviewedEffectDigest: decision.reviewedEffectDigest, approvedAtMs: decision.approvedAtMs });
            return mutate(ProjectTrustMutationRequestV1Schema.parse({ project: value.project, expectedRevision: decision.expectedRevision,
                content: await sealValue(value, signal) }), signal);
        },
        async revoke(input: ProjectTrustRevocationInputV1, signal?: AbortSignal): Promise<ProjectTrustMutationResponseV1> {
            const row = await read(input.project, signal);
            if (row.status === 'present' && (row.revision !== input.expectedRevision || row.value.reviewedEffectDigest !== input.expectedEffectDigest)) {
                return { status: 'conflict', revision: row.revision };
            }
            return mutate(ProjectTrustMutationRequestV1Schema.parse({
                project: input.project, expectedRevision: row.status === 'absent' ? 'absent' : row.revision, content: null,
            }), signal);
        },
    };
}

async function withTrustAccount<T>(scope: ServerAccountScope, signal: AbortSignal | undefined,
    operation: (client: ReturnType<typeof createProjectTrustClientForAccount>) => Promise<T>): Promise<T> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    let account: LazyActionAccountContext | undefined;
    try {
        account = await captureLazyActionAccountContext(scope.serverId, signal);
        if (account.accountId !== scope.accountId) return failure('action_account_scope_changed');
        return await operation(createProjectTrustClientForAccount(account));
    } catch (error) {
        if (error instanceof ProjectTrustOperationError) throw error;
        preserveScopeFailure(error);
        if (signal?.aborted) return failure('cancelled');
        if (error instanceof Error && error.message === 'action_home_signed_out') return failure('unauthorized');
        return failure('project_trust_storage_unavailable');
    } finally { account?.dispose(); }
}
export function readProjectTrust(scope: ServerAccountScope, project: QualifiedProjectTrustProjectV1, signal?: AbortSignal): Promise<OpenedProjectTrustRead> {
    return withTrustAccount(scope, signal, client => client.read(project, signal));
}
/** Called by the human decision owner (UI control or approved Action); server requirePresentUser is the grant authority. */
export function rememberReviewedProjectEffect(scope: ServerAccountScope, decision: RememberReviewedProjectEffect, signal?: AbortSignal): Promise<ProjectTrustMutationResponseV1> {
    return withTrustAccount(scope, signal, client => client.remember(decision, signal));
}
