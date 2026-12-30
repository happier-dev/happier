import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { decodeExecutionRunJsonText } from '@happier-dev/protocol/execution/runs/resultContract';
import {
  SessionUpdatePostInputV1Schema,
  workerDeliverablesBelongToSessionV1,
  type SessionUpdatePostInputV1,
} from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readWorkflowStepResult, storeWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { keepReportFiles } from '@/session/services/keepReportFiles';
import { logger } from '@/ui/logger';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowJsonValue } from './workflowValues';
import { readWorkflowOriginRequester } from './workflowOriginRequester';

type StepReportInput = Readonly<{
  step: WorkflowStep;
  result: WorkflowJsonValue;
  runId: string;
  recordId: string;
  sessionId?: string;
  directory?: string;
  origin?: WorkflowAcceptedOriginV1;
  signal?: AbortSignal;
}>;

type OpenPublication = (input: Pick<StepReportInput, 'runId' | 'recordId' | 'directory' | 'origin'> & Readonly<{ sessionId: string }>,
  signal?: AbortSignal) => Promise<Pick<Parameters<typeof keepReportFiles>[0], 'publish' | 'recordReturn' | 'projectKey'>>;

export type PrepareWorkflowStepReport = (input: StepReportInput) => Readonly<
  { result: WorkflowJsonValue } | { wait: () => Promise<string>; storeText: (text: string) => WorkflowJsonValue }
>;

const sourceOnAnotherComputer = 'artifact_return_source_remote';
const requesterAccountMismatch = 'workflow_report_requester_account_mismatch';

function notKeptReason(code?: string): string {
  switch (code) {
    case 'ENOENT': return 'Not kept. The file wasn’t there.';
    case 'artifact_source_forbidden': return 'Not kept. It isn’t in this step’s folder.';
    case requesterAccountMismatch: return 'Not kept. Somebody else asked for this.';
    case sourceOnAnotherComputer: return 'Not kept. It is still on the other computer.';
    default: return 'Not kept. It is still on that computer.';
  }
}

function renderReport(report: SessionUpdatePostInputV1, failureCode?: string): string {
  const artifacts: string[] = [];
  const files: string[] = [];
  const pullRequests: string[] = [];
  const previews: string[] = [];
  const checks: string[] = [];
  for (const item of report.deliverables ?? []) {
    switch (item.kind) {
      case 'artifact':
      case 'screenshot': {
        const label = item.title ?? item.sourcePath ?? (item.kind === 'artifact' ? 'Artifact' : 'Picture');
        const version = item.bodyVersion === undefined ? '' : `, version ${item.bodyVersion}`;
        artifacts.push(`${label}${version} (Artifact ${item.artifactId})`);
        break;
      }
      case 'workspace_file': files.push(`${item.path}: ${notKeptReason(failureCode ?? item.notKept?.code)}`); break;
      case 'pull_request': pullRequests.push(`Pull request: ${item.url}`); break;
      case 'preview_url': previews.push(`Preview: ${item.url}`); break;
      case 'check_outcome': checks.push(`Check ${item.outcome}: ${item.name}`); break;
    }
  }
  return [
    report.summary, ...artifacts, ...files, ...pullRequests, ...previews, ...checks,
    ...(report.deviations === undefined ? [] : [`Different from what was asked: ${report.deviations}`]),
    ...(report.nextStep === undefined ? [] : [`Next step: ${report.nextStep}`]),
  ].join('\n');
}

function renderIncompleteReport(candidate: unknown): string | undefined {
  if (!candidate || typeof candidate !== 'object' || !('summary' in candidate) || typeof candidate.summary !== 'string'
    || !('deliverables' in candidate) || !Array.isArray(candidate.deliverables)) return undefined;
  const deliverables: readonly unknown[] = candidate.deliverables;
  return [candidate.summary, ...deliverables.flatMap(item =>
    item && typeof item === 'object' && 'path' in item && typeof item.path === 'string'
      ? [`${item.path}: Not kept. The report wasn’t complete.`] : [])].join('\n');
}

function unavailable(errorCode: string): Awaited<ReturnType<OpenPublication>> {
  const failure = { ok: false as const, errorCode, error: errorCode };
  return { publish: async () => failure, recordReturn: async () => failure };
}

