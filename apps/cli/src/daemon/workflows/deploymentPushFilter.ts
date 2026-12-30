import { Minimatch } from 'minimatch';
import type { ScmComparison, ScmRevisionRangeV1 } from '@happier-dev/protocol/scm/comparison';

export type DeploymentPushRangeEvidence = Readonly<{
  range: ScmRevisionRangeV1;
  comparison: ScmComparison | null;
  history: Readonly<ScmRevisionRangeV1 & { complete: boolean; totalCount: number;
    commitCount: number; allCommitsSkipped: boolean }> | null;
}>;

export function summarizeDeploymentPushCommitMessages(messages: readonly string[]) {
  return { commitCount: messages.length, allCommitsSkipped: messages.every(message => /\[skip (?:ci|cd)\]/iu.test(message)) };
}

/** A negative decision needs complete, agreeing file and commit witnesses. */
export function shouldDeployPushRange(input: DeploymentPushRangeEvidence & Readonly<{ paths?: readonly string[] }>): boolean {
  const { range, comparison, history } = input;
  if (!comparison || comparison.inventory.state !== 'complete' || !history?.complete
    || comparison.inventory.files.some(file => file.evidence.state !== 'available')
    || comparison.endpoints.before !== range.baseOid || comparison.endpoints.after !== range.headOid
    || history.baseOid !== range.baseOid || history.headOid !== range.headOid) return true;
  // Suppressing a push via [skip ci]/[skip cd] requires every commit in the
  // complete range; once any non-skipped commit is observed, remaining pages
  // cannot flip `allCommitsSkipped` back to true.
  if (history.allCommitsSkipped) {
    if (history.commitCount !== history.totalCount) return true;
    if (history.commitCount > 0) return false;
  } else if (history.commitCount <= 0 || history.commitCount > history.totalCount) {
    return true;
  }
  if (!input.paths?.length) return true;
  return matchesWorkflowChangedPaths(input.paths, comparison.inventory.files.flatMap(file =>
    file.previousPath === undefined ? [file.path] : [file.path, file.previousPath]));
}

export function matchesWorkflowChangedPaths(patterns: readonly string[], paths: readonly string[]): boolean {
  const rules = patterns.map(rule => {
    const excluded = rule.startsWith('!');
    // The comparison supplies tracked POSIX paths, including dotfiles.
    const matcher = new Minimatch(excluded ? rule.slice(1) : rule, {
      dot: true, platform: 'linux', nocase: process.platform === 'win32' || process.platform === 'darwin',
      nocaseMagicOnly: true, windowsPathsNoEscape: true, nonegate: true, nocomment: true, optimizationLevel: 2,
    });
    return { included: !excluded, matcher };
  });
  const initiallyIncluded = rules.every(rule => !rule.included);
  const matches = (path: string) => {
    let included = initiallyIncluded;
    for (const rule of rules) {
      if (rule.matcher.match(path)) included = rule.included;
    }
    return included;
  };
  return paths.some(matches);
}
