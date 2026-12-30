import axios from '@/api/client/credentialAxios';
import { isAxiosError } from 'axios';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectUnsignedHomeAuthorizationHttpFailure, SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { createHttpStatusError, readHomeGatewayPageError } from '@/api/client/httpStatusError';
import { projectConfirmedActionHttpRefusal } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { classifyHomeDomainHttpMutationFailureV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { admitProjectSourceAttachmentV1, changesProjectSourceAudienceV1, prepareProjectSourceUpdateV1, type ProjectSourceVersionMovePortsV1 } from '@happier-dev/protocol/projects/sources/projectSourceAttachmentAdmissionV1';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/teams';
import type { ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { isReviewRecordWriteActionIdV1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import {
  ProjectSourcesListInputV1Schema, ProjectSourcesListOutputV1Schema,
  ProjectSourcesReadInputV1Schema, ProjectSourcesReadOutputV1Schema,
  ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateOutputV1Schema,
  ProjectSourcesUpdateInputV1Schema, ProjectSourcesUpdateOutputV1Schema,
  ProjectSourcesDeleteInputV1Schema, ProjectSourcesDeleteOutputV1Schema,
  type ProjectSourcesFailureV1,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';

type SourceActionId = 'projects.sources.list' | 'projects.sources.read' | 'projects.sources.create' | 'projects.sources.update' | 'projects.sources.delete';
type SourceActionDeps = Pick<ActionExecutorDeps, 'projectSourcesList' | 'projectSourcesRead' | 'projectSourcesCreate' | 'projectSourcesUpdate' | 'projectSourcesDelete'>;
type Schema<T> = Readonly<{ parse(value: unknown): T }>;
type SourceArtifactReader = Parameters<typeof admitProjectSourceAttachmentV1>[0]['readArtifact'];
type SourcePreparation = Awaited<ReturnType<typeof prepareProjectSourceUpdateV1>>;
const failure = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode });

/** CLI carrier of the Source contract; Account admission and request authority remain host-owned. */
export function createCliProjectSourceActionDeps(params: Readonly<{
  serverHttpBaseUrl: string;
  /** Session preparation consumes the read failure before projecting the public Action result. */
  preserveReadTransportErrors?: true;
  admitAccount(serverId: string, context: ActionExecutorContext): ActionExecuteFailure | null | Promise<ActionExecuteFailure | null>;
  resolveRequestHeaders(context: ActionExecutorContext, actionId: ActionId,
    request: Readonly<{ method: string; path: string; body?: unknown }>): Readonly<Record<string, string>> | null
      | Promise<Readonly<Record<string, string>> | null>;
  readArtifact?(ref: Parameters<SourceArtifactReader>[0], options: Parameters<SourceArtifactReader>[1],
    context: ActionExecutorContext): ReturnType<SourceArtifactReader>;
  versionMove?(context: ActionExecutorContext): ProjectSourceVersionMovePortsV1 | undefined;
  /** Keyholder delivery of the Source's deployment content to its committed audience (best effort). */
  prepareDeploymentRecipients?(input: Readonly<{ serverId: string; projectSourceId: string; shares?: ItemSharesV1 }>, context: ActionExecutorContext): Promise<unknown>;
  prepareTelemetryCollectorGrant?(input: ReturnType<typeof ProjectSourcesUpdateInputV1Schema.parse>, context: ActionExecutorContext, shares?: ItemSharesV1):
    ReturnType<NonNullable<Parameters<typeof prepareProjectSourceUpdateV1>[0]['prepareTelemetryCollectorGrant']>>;
}>): SourceActionDeps {
  async function request<T>(actionId: SourceActionId, serverId: string, path: string, method: string, body: unknown,
    schema: Schema<T>, context: ActionExecutorContext, prepare?: () => Promise<SourcePreparation>): Promise<T | ActionExecuteFailure | ProjectSourcesFailureV1> {
    const preserveReadTransportErrors = params.preserveReadTransportErrors && actionId === 'projects.sources.read';
    let issued = false;
    try {
      const denied = await params.admitAccount(serverId, context);
      if (denied) return denied;
      // Home admission accepts the saved profile spelling. Signed downstream
      // effects use the original root's portable Home, which the server knows.
      const signedHomeId = context.externalActionExecutionAuthorization?.binding.serverIdentityId;
      if (signedHomeId) {
        const url = new URL(path, params.serverHttpBaseUrl);
        if (method === 'GET') url.searchParams.set('serverId', signedHomeId);
        path = `${url.pathname}${url.search}`;
        if (body && typeof body === 'object') body = { ...body, serverId: signedHomeId };
      }
      context.signal?.throwIfAborted();
      let headers: Readonly<Record<string, string>> | null;
      try {
        const root = context.externalActionExecutionAuthorization?.binding.actionId;
        const effectActionId = root === PROJECT_SOURCE_UPDATE_ACTION_ID_V1
          || actionId === 'projects.sources.read' && root !== undefined && isReviewRecordWriteActionIdV1(root) ? root : actionId;
        headers = await params.resolveRequestHeaders(context, effectActionId, { method, path,
          ...(body === undefined ? {} : { body }) });
      } catch (error) {
        if (context.signal?.aborted) throw error;
        // A refusing requester signer is this owner's missing-headers decision; keep its cause.
        return { ...failure('project_requester_authority_unavailable'), failureCause: projectActionFailureCauseV1(error, actionId) };
      }
      if (!headers) return failure('project_requester_authority_unavailable');
      if (prepare) {
        const admission = await prepare();
        if (!admission.ok) return admission;
        const changed = await params.admitAccount(serverId, context);
        if (changed) return changed;
        if (admission.telemetryCollectorGrant !== undefined) {
          const update = ProjectSourcesUpdateInputV1Schema.parse(body);
          body = { ...update, patch: { ...update.patch, telemetryCollectorGrant: admission.telemetryCollectorGrant } };
          headers = await params.resolveRequestHeaders(context, actionId, { method, path, body });
          if (!headers) return failure('project_requester_authority_unavailable');
        }
      }
      context.signal?.throwIfAborted();
      issued = true;
      context.onTransportIssued?.();
      const response = await axios.request<unknown>({ url: `${params.serverHttpBaseUrl}${path}`, method,
        headers: { ...headers, accept: LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1 },
        ...(body === undefined ? {} : { data: body }), ...(context.signal ? { signal: context.signal } : {}), validateStatus: () => true });
      if (preserveReadTransportErrors && response.status >= 400) {
        throw createHttpStatusError(response.status, 'Project Source read failed');
      }
      let output: T;
      try { output = schema.parse(response.data); }
      catch {
        if (response.status === 404 || response.status === 405 || response.status === 501) return failure('unsupported_action');
        if (response.status === 401 || response.status === 403) return projectUnsignedHomeAuthorizationHttpFailure(response.status);
        if (method === 'GET') {
          const gatewayError = readHomeGatewayPageError(response.status, response.data);
          if (gatewayError) return { ...failure('home_unreachable'), failureCause: projectActionFailureCauseV1(gatewayError, actionId) };
        }
        return projectConfirmedActionHttpRefusal(failure(method === 'GET' ? 'invalid_action_output' : 'outcome_unknown'), response.status, response.data);
      }
      if (method === 'GET') {
        context.signal?.throwIfAborted();
        const changed = await params.admitAccount(serverId, context);
        if (changed) return changed;
      }
      return projectConfirmedActionHttpRefusal(output, response.status, response.data);
    } catch (error) {
      if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
      if (preserveReadTransportErrors && issued) throw error;
      const outcome = classifyHomeDomainHttpMutationFailureV1({ error, issued, aborted: context.signal?.aborted === true });
      if (outcome === 'cancelled' || context.signal?.aborted) return { ...failure('cancelled'), failureCause: projectActionFailureCauseV1(error, actionId) };
      if (method !== 'GET' && outcome === 'outcome_unknown') return { ...failure('outcome_unknown'), failureCause: projectActionFailureCauseV1(error, actionId) };
      // Only a Home request that got no response proves Home unreachable;
      // anything else keeps its own classified cause.
      if (isAxiosError(error) && error.response === undefined) {
        return { ...failure('home_unreachable'), failureCause: projectActionFailureCauseV1(error, actionId) };
      }
      return { ok: false, ...normalizeActionExecutorThrownError(error, actionId) };
    }
  }
  return {
    projectSourcesList: async (raw, context) => {
      const input = ProjectSourcesListInputV1Schema.parse(raw);
      const query = new URLSearchParams({ serverId: input.serverId });
      if (input.query !== undefined) query.set('query', input.query);
      if (input.audience) query.set('audience', JSON.stringify(input.audience));
      if (input.sharedWithTeamId) query.set('sharedWithTeamId', input.sharedWithTeamId);
      if (input.cursor) query.set('cursor', input.cursor);
      if (input.limit !== undefined) query.set('limit', String(input.limit));
      return request('projects.sources.list', input.serverId, `/v1/projects/sources?${query}`, 'GET', undefined, ProjectSourcesListOutputV1Schema, context);
    },
    projectSourcesRead: async (raw, context) => {
      const input = ProjectSourcesReadInputV1Schema.parse(raw);
      return request('projects.sources.read', input.serverId, `/v1/projects/sources/${encodeURIComponent(input.sourceId)}?serverId=${encodeURIComponent(input.serverId)}`,
        'GET', undefined, ProjectSourcesReadOutputV1Schema, context);
    },
    projectSourcesCreate: async (raw, context) => {
      const input = ProjectSourcesCreateInputV1Schema.parse(raw);
      return request('projects.sources.create', input.serverId, '/v1/projects/sources', 'POST', input, ProjectSourcesCreateOutputV1Schema, context);
    },
    projectSourcesUpdate: async (raw, context, shares) => {
      const input = ProjectSourcesUpdateInputV1Schema.parse(raw);
      const attachment = input.patch.attachment;
      const updated = await request('projects.sources.update', input.serverId, `/v1/projects/sources/${encodeURIComponent(input.sourceId)}`, 'PATCH', input,
        ProjectSourcesUpdateOutputV1Schema, context,
        attachment?.kind === 'attach' || changesProjectSourceAudienceV1(input) ? () => prepareProjectSourceUpdateV1({
          input, signal: context.signal, versionMove: params.versionMove?.(context), ...(shares ? { shares } : {}),
          prepareTelemetryCollectorGrant: params.prepareTelemetryCollectorGrant
            ? request => params.prepareTelemetryCollectorGrant!(request, context, shares) : undefined,
          readSource: () => request('projects.sources.read', input.serverId,
            `/v1/projects/sources/${encodeURIComponent(input.sourceId)}?serverId=${encodeURIComponent(input.serverId)}`,
            'GET', undefined, ProjectSourcesReadOutputV1Schema, context),
          readArtifact: (ref, options) => params.readArtifact ? params.readArtifact(ref, options, context) : Promise.resolve(null),
        }) : undefined);
      if (changesProjectSourceAudienceV1(input) && 'ok' in updated && updated.ok === true) {
        await params.prepareDeploymentRecipients?.({ serverId: input.serverId, projectSourceId: input.sourceId, ...(shares ? { shares } : {}) }, context);
      }
      return updated;
    },
    projectSourcesDelete: async (raw, context) => {
      const input = ProjectSourcesDeleteInputV1Schema.parse(raw);
      return request('projects.sources.delete', input.serverId, `/v1/projects/sources/${encodeURIComponent(input.sourceId)}`, 'DELETE', input, ProjectSourcesDeleteOutputV1Schema, context);
    },
  };
}
