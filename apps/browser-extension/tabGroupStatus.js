export const TAB_GROUP_RECENT_STEP_MS = 60_000;

/** A tab waiting for its person takes priority over a skipped tab or a recent step. */
export function readBrowserTabGroupStatus(group, nowMs) {
  if (group.pausedTabCount) return 'paused';
  if (group.skippedTabs?.length) return 'skipped';
  return group.lastStep && nowMs - group.lastStep.at < TAB_GROUP_RECENT_STEP_MS ? 'working' : 'idle';
}