export function createWorkflowStepReportPreparation(openPublication: OpenPublication): PrepareWorkflowStepReport {
  return ({ step, result, runId, recordId, sessionId, directory, origin, signal }) => {
    if (!sessionId || step.decisionMode !== undefined || step.result.kind !== 'text') return { result };
    const { value, consumedImageCount } = readWorkflowStepResult(step, result);
    if (typeof value !== 'string') return { result };
    const decoded = decodeExecutionRunJsonText(value);
    if (!decoded.ok) return { result };

    const storeText = (text: string) => storeWorkflowStepResult(step, text, consumedImageCount);
    const parsed = SessionUpdatePostInputV1Schema.safeParse(decoded.value);
    if (!parsed.success) {
      const text = renderIncompleteReport(decoded.value);
      return { result: text === undefined ? result : storeText(text) };
    }
    const report = parsed.data;
    // In a text step, a JSON object without the report's list is ordinary JSON.
    if (!report.deliverables) return { result };
    const hasEffects = report.deliverables.some(item =>
      item.kind === 'workspace_file' || item.kind === 'artifact' && item.bodyVersion !== undefined);
    if (!hasEffects) return { result: storeText(renderReport(report)) };
    if (!workerDeliverablesBelongToSessionV1(report.deliverables, sessionId)) {
      return { result: storeText(renderReport(report, 'permission_denied')) };
    }
    if (!directory) return { result: storeText(renderReport(report, 'requester_account_context_unavailable')) };

    return { storeText, wait: async () => {
      let publication: Awaited<ReturnType<OpenPublication>>;
      try {
        signal?.throwIfAborted();
        publication = await raceWithAbort(openPublication({ sessionId, runId, recordId, directory, origin }, signal), signal);
      } catch (error) {
        const code = readActionErrorCodeV1(error) ?? 'artifact_action_failed';
        if (!signal?.aborted) logger.infoFile('[Artifacts] Could not open report publication', { code });
        publication = unavailable(code);
      }
      const kept = await keepReportFiles({
        ...publication,
        report,
        by: { kind: 'workflow_run', id: runId, sessionId },
        forSessionId: origin?.originSessionId,
        eventId: JSON.stringify([runId, recordId]),
        publicationSignal: signal,
      });
      return renderReport(kept.report);
    } };
  };
}

export function createWorkflowStepReportSettlement(openPublication: OpenPublication) {
  const prepare = createWorkflowStepReportPreparation(openPublication);
  return async (input: StepReportInput): Promise<WorkflowJsonValue> => {
    const report = prepare(input);
    return 'wait' in report ? report.storeText(await report.wait()) : report.result;
  };
}

export function createWorkflowStepReportPublication(params: Readonly<{
  accountId: string;
  credentials: StoredCredentials;
  machineId: string;
  serverId: string;
  serverIdentityId?: string;
  serverHttpBaseUrl: string;
}>): OpenPublication {
  return async ({ origin, sessionId, runId, recordId, directory }, signal) => {
    const { credentials } = params;
    const accountId = readAccountIdFromToken(credentials.token);
    const attribution = readWorkflowOriginRequester(origin, sessionId);
    if (attribution && attribution.requester?.accountId !== params.accountId) return unavailable(requesterAccountMismatch);
    if (accountId !== params.accountId || !directory) return unavailable('requester_account_context_unavailable');

    const stoppedStepCreationKey = credentials.heldWorkflowRun ? `workflow:${runId}:${recordId}` : undefined;
    const session = await resolveWorkflowAuthorizedSession({ credentials, sessionId, signal, stoppedStepCreationKey });
    if (!session) return unavailable('requester_account_context_unavailable');
    const { target } = session;
    const projectKey = readSessionProjectKeyProjection(target.rawSession);
    const actions = createCliActionDeps({
      credentials, token: credentials.token, sessionId,
      ...(target.mode === 'plain' ? { mode: 'plain' as const, ctx: null } : { mode: 'e2ee' as const, ctx: target.ctx }),
      serverId: params.serverId, serverIdentityId: params.serverIdentityId, serverHttpBaseUrl: params.serverHttpBaseUrl,
      rawSession: target.rawSession, getCurrentSessionMetadata: () => session.metadata,
      admittedRunWorkspace: { runId, directory },
    });
    const context = {
      surface: 'agent' as const, authority: 'account_automation' as const, runtimeAccountId: accountId, runtimeRunId: runId,
      serverId: params.serverId, defaultSessionId: sessionId,
      actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: attribution,
    };
    return {
      projectKey,
      // The public remote Action carries the file input but cannot carry the private return publication.
      publish: session.machineId !== params.machineId ? unavailable(sourceOnAnotherComputer).publish
        : (input, returnPublication, signal) => actions.artifactAction!({
          actionId: ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, input, returnPublication, context: { ...context, signal }, signal,
        }),
      recordReturn: input => actions.recordArtifactReturn(input, { ...context, signal: input.signal }),
    };
  };
}
