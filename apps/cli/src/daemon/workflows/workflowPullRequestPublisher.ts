import { createHash } from 'node:crypto';

import type { ActionExecutorContext, createActionExecutor } from '@happier-dev/protocol/actions';
import { resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowPullRequestPublicationDiagnosticV1Schema, type WorkflowPullRequestPublicationDiagnosticV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowPullRequestPolicyV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { createWorkflowRunRoute } from '@happier-dev/protocol/workflows/workflowRunRouteV1';
import { collectWorkflowPullRequestTests, listWorkflowPullRequestPictures, projectWorkflowPullRequestReport, renderWorkflowPullRequestComment } from '@happier-dev/protocol/workflows/workflowPullRequestReportV1';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1, TriageResolveResourceActionResultV1Schema } from '@happier-dev/triage-protocol/v1';

import { invokeWorkflowPullRequestPublication } from './workflowApprovedOperation';
import type { WorkflowCoordinatorInvocation, WorkflowCoordinatorResult } from './coordinator';

export type WorkflowPullRequestPublication = Readonly<{
  run: WorkflowRunSummaryV1;
  accepted: WorkflowAcceptedSnapshotV1;
  machineAdmission?: ActionExecutorContext['machineAdmission'];
  signal?: AbortSignal;
  target: Readonly<{ headSha: string; repository: string; number: number; preferredAccount?: QualifiedConnectedAccountRef }>;
}>;

export type FinishedWorkflowPullRequestPublication = Readonly<{
  result: WorkflowCoordinatorResult;
  readInvocations?: () => Promise<readonly WorkflowCoordinatorInvocation[]>;
  /** The still of one test's film; without a record, of the Run's own test. */
  readStill?: (recordId?: string) => Promise<Uint8Array | undefined>;
}>;

export type WorkflowPullRequestPublicationHandle = Readonly<{
  readDiagnostic: () => WorkflowPullRequestPublicationDiagnosticV1 | undefined;
  publishFinished: (finished: FinishedWorkflowPullRequestPublication) => Promise<void>;
}>;

export function workflowRunFollowUpActionExecution(
  { run, accepted, signal }: Pick<WorkflowPullRequestPublication, 'run' | 'accepted' | 'signal'>,
) {
  const policy = accepted.origin?.actionPolicy;
  const selection = resolveWorkflowApprovalProfileSelectionV1({
    workflow: accepted.definition.defaults.approvalProfileId,
    ...(policy ? { admitted: { profileId: policy.approvalProfileId, from: policy.approvalProfileSource ?? 'none' } } : {}),
  });
  return {
    runId: run.id, signal, source: accepted.source, sourceKey: '$root', authorization: accepted.authorization,
    workspace: accepted.workspaceTarget.project, workDepth: accepted.workDepth,
    origin: accepted.origin, originSessionId: accepted.origin?.originSessionId,
    ...(run.origin.kind === 'automation' ? { automationId: run.origin.automationId, automationCause: run.origin.cause } : {}),
    approvalProfileId: selection.profileId,
    ...(selection.from !== 'none' ? { workflowApprovalProfileSource: selection.from } : {}),
  };
}

function suiteIdentity(accepted: WorkflowAcceptedSnapshotV1) {
  const { source, workspaceTarget: { project } } = accepted;
  const workflow = source.kind === 'saved' ? ['saved', source.definitionId]
    : source.kind === 'automation' ? source.definitionId ? ['saved', source.definitionId] : ['automation', source.automationId]
      : source.kind === 'repo' ? ['repo', source.workflow]
        : source.kind === 'catalog' ? ['catalog', source.ref] : ['inline', source.sourceArtifactId];
  return createHash('sha256').update(JSON.stringify([workflow, project.workspaceRefId ?? [project.machineId, project.directory]]))
    .digest('hex');
}

export function canPublishPendingWorkflowPullRequestStatus(accepted: WorkflowAcceptedSnapshotV1) {
  return accepted.definition.purpose !== undefined
    && readWorkflowPullRequestPolicyV1(accepted.definition.pullRequests).status
    && accepted.testSelection?.tests.length !== 0;
}

