import type { ForgeCiOperationIdV1 } from './contracts.js';
import { GITHUB_PROJECT_CI_RERUN_FAILED_ACTION_ID_V1, GITHUB_PROJECT_READ_ACTIONS_V1 } from '@happier-dev/triage-protocol/ci/v1';

/** Browser-safe references shared by native declarations and declarative UI controls. */
export const GITHUB_CI_ACTION_IDS_V1 = Object.freeze({
  listWorkflows: 'github/actions/workflows-list', readWorkflow: 'github/actions/workflow-read', listRuns: GITHUB_PROJECT_READ_ACTIONS_V1.listRuns, readRun: 'github/actions/run-read',
  listJobs: 'github/actions/jobs-list', readJob: 'github/actions/job-read', readJobLog: 'github/actions/job-log-read', listArtifacts: 'github/actions/artifacts-list',
  downloadArtifact: 'github/actions/artifact-download', listAnnotations: 'github/actions/annotations-list', readTrigger: 'github/actions/trigger-read', listEnvironments: 'github/actions/environments-list',
  downloadJobLog: 'github/actions/job-log-download', dispatchWorkflow: 'github/actions/workflow-dispatch', enableWorkflow: 'github/actions/workflow-enable', disableWorkflow: 'github/actions/workflow-disable',
  rerunAll: 'github/actions/run-rerun-all', rerunFailed: GITHUB_PROJECT_CI_RERUN_FAILED_ACTION_ID_V1, rerunJob: 'github/actions/job-rerun', cancelRun: 'github/actions/run-cancel',
  forceCancelRun: 'github/actions/run-force-cancel', approveForkRun: 'github/actions/fork-run-approve', listDeployments: 'github/actions/deployments-list',
  readDeploymentHistory: 'github/actions/deployment-history-read', approveDeployment: 'github/actions/deployment-approve', rejectDeployment: 'github/actions/deployment-reject', readFailureContext: 'github/actions/failure-context-read',
} as const satisfies Record<ForgeCiOperationIdV1, string>);
export const GITHUB_PROJECT_READINESS_ACTION_ID_V1 = 'github/actions/project-readiness-read';

/** Internal Machine role of an Action with a portable public role. */
export function githubNativeActionId<Id extends string>(id: Id): `${Id}-native` { return `${id}-native`; }
