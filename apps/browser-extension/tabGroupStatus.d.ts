export const TAB_GROUP_RECENT_STEP_MS: number;

export type BrowserTabGroupStatus = 'paused' | 'skipped' | 'working' | 'idle';

type TabGroupStatusInput = Readonly<{
  pausedTabCount?: number;
  skippedTabs?: readonly unknown[];
  lastStep?: Readonly<{ at: number }>;
}>;

export function readBrowserTabGroupStatus(group: TabGroupStatusInput, nowMs: number): BrowserTabGroupStatus;