export function createWorkflowPullRequestPublisher(deps: Readonly<{
  webappUrl: string;
  serverId: string;
  buildContext: (publication: WorkflowPullRequestPublication) => Promise<ActionExecutorContext>;
  prepare: ReturnType<typeof createActionExecutor>['prepare'];
  note: (runId: string, code: string) => void;
  /** This computer holds no sign-in of the Run's requester, only its own. */
  restricted: boolean;
}>) {
  return (publication: WorkflowPullRequestPublication, sendPending: boolean): WorkflowPullRequestPublicationHandle => {
    const { run, accepted, target, machineAdmission } = publication;
    const onOtherComputer = machineAdmission !== undefined && machineAdmission.actorAccountId !== machineAdmission.custodianAccountId;
    let diagnostic: WorkflowPullRequestPublicationDiagnosticV1 | undefined;
    let finishing = false;
    const record = (phase: WorkflowPullRequestPublicationDiagnosticV1['phase'], code: string) => {
      if (diagnostic) return;
      const parsed = WorkflowPullRequestPublicationDiagnosticV1Schema.safeParse({ phase, code });
      diagnostic = parsed.success ? parsed.data : { phase, code: 'pull_request_publication_unavailable' };
    };
    const prepareSource = async () => {
      if (!readWorkflowPullRequestPolicyV1(accepted.definition.pullRequests).posts) return;
      if (onOtherComputer && deps.restricted) {
        record('source', 'pull_request_approval_replay_unavailable');
        return;
      }
      const context = await deps.buildContext(publication);
      const signedPrincipal = context.externalActionExecutionAuthorization?.binding;
      // Home accepts a signed step effect only while its Run is active, so it can't carry the final post.
      if (signedPrincipal && signedPrincipal.accountId !== signedPrincipal.custodianAccountId) {
        record('source', 'pull_request_approval_replay_unavailable');
        return;
      }
      const github = await import('@happier-dev/plugins-scm-github/daemon');
      const pluginId = GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId;
      const invoke = async (action: Readonly<{ pluginId: string; localId: string }>, input: unknown,
        actionContext = context): Promise<ActionExecuteResult> => {
        const prepared = await deps.prepare(ACTION_INVOKE_ACTION_ID_V1, { action, input }, actionContext);
        return prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
      };
      const resolved = await invoke(TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1, {
        v: 1,
        resource: {
          kind: 'pullRequest',
          url: `https://github.com/${target.repository.split('/').map(encodeURIComponent).join('/')}/pull/${target.number}`,
        },
        configuredOrder: { source: { pluginId, localId: github.GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 },
          ...(target.preferredAccount ? { preferredAccount: target.preferredAccount } : {}) },
      });
      if (!resolved.ok) {
        record('source', resolved.errorCode);
        return;
      }
      const source = TriageResolveResourceActionResultV1Schema.safeParse(resolved.result);
      if (!source.success || source.data.kind !== 'resolved' || !source.data.configured) {
        record('source', source.success && source.data.kind === 'unavailable' ? source.data.code : 'pull_request_source_invalid');
        return;
      }
      const { kindId, collisionScope, entryId } = source.data.entryRef;
      const { routingToken } = source.data.locator;
      if (!routingToken) {
        record('source', 'pull_request_source_invalid');
        return;
      }
      const body = { v: 1, instance: source.data.configured, localRef: { kindId, collisionScope, entryId },
        routingToken, expectedHeadSha: target.headSha };
      return { github, context, invoke, body };
    };
    const source = prepareSource().catch(() => { record('source', 'pull_request_publication_unavailable'); });
    async function publish(finished?: FinishedWorkflowPullRequestPublication, pendingMayExist = false): Promise<boolean> {
      const prepared = await source;
      if (!prepared || (!finished && finishing)) return false;
      const { github, context, invoke, body } = prepared;
      const purpose = accepted.definition.purpose;
      if (!purpose) return false;
      const policy = accepted.definition.pullRequests;
      const link = new URL(createWorkflowRunRoute(run.id, deps.serverId), deps.webappUrl).href;
      const name = accepted.metadata?.title.trim() || (purpose === 'suite' ? 'Tests' : 'Test');
      const reportInput = finished ? {
        ...finished.result, name, purpose, policy, link, changedFilesIncomplete: accepted.testSelection?.changedFilesIncomplete === true,
        pendingPosted: pendingMayExist,
      } : undefined;
      const report = reportInput ? projectWorkflowPullRequestReport({ ...reportInput, tests: [] }) : null;
      const status = finished ? report?.status : 'pending';
      if (!status && !report?.comment) return false;
      const note = (code: string) => {
        if (finished) deps.note(run.id, code);
        else record('pending', code);
      };
      const mark = suiteIdentity(accepted);
      const noteOutcome = (outcome: Readonly<{ kind: string; reason?: string; failure?: { code: string }; pictureFailure?: { code: string } }>) => {
        if (outcome.pictureFailure) note(outcome.pictureFailure.code);
        if (outcome.kind === 'refused' && outcome.reason) note(outcome.reason);
        if (outcome.kind === 'uncertain') note('pull_request_publication_uncertain');
        if (outcome.kind === 'failed') note(outcome.failure?.code ?? 'pull_request_publication_unavailable');
      };
      const call = async (kind: 'status' | 'comment', input: Readonly<Record<string, unknown>>,
        schema: typeof github.GithubCheckStatusResultV1Schema | typeof github.GithubCheckCommentResultV1Schema) => {
        try {
          const response = await invokeWorkflowPullRequestPublication(publication, kind, input,
            !finished || onOtherComputer ? { ...context, omitWorkflowPendingStatusIfApprovalRequired: true } : context, invoke);
          if (!response.ok) {
            if (response.errorCode === 'workflow_pending_status_requires_approval') {
              // Another person's computer can't carry out the answer to an Ask after the Run.
              if (onOtherComputer) {
                if (finished) note('pull_request_approval_replay_unavailable');
                else record('source', 'pull_request_approval_replay_unavailable');
              }
              return false;
            }
            note(response.errorCode);
            return response.effectAttempted === true || isActionOutcomeUnknownErrorCodeV1(response.errorCode);
          }
          // The ordinary Action owner can return an approval receipt while it owns the review.
          if (response.result && typeof response.result === 'object' && 'kind' in response.result
            && response.result.kind === 'approval_request_created') return false;
          const result = schema.safeParse(response.result);
          if (!result.success) {
            note('pull_request_publication_invalid');
            return true;
          }
          if (result.data.kind === 'combined') {
            noteOutcome(result.data.status);
            noteOutcome(result.data.comment);
          } else {
            noteOutcome(result.data);
          }
          return result.data.kind === 'uncertain'
            || (result.data.kind === 'applied' && 'publication' in result.data && result.data.publication.state === 'pending');
        } catch {
          note('pull_request_publication_unavailable');
          return true;
        }
      };
      let detailed = report;
      if (finished?.readInvocations && reportInput) {
        try {
          const tests = collectWorkflowPullRequestTests(await finished.readInvocations(), accepted.definition);
          detailed = projectWorkflowPullRequestReport({ ...reportInput, tests }) ?? report;
        } catch {
          note('pull_request_results_unavailable');
        }
      }
      // A settled Run reopening without its stills has no replacement picture set.
      let pictures: Array<{ title: string; jpegBase64: string }> | undefined;
      if (detailed && finished?.readStill) {
        pictures = [];
        for (const { title, recordId } of listWorkflowPullRequestPictures(detailed, policy)) {
          const still = await finished.readStill(recordId);
          if (still) pictures.push({ title, jpegBase64: Buffer.from(still).toString('base64') });
        }
      }
      const comment = detailed?.comment ? { mark, body: renderWorkflowPullRequestComment(detailed),
        ...(pictures === undefined ? {} : { pictures }),
        ...(detailed.comment === 'update_only' ? { mode: detailed.comment } : {}) } : undefined;
      if (status) {
        return await call('status', { ...body, state: status, context: `Happier checks / ${mark}`,
          description: detailed?.description ?? 'Running', targetUrl: link,
          ...(detailed?.outcome === 'no_matching_tests' ? { onlyIfPending: true } : {}),
          ...(comment ? { comment } : {}),
        }, github.GithubCheckStatusResultV1Schema);
      } else if (comment) {
        await call('comment', { ...body, ...comment }, github.GithubCheckCommentResultV1Schema);
      }
      return false;
    }
    const pendingEligible = canPublishPendingWorkflowPullRequestStatus(accepted);
    const pending = sendPending && pendingEligible ? publish().catch(() => {
      record('pending', 'pull_request_publication_unavailable');
      return true;
    }) : undefined;
    return {
      readDiagnostic: () => diagnostic,
      publishFinished: async finished => {
        finishing = true;
        // On recovery there is no local reply. The terminal Action checks the
        // latest status for this head and Run before clearing a possible pending.
        const pendingMayExist = pending ? await pending : !sendPending && pendingEligible;
        await publish(finished, pendingMayExist);
      },
    };
  };
}
