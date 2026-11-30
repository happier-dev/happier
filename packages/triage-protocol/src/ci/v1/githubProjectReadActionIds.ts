/** Browser-safe identities for Project-bound reads owned by the SCM GitHub plugin. */
export const GITHUB_PROJECT_READ_ACTIONS_V1 = {
    resolveDefaultTarget: 'github/actions/overview-target-read',
    listRuns: 'github/actions/runs-list',
    readLatestRelease: 'github/releases/latest-read',
} as const;

export const GITHUB_PROJECT_CI_RERUN_FAILED_ACTION_ID_V1 = 'github/actions/run-rerun-failed';
export const GITHUB_ACTIONS_PAGE_ID_V1 = 'actions';
