/** Native Git config consumed by GitHub CLI when no PR base is passed. */
export function gitPullRequestMergeBaseKey(branch: string): string {
    return `branch.${branch}.gh-merge-base`;
}
