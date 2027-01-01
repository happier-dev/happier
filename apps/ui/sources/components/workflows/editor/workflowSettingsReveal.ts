import * as React from 'react';
import type { View } from 'react-native';

import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/** The parts of Workflow settings that other controls can reveal. */
export type WorkflowSettingsPart = 'inputs' | 'agent' | 'defaults' | 'roles' | 'reports' | 'suite';

/** Workflow settings' tabs, in their order. */
export const WORKFLOW_SETTINGS_TAB_IDS = ['inputs', 'defaults', 'roles', 'details'] as const;
export type WorkflowSettingsTabId = (typeof WORKFLOW_SETTINGS_TAB_IDS)[number];

/** The tab each part stands on. */
export const WORKFLOW_SETTINGS_PART_TAB = {
  inputs: 'inputs', agent: 'defaults', defaults: 'defaults', suite: 'defaults', roles: 'roles', reports: 'details',
} as const satisfies Record<WorkflowSettingsPart, WorkflowSettingsTabId>;

/** One press asking for a part; each press is a new object, so a part already asked for comes back into view. */
export type WorkflowSettingsReveal = Readonly<{ part: WorkflowSettingsPart }>;

/** Opens Workflow settings at a part, for what the page's host draws in it ("When it runs"). Absent, there is no such page. */
export const WorkflowSettingsOpenerContext = React.createContext<((part: WorkflowSettingsPart) => void) | null>(null);

/** Brings `ref` into view once per request that names `part`, in the list that scrolls it. */
export function useWorkflowSettingsReveal(
  ref: React.RefObject<View | null>,
  part: WorkflowSettingsPart,
  request: WorkflowSettingsReveal | null | undefined,
): void {
  const scrollSource = usePopoverScrollSourceRef();
  const reducedMotion = useReducedMotionPreference();
  const reveal = useEventCallback(() => revealInScrollSource(ref.current, scrollSource, { reducedMotion }));
  React.useEffect(() => {
    if (request?.part === part) reveal();
  }, [part, request, reveal]);
}
