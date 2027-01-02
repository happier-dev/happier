import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isReturnedItemReferenceV1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import {
  formatWorkerSourceItemV1,
  SessionUpdatePostInputV1Schema,
  WorkerDeliverableReferenceV1Schema,
  isVersionedArtifact,
  readWorkerReportTextV1,
  workerDeliverablesBelongToSessionV1,
  type SessionUpdatePostInputV1,
  type WorkerDeliverableReferenceV1,
} from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readWorkflowStepResult, storeWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { keepReportFiles, reportHasFilesToKeep } from '@/session/services/keepReportFiles';
import { logger } from '@/ui/logger';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowRunReportOutcomeV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { readArtifactWorkspaceFile } from '@/session/actions/publishArtifactFromWorkspaceFile';
import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './workflowValues';
import type { WorkflowFinalResultV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { readWorkflowOriginRequester } from './workflowOriginRequester';

type ReportInput = Readonly<{
  result: WorkflowJsonValue;
  runId: string;
  recordId: string;
  signal?: AbortSignal;
}>;

type StepReportInput = ReportInput & Readonly<{
  step: WorkflowStep;
  sessionId?: string;
  directory?: string;
  origin?: WorkflowAcceptedOriginV1;
  recordReportOutcome?: (outcome: WorkflowRunReportOutcomeV1) => void;
}>;

type Publication = Pick<Parameters<typeof keepReportFiles>[0], 'publish' | 'publishItem' | 'recordReturn' | 'projectKey'>;
type ReturnPublication = Omit<Publication, 'publish'> & Partial<Pick<Publication, 'publish'>>;
type OpenPublication = (input: Pick<StepReportInput, 'runId' | 'recordId' | 'directory' | 'origin'> & Readonly<{ sessionId: string }>,
  signal?: AbortSignal) => Promise<Publication>;

export type PrepareWorkflowStepReport = (input: StepReportInput) => Readonly<
  { result: WorkflowJsonValue } | { wait: () => Promise<WorkflowJsonValue> }
>;

const sourceOnAnotherComputer = 'artifact_return_source_remote';
const requesterAccountMismatch = 'workflow_report_requester_account_mismatch';

/** Why files weren't kept, for one file and for several that share the reason. */
const notKept = {
  generic: { one: 'Not kept.', several: 'Not kept' },
  missing: { one: 'Not kept. The file wasn’t there.', several: 'Not kept. The files weren’t there' },
  outside: { one: 'Not kept. It isn’t in this step’s folder.', several: 'Not kept. They aren’t in this step’s folder' },
  otherRequester: { one: 'Not kept. Somebody else asked for this.', several: 'Not kept. Somebody else asked for these' },
  otherComputer: { one: 'Not kept. It is still on the other computer.', several: 'Not kept. They are still on the other computer' },
  onComputer: { one: 'Not kept. It is still on that computer.', several: 'Not kept. They are still on that computer' },
  separateUser: { one: 'Not kept. This computer could not read the file as the requester.',
    several: 'Not kept. This computer could not read the files as the requester' },
  incomplete: { one: 'Not kept. The report wasn’t complete.', several: 'Not kept. The report wasn’t complete' },
} as const;
type NotKept = typeof notKept[keyof typeof notKept];

function notKeptReason(code?: string): NotKept {
  switch (code) {
    case 'session_required': return notKept.generic;
    case 'ENOENT': return notKept.missing;
    case 'artifact_source_forbidden': return notKept.outside;
    case requesterAccountMismatch: return notKept.otherRequester;
    case sourceOnAnotherComputer: return notKept.otherComputer;
    case 'filesystem_identity_custody_unavailable': return notKept.separateUser;
    default: return notKept.onComputer;
  }
}

function renderUnconfirmed(names: readonly string[]): string[] {
  if (names.length === 0) return [];
  if (names.length === 1) return [`Stopped before ${names[0]} was confirmed. If it was kept, it is under Came back.`];
  const files = names.length > 3 ? `${names.length} files` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return [`Stopped before ${files} were confirmed. Those that were kept are under Came back.`];
}

const notAddedToResults = 'It couldn’t be added to the results.';

function describeListing(address: string, notKept: boolean): string {
  return notKept ? `${address}: ${notAddedToResults}` : address;
}

function renderReport(report: SessionUpdatePostInputV1, options?: Readonly<{
  failureCode?: string;
  unconfirmedFiles?: ReadonlySet<number>;
  incomplete?: boolean;
  reportArtifacts?: ReadonlySet<WorkerDeliverableReferenceV1>;
}>): string {
  const artifacts: string[] = [];
  const unconfirmed: string[] = [];
  const filesNotKept = new Map<NotKept, string[]>();
  const pullRequests: string[] = [];
  const previews: string[] = [];
  const sourceItems: string[] = [];
  const checks: string[] = [];
  for (const [index, item] of (report.deliverables ?? []).entries()) {
    switch (item.kind) {
      case 'artifact':
      case 'screenshot': {
        if (options?.reportArtifacts?.has(item)) break;
        const label = item.title ?? item.sourcePath ?? (item.kind === 'artifact' ? 'Artifact' : 'Picture');
        const version = item.bodyVersion === undefined ? '' : `, version ${item.bodyVersion}`;
        const address = options?.reportArtifacts ? `${label}${version}` : `${label}${version} (Artifact ${item.artifactId})`;
        artifacts.push(describeListing(address, item.kind === 'artifact' && item.bodyVersion !== undefined && Boolean(item.notKept)));
        break;
      }
      case 'workspace_file': {
        const name = item.title ?? (item.path.split(/[\\/]/u).at(-1) || item.path);
        if (options?.unconfirmedFiles?.has(index)) {
          unconfirmed.push(name);
          break;
        }
        const reason = options?.incomplete ? notKept.incomplete : notKeptReason(options?.failureCode ?? item.notKept?.code);
        filesNotKept.set(reason, [...filesNotKept.get(reason) ?? [], name]);
        break;
      }
      case 'pull_request': pullRequests.push(`Pull request: ${item.url}${item.notKept ? ` (${notAddedToResults})` : ''}`); break;
      case 'preview_url': previews.push(`Preview: ${item.url}`); break;
      case 'source_item': sourceItems.push(describeListing(formatWorkerSourceItemV1(item), Boolean(item.notKept))); break;
      case 'check_outcome': checks.push(`Check ${item.outcome}: ${item.name}`); break;
    }
  }
  const files = [...filesNotKept].map(([reason, names]) => names.length === 1 ? `${names[0]}: ${reason.one}` : `${reason.several}: ${names.join(', ')}`);
  return [
    report.summary, ...artifacts, ...renderUnconfirmed(unconfirmed), ...files, ...pullRequests, ...previews, ...sourceItems, ...checks,
    ...(report.deviations === undefined ? [] : [`Different from what was asked: ${report.deviations}`]),
    ...(report.nextStep === undefined ? [] : [`Next step: ${report.nextStep}`]),
  ].join('\n');
}

function renderIncompleteReport(candidate: unknown): string | undefined {
  if (!candidate || typeof candidate !== 'object' || !('summary' in candidate)
    || !('deliverables' in candidate) || !Array.isArray(candidate.deliverables)) return undefined;
  const fields = SessionUpdatePostInputV1Schema.shape;
  const summary = fields.summary.safeParse(candidate.summary);
  if (!summary.success) return undefined;
  const items: readonly unknown[] = candidate.deliverables;
  const deliverables = items.flatMap(item => {
    const parsed = WorkerDeliverableReferenceV1Schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const deviations = fields.deviations.safeParse('deviations' in candidate ? candidate.deviations : undefined);
  const nextStep = fields.nextStep.safeParse('nextStep' in candidate ? candidate.nextStep : undefined);
  return renderReport({ summary: summary.data, deliverables, deviations: deviations.data, nextStep: nextStep.data }, { incomplete: true });
}

function unavailable(errorCode: string): Publication {
  const failure = { ok: false as const, errorCode, error: errorCode };
  return { publish: async () => failure, publishItem: async () => failure, recordReturn: async () => failure };
}

async function settleReport(report: SessionUpdatePostInputV1,
  { runId, recordId, signal, sessionId, origin }: Pick<StepReportInput, 'runId' | 'recordId' | 'signal' | 'sessionId' | 'origin'>,
  open: () => Promise<ReturnPublication>) {
  let publication: Awaited<ReturnType<typeof open>>;
  try {
    signal?.throwIfAborted();
    publication = await raceWithAbort(open(), signal);
  } catch (error) {
    const code = readActionErrorCodeV1(error) ?? 'artifact_action_failed';
    if (!signal?.aborted) logger.infoFile('[Artifacts] Could not open report publication', { code });
    publication = unavailable(code);
  }
  return keepReportFiles({
    ...publication,
    publish: (sessionId ? publication.publish : undefined) ?? unavailable('session_required').publish,
    report,
    by: { kind: 'workflow_run', id: runId, ...(sessionId ? { sessionId } : {}) },
    forSessionId: origin?.originSessionId,
    eventId: JSON.stringify([runId, recordId]),
    publicationSignal: signal,
  });
}

type PublicationAccount = Readonly<{
  accountId: string;
  credentials: StoredCredentials;
  serverId: string;
  serverIdentityId?: string;
  serverHttpBaseUrl: string;
}>;

function reportAccountFailure({ credentials, accountId }: PublicationAccount, ...requesters: (string | null | undefined)[]) {
  if (requesters.some(requester => requester !== undefined && requester !== accountId)) return requesterAccountMismatch;
  if (readAccountIdFromToken(credentials.token) !== accountId) return 'requester_account_context_unavailable';
  return undefined;
}

export function createWorkflowFinalActionReportSettlement(params: PublicationAccount & Readonly<{
  origin?: WorkflowAcceptedOriginV1;
  buildContext: (input: ReportInput) => ActionExecutorContext;
  resolveProjectKey: (signal?: AbortSignal) => Promise<string | undefined>;
}>) {
  return async (input: ReportInput): Promise<Pick<WorkflowFinalResultV1, 'result' | 'report'> | undefined> => {
    const { result, signal } = input;
    if (!isWorkflowJsonObject(result)) return undefined;
    const nested = Object.hasOwn(result, WORKFLOW_FINAL_REPORT_RESULT_V1);
    const parsed = SessionUpdatePostInputV1Schema.safeParse(nested ? result[WORKFLOW_FINAL_REPORT_RESULT_V1] : result);
    if (!parsed.success || !parsed.data.deliverables?.some(item => isVersionedArtifact(item) || isReturnedItemReferenceV1(item))) {
      return undefined;
    }
    const report = parsed.data;
    const kept = await settleReport(report, { ...input, origin: params.origin }, async () => {
      const context = params.buildContext(input);
      const attribution = readWorkflowOriginRequester(params.origin);
      const requester = attribution ? attribution.requester?.accountId ?? null : params.origin?.authenticatedStarterV1?.requester.accountId;
      const refusal = reportAccountFailure(params, requester, context.requesterWorkAttributionV1?.accountId);
      if (refusal) return unavailable(refusal);
      const projectKey = await params.resolveProjectKey(signal);
      const actions = createCliActionDeps({
        credentials: params.credentials, token: params.credentials.token, sessionId: '', mode: 'plain', ctx: null,
        serverId: params.serverId, serverIdentityId: params.serverIdentityId, serverHttpBaseUrl: params.serverHttpBaseUrl,
      });
      return {
        projectKey,
        publishItem: (item, publication, signal) => actions.publishReturnedItem(item, publication, { ...context, signal }),
        recordReturn: publication => actions.recordArtifactReturn({ ...publication, ...(projectKey ? { projectKey } : {}) },
          { ...context, signal: publication.signal }),
      };
    });
    const { report: settled, unconfirmedFiles, reportArtifacts } = kept;
    const text = renderReport(settled, { unconfirmedFiles });
    return {
      result: nested ? { kind: 'json', value: { ...result, [WORKFLOW_FINAL_REPORT_RESULT_V1]: text } }
        : { kind: 'text', value: text },
      ...(reportArtifacts ? { report: {
        summary: renderReport(settled, { unconfirmedFiles, reportArtifacts: new Set(reportArtifacts) }),
        deliverables: reportArtifacts,
      } } : {}),
    };
  };
}

type KeepDeclaredStepReport = (input: StepReportInput, summary: string) => Promise<string>;

export function createDeclaredWorkflowStepReportPublication(input: Readonly<{
  machineId: string;
  publish: (target: Readonly<{ runId: string; invocationId: string }>, bytes: Uint8Array, signal?: AbortSignal) =>
    Promise<WorkflowRunReportOutcomeV1>;
}>): KeepDeclaredStepReport {
  return async ({ step, runId, recordId, directory, signal, recordReportOutcome }, summary) => {
    if (!step.reportFile || !directory) return summary;
    const { name, mimeType } = step.reportFile;
    let disposition: string;
    try {
      const file = await readArtifactWorkspaceFile({
        caller: { machineId: input.machineId, directory, rootPath: directory },
        path: name, mime: mimeType, signal,
      });
      const outcome = await input.publish({ runId, invocationId: recordId }, file.bytes, signal);
      recordReportOutcome?.(outcome);
      disposition = outcome.status === 'posted' ? name
        : outcome.status === 'kept' ? `${name}: ${notAddedToResults}` : `${name}: ${notKept.generic.one}`;
    } catch (error) {
      signal?.throwIfAborted();
      disposition = `${name} (${readActionErrorCodeV1(error) ?? 'storage_unavailable'})`;
    }
    return [summary, disposition].filter(Boolean).join('\n\n');
  };
}

export function createWorkflowStepReportPreparation(openPublication: OpenPublication, keepDeclaredReport?: KeepDeclaredStepReport): PrepareWorkflowStepReport {
  return ({ step, result, runId, recordId, sessionId, directory, origin, signal, recordReportOutcome }) => {
    if (step.decisionMode !== undefined) return { result };
    const { value, consumedImageCount } = readWorkflowStepResult(step, result);
    const storeResult = (answer: WorkflowJsonValue) => storeWorkflowStepResult(step, answer, consumedImageCount);
    if (step.result.kind === 'json' && sessionId && directory && isWorkflowJsonObject(value) && isWorkflowJsonObject(value.report)) {
      const authoredReport = value.report;
      const report = SessionUpdatePostInputV1Schema.safeParse(authoredReport).data;
      const deliverables = report?.deliverables;
      const files = deliverables?.filter(item => item.kind === 'workspace_file');
      if (!report || !deliverables || !files?.length || !workerDeliverablesBelongToSessionV1(files, sessionId)) return { result };
      return { wait: async () => {
        // Other references are still returned by the final report if selected.
        const kept = await settleReport({ summary: report.summary, deliverables: files }, { runId, recordId, sessionId, origin, signal },
          () => openPublication({ sessionId, runId, recordId, directory, origin }, signal));
        const references = (kept.report.deliverables ?? []).values();
        return storeResult({ ...value, report: { ...authoredReport, deliverables: deliverables.map(item =>
          item.kind === 'workspace_file' ? references.next().value ?? item : item) } });
      } };
    }
    if (step.result.kind !== 'text' || typeof value !== 'string') return { result };
    const answer = readWorkerReportTextV1(value);
    if (step.reportFile) {
      if (!keepDeclaredReport) return { result };
      const summary = answer && 'report' in answer ? answer.report.summary : value;
      return { wait: async () => storeResult(await keepDeclaredReport({ step, result, runId, recordId, sessionId, directory, origin, signal,
        recordReportOutcome }, summary)) };
    }
    if (!sessionId || !answer) return { result };
    if ('rejected' in answer) {
      const text = renderIncompleteReport(answer.rejected);
      return { result: text === undefined ? result : storeResult(text) };
    }
    const { report } = answer;
    if (!reportHasFilesToKeep(report.deliverables)) return { result: storeResult(renderReport(report)) };
    if (!workerDeliverablesBelongToSessionV1(report.deliverables, sessionId)) {
      return { result: storeResult(renderReport(report, { failureCode: 'permission_denied' })) };
    }
    if (!directory && !report.deliverables.some(isReturnedItemReferenceV1)) {
      return { result: storeResult(renderReport(report, { failureCode: 'requester_account_context_unavailable' })) };
    }

    return { wait: async () => {
      const kept = await settleReport(report, { runId, recordId, sessionId, origin, signal },
        () => openPublication({ sessionId, runId, recordId, directory, origin }, signal));
      return storeResult(directory ? renderReport(kept.report, { unconfirmedFiles: kept.unconfirmedFiles })
        : renderReport(kept.report, { failureCode: 'requester_account_context_unavailable' }));
    } };
  };
}

export function createWorkflowStepReportSettlement(openPublication: OpenPublication, keepDeclaredReport?: KeepDeclaredStepReport):
  (input: StepReportInput) => Promise<WorkflowJsonValue> {
  const prepare = createWorkflowStepReportPreparation(openPublication, keepDeclaredReport);
  return async (input: StepReportInput): Promise<WorkflowJsonValue> => {
    const report = prepare(input);
    return 'wait' in report ? report.wait() : report.result;
  };
}

export async function admitWorkflowCheckoutForSession(
  readIsolation: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext['read'],
  context: ActionExecutorContext,
  ownSessionRunsAsMember?: true,
) {
  context.signal?.throwIfAborted();
  const { allowsGuestCheckoutOnDaemon } = await import('@/daemon/agentIsolation/agentIsolationLaunchPolicy');
  if (!ownSessionRunsAsMember && context.defaultSessionId && allowsGuestCheckoutOnDaemon(readIsolation())) return null;
  const { requesterCheckoutUnavailable } = await import('@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission');
  return requesterCheckoutUnavailable();
}

export function createWorkflowStepReportPublication(params: PublicationAccount & Readonly<{
  machineId: string;
  admitRequesterArtifactCheckout?: import('@/session/actions/cliActionDeps/types').CliActionDepsParams['admitRequesterArtifactCheckout'];
}>): OpenPublication {
  return async ({ origin, sessionId, runId, recordId, directory }, signal) => {
    const { credentials, accountId } = params;
    const attribution = readWorkflowOriginRequester(origin, sessionId);
    const refusal = reportAccountFailure(params, attribution && (attribution.requester?.accountId ?? null));
    if (refusal) return unavailable(refusal);

    const session = await resolveWorkflowAuthorizedSession({ credentials, sessionId, signal });
    if (!session) return unavailable('requester_account_context_unavailable');
    const { target } = session;
    const projectKey = readSessionProjectKeyProjection(target.rawSession);
    const actions = createCliActionDeps({
      credentials, token: credentials.token, sessionId,
      ...(target.mode === 'plain' ? { mode: 'plain' as const, ctx: null } : { mode: 'e2ee' as const, ctx: target.ctx }),
      serverId: params.serverId, serverIdentityId: params.serverIdentityId, serverHttpBaseUrl: params.serverHttpBaseUrl,
      rawSession: target.rawSession, getCurrentSessionMetadata: () => session.metadata,
      ...(directory ? { admittedRunWorkspace: { runId, directory } } : {}), admitRequesterArtifactCheckout: params.admitRequesterArtifactCheckout,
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
      publish: !directory ? unavailable('requester_account_context_unavailable').publish
        : session.machineId !== params.machineId ? unavailable(sourceOnAnotherComputer).publish
        : (input, returnPublication, signal) => actions.artifactAction!({
          actionId: ARTIFACT_PUBLISH_FROM_FILE_ACTION_ID_V1, input, returnPublication, context: { ...context, signal }, signal,
        }),
      publishItem: (item, publication, signal) => actions.publishReturnedItem(item, publication, { ...context, signal }),
      recordReturn: directory ? input => actions.recordArtifactReturn(input, { ...context, signal: input.signal })
        : async () => ({ recorded: false }),
    };
  };
}
