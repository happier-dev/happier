import axios from '@/api/client/credentialAxios';
import { type AxiosResponse } from 'axios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { randomBytes } from 'node:crypto';
import {
    PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_MIGRATION_LIST_PATH_V1, PROJECT_TRUST_ROUTE_V1,
    ProjectTrustInventoryResponseV1Schema, ProjectTrustMutationResponseV1Schema, projectTrustRowsForRevocationV1,
    ProjectTrustReadResponseV1Schema, ProjectTrustValueV1Schema, QualifiedProjectTrustProjectV1Schema,
    ProjectWorkflowTrustReadResponseV1Schema,
    StoredProjectTrustValueV1Schema, StoredProjectWorkflowTrustValueV1Schema, ProjectWorkflowTrustValueV1Schema,
    assertProjectTrustRowContentForModeV1, assertProjectTrustValueBindingV1, PROJECT_WORKFLOW_TRUST_PURPOSE_V1,
    PROJECT_CHECKOUT_TEARDOWN_TRUST_READ_ROLE_V1, createRepositoryWorkflowTrustApprovalHttpProofV1,
    replaceProjectWorkflowTrustDigestsV1,
    type ProjectTrustContentV1, type ProjectTrustRowContentV1, type ProjectTrustRowMutationRequestV1, type ProjectTrustMutationResponseV1,
    type ProjectTrustRevocationInputV1, type ProjectTrustRevocationListRowV1, type ProjectTrustValueV1, type ProjectWorkflowTrustContentV1, type ProjectWorkflowTrustValueV1, type QualifiedProjectTrustProjectV1,
} from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext, admitAccountWritePolicy,
    type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ActionRequiredAuthority } from '@happier-dev/protocol/actions/metadata';
