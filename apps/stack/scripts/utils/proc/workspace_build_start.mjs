/** True for a build that takes only its locks: one a person waits for, one inside a run, and one where hstack-exec
 * would not wait either. */
export function workspaceBuildStartsDirectly({ env = process.env, startsAtOnce = false } = {}) {
  return Boolean(startsAtOnce || process.platform !== 'linux' || env.HSTACK_RUNNING || env.CI || env.HAPPIER_DEV_TARGET_EXECUTION);
}
