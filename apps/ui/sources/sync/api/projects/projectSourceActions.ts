import {
    ProjectSourcesListInputV1Schema, ProjectSourcesListOutputV1Schema,
    ProjectSourcesReadInputV1Schema, ProjectSourcesReadOutputV1Schema,
    PROJECT_SOURCES_READ_BATCH_PATH_V1, ProjectSourcesReadBatchOutputV1Schema, ProjectSourcesFailureV1Schema,
    type ProjectSourcesReadOutputV1,
    ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateOutputV1Schema,
    ProjectSourcesUpdateInputV1Schema, ProjectSourcesUpdateOutputV1Schema, type ProjectSourcesUpdateInputV1,
    ProjectSourcesDeleteInputV1Schema, ProjectSourcesDeleteOutputV1Schema,
    type ProjectSourceListItemV1, type ProjectSourcesFailureV1,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/teams';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectConfirmedActionHttpRefusal, readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { WorkflowDefinitionArtifactOperations } from '@happier-dev/protocol/actions';
import type { CredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import type { ServerFetch } from '@/sync/http/client';
import { classifyHttpMutationRequestFailure } from '@/sync/http/mutationRequestOutcome';
import { changesProjectSourceAudienceV1, prepareProjectSourceUpdateV1, type ProjectSourceArtifactReadOptionsV1, type ProjectSourceVersionMovePortsV1 } from '@happier-dev/protocol/projects/sources/projectSourceAttachmentAdmissionV1';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import { withUiPromptLibraryArtifactReader } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createScopedBatchResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

export type ListedProjectSourceRequirements = Readonly<{
    scope: ServerAccountScope;
    rows: ReadonlyMap<string, ProjectSourceListItemV1>;
}>;

type SourceAccountPort = ServerAccountScope & Readonly<{
    credentialAuthorityKind: CredentialAuthorityKind;
    request: ServerFetch;
    readTransport?: CapturedServerReadTransport;
    assertCurrent(): void;
    workflowArtifacts: Readonly<{
        read(artifactId: string, options?: ProjectSourceArtifactReadOptionsV1): ReturnType<WorkflowDefinitionArtifactOperations['read']>;
    }>;
}>;
type Schema<T> = Readonly<{ parse(value: unknown): T }>;

type SourceReadAnswer = ProjectSourcesReadOutputV1 | ActionExecuteFailure | undefined;
const sourceBatchReads = createScopedBatchResolutionSingleFlight<SourceReadAnswer>();

async function readProjectSourceBatch(transport: CapturedServerReadTransport, sourceId: string, signal?: AbortSignal): Promise<SourceReadAnswer> {
    const results = await sourceBatchReads.run('project-source-detail-v1', [sourceId], async (ids, sharedSignal) => {
        if (ids.length === 1) return new Map([[ids[0]!, undefined]]);
        return transport.read(PROJECT_SOURCES_READ_BATCH_PATH_V1, {
            method: 'POST', headers: { 'content-type': 'application/json', accept: LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 },
            body: JSON.stringify({ sourceIds: ids }), signal: sharedSignal,
        }, undefined, async response => {
            const body: unknown = await response.json().catch(() => null);
            const forAll = (answer: SourceReadAnswer) => new Map(ids.map(id => [id, answer]));
            if (!response.ok) {
                // Older Homes report an unknown route before any domain handler can run.
                if (response.status === 404 && body && typeof body === 'object'
                    && 'error' in body && body.error === 'Not found'
                    && 'path' in body && body.path === PROJECT_SOURCES_READ_BATCH_PATH_V1
                    && 'method' in body && body.method === 'POST') return forAll(undefined);
                const failure = ProjectSourcesFailureV1Schema.safeParse(body);
                if (failure.success) return forAll(failure.data);
                const errorCode = response.status === 401 ? 'action_home_signed_out'
                    : response.status === 403 ? 'action_forbidden' : 'invalid_action_output';
                return forAll(projectConfirmedActionHttpRefusal(readActionFailureEnvelope(body)
                    ?? { ok: false, errorCode, error: errorCode }, response.status, body));
            }
            const batch = ProjectSourcesReadBatchOutputV1Schema.safeParse(body);
            const invalid = () => forAll({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
            if (!batch.success || batch.data.results.length !== ids.length) return invalid();
            const remaining = new Set(ids);
            const rows = new Map<string, SourceReadAnswer>();
            for (const { sourceId, result } of batch.data.results) {
                if (!remaining.delete(sourceId) || (result.ok && result.source.id !== sourceId)) return invalid();
                rows.set(sourceId, result);
            }
            return rows;
        });
    }, { scope: [transport.scope ?? transport.key, transport.key], signal });
    return results.get(sourceId);
}

/** Transport below the Action front door, bound to its authenticated Account channel. */
export function createProjectSourceActionDeps(account: SourceAccountPort, options: Readonly<{
    /** Reuse Source metadata admitted by the catalog for this requirement-name read. */
    listedRequirements?: ListedProjectSourceRequirements;
    versionMove?(context?: ActionExecutorContext): ProjectSourceVersionMovePortsV1 | undefined;
    /** Keyholder delivery of the Source's deployment content to its committed audience (best effort). */
    prepareDeploymentRecipients?(input: Readonly<{ serverId: string; projectSourceId: string; shares?: ItemSharesV1 }>, context?: ActionExecutorContext): Promise<unknown>;
    prepareTelemetryCollectorGrant?(input: ProjectSourcesUpdateInputV1, context?: ActionExecutorContext, shares?: ItemSharesV1):
        ReturnType<NonNullable<Parameters<typeof prepareProjectSourceUpdateV1>[0]['prepareTelemetryCollectorGrant']>>;
}> = {}) {
    const scopeFailure = (error: unknown): ActionExecuteFailure | null => error instanceof Error
        && 'code' in error && error.code === 'action_account_scope_changed'
        ? { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } : null;
    async function inSourceHome<T>(serverId: string, run: () => Promise<T>): Promise<T | ActionExecuteFailure> {
        try {
            admitHome(serverId);
            account.assertCurrent();
            return await run();
        } catch (error) {
            const failure = scopeFailure(error);
            if (failure) return failure;
            throw error;
        }
    }
    async function request<T>(path: string, method: string, input: unknown, schema: Schema<T>, context?: ActionExecutorContext): Promise<T | ActionExecuteFailure | ProjectSourcesFailureV1> {
        let issued = false;
        try {
            account.assertCurrent();
            context?.signal?.throwIfAborted();
            const response = await account.request(path, { method,
                headers: { accept: LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1, ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
                ...(input === undefined ? {} : { body: JSON.stringify(input) }),
                ...(context?.signal ? { signal: context.signal } : {}),
            }, { onIssued: () => { issued = true; } });
            // A Source refusal is a domain result, including its current conflict row.
            // Parsing it at every status preserves that result instead of collapsing it to HTTP prose.
            let output: T;
            let payload: unknown;
            try { payload = await response.json(); output = schema.parse(payload); }
            catch (error) {
                const code = response.status === 404 || response.status === 405 ? 'unsupported_action'
                    : response.status === 401 ? 'action_home_signed_out' : response.status === 403 ? 'action_forbidden' : null;
                if (code) return { ok: false, errorCode: code, error: code };
                const fallback = method === 'GET' ? 'invalid_action_output' : 'outcome_unknown';
                return projectConfirmedActionHttpRefusal<ActionExecuteFailure>(
                    { ok: false, errorCode: fallback, error: fallback }, response.status, payload,
                );
            }
            if (method === 'GET') {
                context?.signal?.throwIfAborted();
                account.assertCurrent();
            }
            return projectConfirmedActionHttpRefusal(output, response.status, payload);
        } catch (error) {
            return requestFailure(error, method, issued, context?.signal);
        }
    }
    function requestFailure(error: unknown, method: string, issued: boolean, signal?: AbortSignal): ActionExecuteFailure {
        const failure = scopeFailure(error);
        if (failure) return failure;
        const rawCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.trim()
            ? error.code.trim()
            : null;
        if (rawCode && rawCode !== 'ECONNREFUSED' && rawCode !== 'ECONNRESET' && rawCode !== 'ETIMEDOUT' && rawCode !== 'ENOTFOUND' && rawCode !== 'ERR_NETWORK') {
            return { ok: false, errorCode: rawCode, error: rawCode };
        }
        const outcome = classifyHttpMutationRequestFailure({ error, issued, signal });
        const errorCode = outcome === 'cancelled' || (method === 'GET' && signal?.aborted) ? 'cancelled'
            : method !== 'GET' && outcome === 'outcome_unknown' ? 'outcome_unknown' : 'home_unreachable';
        return { ok: false, errorCode, error: errorCode };
    }
    function admitHome(serverId: string) {
        if (!areServerProfileIdentifiersEquivalent(serverId, account.serverId)) throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
    return {
        projectSourcesList: async (raw: Parameters<typeof ProjectSourcesListInputV1Schema.parse>[0], context?: ActionExecutorContext) => {
            const input = ProjectSourcesListInputV1Schema.parse(raw);
            const query = new URLSearchParams({ serverId: input.serverId });
            if (input.query !== undefined) query.set('query', input.query);
            if (input.audience) query.set('audience', JSON.stringify(input.audience));
            if (input.sharedWithTeamId) query.set('sharedWithTeamId', input.sharedWithTeamId);
            if (input.cursor) query.set('cursor', input.cursor);
            if (input.limit !== undefined) query.set('limit', String(input.limit));
            return inSourceHome(input.serverId, () => request(`/v1/projects/sources?${query}`, 'GET', undefined, ProjectSourcesListOutputV1Schema, context));
        },
        projectSourcesRead: async (raw: Parameters<typeof ProjectSourcesReadInputV1Schema.parse>[0], context?: ActionExecutorContext) => {
            const input = ProjectSourcesReadInputV1Schema.parse(raw);
            return inSourceHome(input.serverId, async () => {
                context?.signal?.throwIfAborted();
                const listed = options.listedRequirements;
                const source = listed?.scope.accountId === account.accountId
                    && areServerProfileIdentifiersEquivalent(listed.scope.serverId, account.serverId)
                    ? listed.rows.get(input.sourceId) : undefined;
                if (source) return { ok: true as const, source, canManage: false };
                if (account.readTransport && account.credentialAuthorityKind === 'account' && context?.surface === 'ui'
                    && context.authority === 'present_user' && !context.externalActionCredential
                    && !context.externalActionExecutionAuthorization && !context.rpcSessionAuthorization) {
                    try {
                        const answer = await readProjectSourceBatch(account.readTransport, input.sourceId, context.signal);
                        context.signal?.throwIfAborted();
                        account.assertCurrent();
                        if (answer !== undefined) return answer;
                    } catch (error) {
                        return requestFailure(error, 'GET', false, context.signal);
                    }
                }
                return request(`/v1/projects/sources/${encodeURIComponent(input.sourceId)}?serverId=${encodeURIComponent(input.serverId)}`,
                    'GET', undefined, ProjectSourcesReadOutputV1Schema, context);
            });
        },
        projectSourcesCreate: async (raw: Parameters<typeof ProjectSourcesCreateInputV1Schema.parse>[0], context?: ActionExecutorContext) => {
            const input = ProjectSourcesCreateInputV1Schema.parse(raw);
            return inSourceHome(input.serverId, () => request('/v1/projects/sources', 'POST', input, ProjectSourcesCreateOutputV1Schema, context));
        },
        projectSourcesUpdate: async (raw: Parameters<typeof ProjectSourcesUpdateInputV1Schema.parse>[0], context?: ActionExecutorContext, shares?: ItemSharesV1) => {
            let input = ProjectSourcesUpdateInputV1Schema.parse(raw);
            return inSourceHome(input.serverId, async () => {
                if (input.patch.attachment?.kind === 'attach' || changesProjectSourceAudienceV1(input)) {
                    account.assertCurrent();
                    const opened = context?.surface === 'ui' && account.credentialAuthorityKind === 'account'
                        && isPresentUserHostInvocation(context) ? context.openedProjectSourceForUpdate : undefined;
                    const openedSource = opened?.accountId === account.accountId
                        && areServerProfileIdentifiersEquivalent(opened.serverId, account.serverId) ? opened.source : undefined;
                    const admission = await prepareProjectSourceUpdateV1({
                        input, openedSource, signal: context?.signal, versionMove: options.versionMove?.(context), ...(shares ? { shares } : {}),
                        prepareTelemetryCollectorGrant: options.prepareTelemetryCollectorGrant
                            ? request => options.prepareTelemetryCollectorGrant!(request, context, shares) : undefined,
                        readSource: () => request(`/v1/projects/sources/${encodeURIComponent(input.sourceId)}?serverId=${encodeURIComponent(input.serverId)}`,
                            'GET', undefined, ProjectSourcesReadOutputV1Schema, context),
                        readArtifact: async (ref, options) => {
                            if (areServerProfileIdentifiersEquivalent(ref.serverId, account.serverId)) return account.workflowArtifacts.read(ref.artifactId, options);
                            // Delegation on this Home cannot borrow the user's foreign
                            // credentials. Ordinary reads capture that Home independently.
                            if (account.credentialAuthorityKind === 'api_token'
                                || context?.externalActionCredential || context?.externalActionExecutionAuthorization) return null;
                            const opened = await withUiPromptLibraryArtifactReader(reader => reader.readArtifact(ref), {
                                serverId: account.serverId, signal: options?.signal,
                            });
                            return opened ? { artifactId: opened.id, header: opened.header } : null;
                        },
                    });
                    account.assertCurrent();
                    if (!admission.ok) return admission;
                    if (admission.telemetryCollectorGrant !== undefined) {
                        input = { ...input, patch: { ...input.patch, telemetryCollectorGrant: admission.telemetryCollectorGrant } };
                    }
                }
                const updated = await request(`/v1/projects/sources/${encodeURIComponent(input.sourceId)}`, 'PATCH', input, ProjectSourcesUpdateOutputV1Schema, context);
                if (changesProjectSourceAudienceV1(input) && 'ok' in updated && updated.ok === true) {
                    await options.prepareDeploymentRecipients?.({ serverId: input.serverId, projectSourceId: input.sourceId, ...(shares ? { shares } : {}) }, context);
                }
                return updated;
            });
        },
        projectSourcesDelete: async (raw: Parameters<typeof ProjectSourcesDeleteInputV1Schema.parse>[0], context?: ActionExecutorContext) => {
            const input = ProjectSourcesDeleteInputV1Schema.parse(raw);
            return inSourceHome(input.serverId, () => request(`/v1/projects/sources/${encodeURIComponent(input.sourceId)}`, 'DELETE', input, ProjectSourcesDeleteOutputV1Schema, context));
        },
    };
}