import { isProjectCheckoutRemovalActionIdV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';

import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { ExternalActionExecutionAuthorizationV1, ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';

const StoredTrustReadResponseSchema = createStoredReadSchema(ProjectTrustReadResponseV1Schema);
const StoredTrustListResponseSchema = createStoredReadSchema(ProjectTrustInventoryResponseV1Schema);
const StoredWorkflowTrustReadResponseSchema = createStoredReadSchema(ProjectWorkflowTrustReadResponseV1Schema);

export type OpenedProjectTrustRead =
    | Readonly<{ status: 'present'; revision: number; value: ProjectTrustValueV1 }>
    | Readonly<{ status: 'absent' }>
    | Readonly<{ status: 'deleted'; revision: number }>;

type ProjectSetupRememberedConsent =
    | Readonly<{ kind: 'trusted'; reviewedEffectDigest: string }>
    | Readonly<{
        kind: 'pendingApproval';
        code: 'project_setup_consent_required';
        reason: 'absent' | 'changed';
        reviewedEffectDigest: string;
    }>;
export type ProjectCheckoutTeardownConsent = (reviewedEffectDigest: string) => Promise<ProjectSetupRememberedConsent>;
export type ProjectWorkflowTrustSnapshot = Readonly<{
    project: QualifiedProjectTrustProjectV1;
    expectedRevision: number | 'absent';
    digestsByPath: Readonly<Record<string, string>>;
    earlierDigestsByPath?: ProjectWorkflowTrustValueV1['earlierDigestsByPath'];
    storedValue?: ProjectWorkflowTrustValueV1;
}>;
type ProjectTrustReviewedEffect = Readonly<ProjectTrustValueV1 & {
    purpose?: never; expectedRevision: number | 'absent'; authority: ActionRequiredAuthority; currentEffectDigest: string;
}> | Readonly<{
    purpose: typeof PROJECT_WORKFLOW_TRUST_PURPOSE_V1; snapshot: ProjectWorkflowTrustSnapshot;
    reviewedDigestsByPath: Readonly<Record<string, string>>; authority: ActionRequiredAuthority;
    approvalArtifactId?: string;
}>;

export function resolveProjectTeardownConsent(trust: Pick<ProjectTrustValueV1, 'reviewedEffectDigest'> | null, reviewedEffectDigest: string): ProjectSetupRememberedConsent {
    return trust?.reviewedEffectDigest === reviewedEffectDigest
        ? { kind: 'trusted', reviewedEffectDigest }
        : { kind: 'pendingApproval', code: 'project_setup_consent_required', reason: trust ? 'changed' : 'absent', reviewedEffectDigest };
}

function fail(code: string, options?: ErrorOptions): never {
    throw Object.assign(new Error(code, options), { code });
}
function requirePresentUserConsent(authority: ActionRequiredAuthority, refusal: 'project_setup_consent_required' | 'present_user_required'): void {
    if (authority !== 'present_user') fail(refusal);
}
/** The same mode/binding codec serves ordinary and admitted private requester custody. */
export function createProjectSetupTrustRowCipher(input: Readonly<{
    mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; writePolicy: AdmittedAccountWritePolicy;
    readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>) {
    async function openPayload(content: ProjectTrustRowContentV1): Promise<unknown> {
        try { assertProjectTrustRowContentForModeV1(content, input.mode); }
        catch { return fail('project_trust_content_mode_mismatch'); }
        if (content.t === 'plain') return content.v;
        if (!input.material) return fail('project_trust_encryption_material_unavailable');
        return (await openAccountScopedBlobCiphertextWithHistory({ kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: input.material, ciphertext: content.c, readPredecessorHistory: input.readPredecessorHistory }))?.value;
    }
    function bindOpened<T extends { project: QualifiedProjectTrustProjectV1 }>(
        parsed: { success: true; data: T } | { success: false }, project: QualifiedProjectTrustProjectV1,
    ): T {
        if (!parsed.success) return fail('project_trust_storage_unavailable');
        try { return assertProjectTrustValueBindingV1(parsed.data, project); }
        catch { return fail('project_trust_identity_mismatch'); }
    }
    function sealPayload<T extends ProjectTrustValueV1 | ProjectWorkflowTrustValueV1>(payload: T): { t: 'plain'; v: T } | { t: 'encrypted'; c: string } {
        return input.mode === 'plain' ? { t: 'plain', v: payload } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, material: input.material ?? fail('project_trust_encryption_material_unavailable'),
            payload, randomBytes: size => new Uint8Array(randomBytes(size)), writePolicy: input.writePolicy,
        }) };
    }
    return {
        open: async (project: QualifiedProjectTrustProjectV1, content: ProjectTrustContentV1): Promise<ProjectTrustValueV1> =>
            bindOpened(StoredProjectTrustValueV1Schema.safeParse(await openPayload(content)), project),
        seal: (value: ProjectTrustValueV1): ProjectTrustContentV1 => sealPayload(ProjectTrustValueV1Schema.parse(value)),
        openWorkflows: async (project: QualifiedProjectTrustProjectV1, content: ProjectWorkflowTrustContentV1): Promise<ProjectWorkflowTrustValueV1> =>
            bindOpened(StoredProjectWorkflowTrustValueV1Schema.safeParse(await openPayload(content)), project),
        sealWorkflows: (value: ProjectWorkflowTrustValueV1): ProjectWorkflowTrustContentV1 => sealPayload(StoredProjectWorkflowTrustValueV1Schema.parse(value)),
    };
}

