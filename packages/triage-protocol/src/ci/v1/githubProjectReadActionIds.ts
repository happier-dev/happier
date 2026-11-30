/** Browser-safe identities for Project-bound reads owned by the SCM GitHub plugin. */
export const GITHUB_PROJECT_READ_ACTIONS_V1 = {
    resolveDefaultTarget: 'github/actions/overview-target-read',
    listRuns: 'github/actions/runs-list',
    readLatestRelease: 'github/releases/latest-read',
} as const;