/** The approving Account is the authenticated transport principal, including on foreign Machines. */
export type ProjectSetupTrustClientInput = Readonly<{
    credentials?: StoredCredentials;
    workflowTrustReadCredentials?: StoredCredentials;
    serverHttpBaseUrl: string;
    carriedProject?: import('@/workspaces/projectAccountRows').CarriedProjectAccountRows;
    authorization?: ExternalActionExecutionAuthorizationV1;
    effectActionId?: string;
    signal?: AbortSignal;
}>;
export function createProjectSetupTrustClient(input: ProjectSetupTrustClientInput) {
    // Keep the signed headers and destination on the same admitted Home transport.
    const requesterHttp = input.authorization?.requesterHttpProjection;
    const baseUrl = (requesterHttp?.serverHttpBaseUrl ?? input.serverHttpBaseUrl).replace(/\/$/u, '');
    const options = {
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.credentials?.token ?? ''}` },
        validateStatus: () => true,
    };
    async function assertCurrent() {
        if (!input.authorization) {
            input.signal?.throwIfAborted();
            if (!input.credentials) return fail('project_trust_encryption_material_unavailable');
            return;
        }
        const account = input.authorization.requesterAccountProjection;
        if (!account || !requesterHttp || account.accountId !== input.authorization.binding.accountId || account.accountId !== requesterHttp.accountId
            || account.serverId !== requesterHttp.serverId || !await account.isCurrent() || !await requesterHttp.isCurrent()
            || input.signal?.aborted) return fail('project_trust_storage_unavailable');
    }
    async function modeContext(workflowTrustReadCredentials?: StoredCredentials) {
        await assertCurrent();
        const projection = input.authorization?.requesterAccountProjection;
        if (projection && workflowTrustReadCredentials && readAccountIdFromToken(workflowTrustReadCredentials.token) !== projection.accountId) {
            return fail('project_trust_encryption_material_unavailable');
        }
        if (projection && !workflowTrustReadCredentials) {
            const mode = projection.accountEncryptionMode;
            const cipher = await projection.resolveProjectTrustRowCipher?.().catch(() => fail('project_trust_encryption_material_unavailable'));
            if (cipher) return { mode, cipher };
            if (mode === 'e2ee') return fail('project_trust_encryption_material_unavailable');
            return { mode, cipher: createProjectSetupTrustRowCipher({ mode, material: null, writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) }) };
        }
        const credentials = workflowTrustReadCredentials ?? input.credentials ?? fail('project_trust_encryption_material_unavailable');
        const currentness = await fetchAccountEncryptionCurrentness({ token: credentials.token, credentials, serverBaseUrl: baseUrl, signal: input.signal })
            .catch((cause: unknown) => fail('project_trust_storage_unavailable', { cause }));
        const admitted = await resolveCliAccountContentStorageForIdentity({ currentness, credentials, signal: input.signal, predecessor: 'read',
            predecessorHistoryHome: { serverBaseUrl: baseUrl } })
            .catch(() => fail('project_trust_encryption_material_unavailable'));
        if (projection && projection.accountEncryptionMode !== admitted.mode) return fail('project_trust_content_mode_mismatch');
        return { mode: admitted.mode, cipher: createProjectSetupTrustRowCipher({
            mode: admitted.mode, material: admitted.material,
            writePolicy: admitted.admittedWritePolicy, readPredecessorHistory: admitted.readPredecessorHistory,
        }) };
    }
    async function request(operation: 'read' | 'list' | 'mutate', body: unknown, reviewedChild?: ReviewedActionChildHttpProofV1): Promise<unknown> {
        await assertCurrent();
        const path = operation === 'list' ? PROJECT_TRUST_MIGRATION_LIST_PATH_V1 : `${PROJECT_TRUST_ROUTE_V1}/${operation}`;
        const requesterHeaders = input.authorization ? await requesterHttp!.createRequestHeaders({
            effectActionId: input.effectActionId ?? input.authorization.binding.actionId, method: 'POST', path, body,
            ...(input.signal ? { signal: input.signal } : {}),
            ...(reviewedChild ? { reviewedChild } : {}),
        }) : null;
        if (input.authorization && !requesterHeaders) return fail('project_trust_storage_unavailable');
        let response: AxiosResponse<unknown>;
        try {
            response = await axios.post<unknown>(`${baseUrl}${path}`, body, { ...options,
                ...(requesterHeaders ? { headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...requesterHeaders } } : {}),
                ...(input.signal ? { signal: input.signal } : {}),
            });
        } catch (error) {
            // A change that was sent stays unknown, also when the person stops waiting for it.
            if (operation !== 'mutate' && input.signal?.aborted) throw error;
            return operation === 'mutate' ? fail('outcome_unknown') : fail('project_trust_storage_unavailable', { cause: error });
        }
        // A returned refusal is definitive; a transport failure after issuing a mutation is not.
        if (response.status < 200 || response.status >= 300) {
            const body = response.data && typeof response.data === 'object' ? response.data as Record<string, unknown> : null;
            const typedCode = typeof body?.errorCode === 'string' && body.errorCode.trim()
                ? body.errorCode.trim()
                : typeof body?.error === 'string' && body.error.trim()
                    ? body.error.trim()
                    : null;
            return typedCode ? fail(typedCode)
                : fail('project_trust_storage_unavailable', { cause: createHttpStatusError(response.status, 'project_trust_request_failed') });
        }
        // The Home's answer to a change stands; only a read is withheld from a caller that is gone.
        if (operation !== 'mutate') await assertCurrent();
        return response.data;
    }
    async function mutate(body: ProjectTrustRowMutationRequestV1, reviewedChild?: ReviewedActionChildHttpProofV1): Promise<ProjectTrustMutationResponseV1> {
        const parsed = ProjectTrustMutationResponseV1Schema.safeParse(await request('mutate', body, reviewedChild));
        if (!parsed.success) return fail('outcome_unknown');
        return parsed.data;
    }
    async function open(project: QualifiedProjectTrustProjectV1, content: ProjectTrustContentV1, context: Awaited<ReturnType<typeof modeContext>>): Promise<ProjectTrustValueV1> {
        const value = await context.cipher.open(project, content);
        await assertCurrent();
        return value;
    }
    async function qualifyProject(projectInput: QualifiedProjectTrustProjectV1): Promise<QualifiedProjectTrustProjectV1> {
        const project = QualifiedProjectTrustProjectV1Schema.parse(projectInput);
        if (input.authorization) {
            const profileId = input.authorization.requesterAccountProjection?.serverId;
            if (!profileId || !await isServerProfileHomeIdentity(profileId, project.serverId)) return fail('project_trust_identity_mismatch');
        }
        return project;
    }
    async function read(projectInput: QualifiedProjectTrustProjectV1, reviewedChild?: ReviewedActionChildHttpProofV1): Promise<OpenedProjectTrustRead> {
        const project = await qualifyProject(projectInput);
        const context = await modeContext();
        const parsed = StoredTrustReadResponseSchema.safeParse(await request('read', { project }, reviewedChild));
        if (!parsed.success) return fail('project_trust_storage_unavailable');
        const row = parsed.data;
        return row.status === 'present' ? { status: 'present', revision: row.revision, value: await open(project, row.content, context) } : row;
    }
    async function readCheckoutTeardownTrust(project: QualifiedProjectTrustProjectV1): Promise<Pick<ProjectTrustValueV1, 'reviewedEffectDigest'> | null> {
        const sent = await readSentSetup(project);
        if (sent) return sent.trustedSetup ? { reviewedEffectDigest: sent.trustedSetup } : null;
        const binding = input.authorization?.binding;
        const proof = binding && isProjectCheckoutRemovalActionIdV1(binding.actionId) ? {
            actionId: binding.actionId, role: PROJECT_CHECKOUT_TEARDOWN_TRUST_READ_ROLE_V1,
            inputDigest: binding.requestEnvelopeDigest,
        } : undefined;
        const row = await read(project, proof);
        return row.status === 'present' ? row.value : null;
    }
    /** What an encrypted guest's own device sent for this Project: this computer can't open their saved yes. Undefined for everybody else. */
    async function readSentSetup(project: QualifiedProjectTrustProjectV1) {
        const sent = input.carriedProject?.rows ?? input.authorization?.requesterAccountProjection?.projectRequestRows?.sent;
        if (!sent) return undefined;
        if (input.carriedProject) await input.carriedProject.assertCurrent();
        else await assertCurrent();
        return sent.setups?.find(({ key }) => key.serverId === project.serverId && key.projectKey === project.projectId)?.value ?? {};
    }
    return {
        read: (project: QualifiedProjectTrustProjectV1) => read(project),
        async resolveConsent(project: QualifiedProjectTrustProjectV1, reviewedEffectDigest: string): Promise<ProjectSetupRememberedConsent> {
            if (!reviewedEffectDigest) return fail('project_setup_effect_unavailable');
            const sent = await readSentSetup(project);
            if (sent) return resolveProjectTeardownConsent(sent.trustedSetup ? { reviewedEffectDigest: sent.trustedSetup } : null, reviewedEffectDigest);
            const row = await read(project);
            return resolveProjectTeardownConsent(row.status === 'present' ? row.value : null, reviewedEffectDigest);
        },
        readCheckoutTeardownTrust,
        /** The accepted checkout supplies the Project before teardown can retire its rows. */
        captureCheckoutTeardownConsent(project: QualifiedProjectTrustProjectV1): ProjectCheckoutTeardownConsent {
            let trust: ReturnType<typeof readCheckoutTeardownTrust> | undefined;
            return async reviewedEffectDigest => {
                if (!reviewedEffectDigest) return fail('project_setup_effect_unavailable');
                trust ??= readCheckoutTeardownTrust(project);
                const consent = resolveProjectTeardownConsent(await trust, reviewedEffectDigest);
                // A saved yes stays admitted for this removal. Without one the person is asked, and their answer is read next time.
                if (consent.kind === 'pendingApproval') trust = undefined;
                return consent;
            };
        },
        async list(project?: QualifiedProjectTrustProjectV1): Promise<ProjectTrustRevocationListRowV1[]> {
            const context = await modeContext();
            const parsed = StoredTrustListResponseSchema.safeParse(await request('list', project ? { project } : {}));
            if (!parsed.success) return fail('project_trust_storage_unavailable');
            return Promise.all(projectTrustRowsForRevocationV1(parsed.data.rows).map(async row => {
                if (project && (row.project.serverId !== project.serverId || row.project.projectId !== project.projectId)) return fail('project_trust_identity_mismatch');
                const { project: qualifiedProject, revision } = row;
                if ('purpose' in row) return { project: qualifiedProject, revision, purpose: row.purpose };
                return { project: qualifiedProject, revision, value: await open(qualifiedProject, row.content, context) };
            }));
        },
        async approveReviewedEffect(decision: ProjectTrustReviewedEffect): Promise<ProjectTrustMutationResponseV1> {
            // Only the human-decision consumer calls this producer; Action input has no grant arm.
            if (decision.purpose === PROJECT_WORKFLOW_TRUST_PURPOSE_V1) {
                requirePresentUserConsent(decision.authority, 'present_user_required');
                const { snapshot, reviewedDigestsByPath } = decision;
                const { cipher } = await modeContext();
                if (!cipher.sealWorkflows) return fail('project_trust_encryption_material_unavailable');
                const content = cipher.sealWorkflows(replaceProjectWorkflowTrustDigestsV1(snapshot,
                    { ...snapshot.digestsByPath, ...reviewedDigestsByPath }, snapshot.storedValue));
                const mutation = { project: snapshot.project, purpose: decision.purpose, expectedRevision: snapshot.expectedRevision, content };
                const reviewedChild = decision.approvalArtifactId ? createRepositoryWorkflowTrustApprovalHttpProofV1({
                    accountId: input.authorization?.binding.accountId ?? fail('present_user_required'),
                    artifactId: decision.approvalArtifactId, mutation,
                }) : undefined;
                return mutate(mutation, reviewedChild);
            }
            requirePresentUserConsent(decision.authority, 'project_setup_consent_required');
            if (decision.reviewedEffectDigest !== decision.currentEffectDigest) return fail('project_setup_effect_changed');
            const value: ProjectTrustValueV1 = { project: decision.project, reviewedEffectDigest: decision.reviewedEffectDigest, approvedAtMs: decision.approvedAtMs };
            const context = await modeContext();
            const content = context.cipher.seal(value);
            return mutate({ project: value.project, expectedRevision: decision.expectedRevision, content });
        },
        async readWorkflowTrust(projectInput: QualifiedProjectTrustProjectV1): Promise<ProjectWorkflowTrustSnapshot> {
            const project = await qualifyProject(projectInput);
            const sent = await readSentSetup(project);
            if (sent) return { project, expectedRevision: 'absent',
                digestsByPath: sent.trustedWorkflows ?? {} };
            const { cipher } = await modeContext(input.workflowTrustReadCredentials);
            const parsed = StoredWorkflowTrustReadResponseSchema.safeParse(await request('read', { project, purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1 }));
            if (!parsed.success) return fail('project_trust_storage_unavailable');
            const row = parsed.data;
            if (row.status !== 'present') return { project, expectedRevision: row.status === 'absent' ? 'absent' : row.revision, digestsByPath: {} };
            if (!cipher.openWorkflows) return fail('project_trust_encryption_material_unavailable');
            const value = await cipher.openWorkflows(project, row.content);
            await assertCurrent();
            const { digestsByPath, earlierDigestsByPath } = value;
            return { project, expectedRevision: row.revision, digestsByPath,
                ...(earlierDigestsByPath ? { earlierDigestsByPath } : {}),
                ...(Object.keys(value).some(key => !Object.hasOwn(ProjectWorkflowTrustValueV1Schema.shape, key)) ? { storedValue: value } : {}) };
        },
        async revoke(revocation: ProjectTrustRevocationInputV1): Promise<ProjectTrustMutationResponseV1> {
            const row = await read(revocation.project);
            if (row.status === 'present' && (row.revision !== revocation.expectedRevision || row.value.reviewedEffectDigest !== revocation.expectedEffectDigest)) {
                return { status: 'conflict', revision: row.revision };
            }
            return mutate({ project: revocation.project, expectedRevision: row.status === 'absent' ? 'absent' : row.revision, content: null });
        },
    };
}
