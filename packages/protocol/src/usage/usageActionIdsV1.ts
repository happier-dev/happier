/** ID-only vocabulary: foundational Action admission must not load payload schemas. */
export const USAGE_QUERY_ACTION_ID_V1 = 'usage.query' as const;
export const USAGE_EXPORT_ACTION_ID_V1 = 'usage.export' as const;
export const USAGE_CALENDAR_EXPORT_ACTION_ID_V1 = 'usage.calendar.export' as const;
export const USAGE_NATIVE_IMPORT_COVERAGE_ACTION_ID_V1 = 'usage.sources.importCoverage' as const;
export const USAGE_HISTORY_ACTION_IDS = { read: 'usage.history.read' } as const;
export const USAGE_PRICE_ACTION_IDS = { get: 'usage.prices.get', refresh: 'usage.prices.refresh' } as const;
export function isUsagePriceActionIdV1(value: string): value is typeof USAGE_PRICE_ACTION_IDS[keyof typeof USAGE_PRICE_ACTION_IDS] {
  return value === USAGE_PRICE_ACTION_IDS.get || value === USAGE_PRICE_ACTION_IDS.refresh;
}
export const USAGE_PUBLIC_RECAP_ACTION_IDS = {
  compose: 'usage.recap.compose', export: 'usage.recap.export', deliver: 'usage.recap.deliver',
} as const;
export const USAGE_PRIVATE_RECAP_ACTION_IDS = {
  compose: 'usage.recap.private.compose', export: 'usage.recap.private.export', deliver: 'usage.recap.private.deliver',
} as const;
export function isUsagePublicRecapActionIdV1(value: string): value is typeof USAGE_PUBLIC_RECAP_ACTION_IDS[keyof typeof USAGE_PUBLIC_RECAP_ACTION_IDS] {
  return value === USAGE_PUBLIC_RECAP_ACTION_IDS.compose || value === USAGE_PUBLIC_RECAP_ACTION_IDS.export
    || value === USAGE_PUBLIC_RECAP_ACTION_IDS.deliver;
}
export function isUsagePrivateRecapActionIdV1(value: string): value is typeof USAGE_PRIVATE_RECAP_ACTION_IDS[keyof typeof USAGE_PRIVATE_RECAP_ACTION_IDS] {
  return value === USAGE_PRIVATE_RECAP_ACTION_IDS.compose || value === USAGE_PRIVATE_RECAP_ACTION_IDS.export
    || value === USAGE_PRIVATE_RECAP_ACTION_IDS.deliver;
}
/** App-accounting child purposes shared by the executor and signed Home ingress. */
export function isUsageAppCallsReadParentActionIdV1(actionId: string): boolean {
  return actionId === USAGE_QUERY_ACTION_ID_V1 || actionId === USAGE_EXPORT_ACTION_ID_V1
    || isUsagePrivateRecapActionIdV1(actionId);
}

export const USAGE_ACTION_IDS = [USAGE_QUERY_ACTION_ID_V1, USAGE_HISTORY_ACTION_IDS.read, USAGE_PRICE_ACTION_IDS.get, USAGE_PRICE_ACTION_IDS.refresh,
  USAGE_EXPORT_ACTION_ID_V1, USAGE_CALENDAR_EXPORT_ACTION_ID_V1, ...Object.values(USAGE_PUBLIC_RECAP_ACTION_IDS), ...Object.values(USAGE_PRIVATE_RECAP_ACTION_IDS)] as const;
export type UsageActionId = typeof USAGE_ACTION_IDS[number];
export function isUsageActionIdV1(value: string): value is UsageActionId {
  return USAGE_ACTION_IDS.some(id => id === value);
}

export const USAGE_COACH_APPLY_ACTION_ID = 'usage.coach.apply' as const;
export const USAGE_COACH_UNDO_ACTION_ID = 'usage.coach.undo' as const;
export const USAGE_COACH_DISMISS_ACTION_ID = 'usage.coach.dismiss' as const;
export const USAGE_COACH_SNOOZE_ACTION_ID = 'usage.coach.snooze' as const;
export const USAGE_COACH_ACTION_IDS = [
  USAGE_COACH_APPLY_ACTION_ID, USAGE_COACH_UNDO_ACTION_ID, USAGE_COACH_DISMISS_ACTION_ID, USAGE_COACH_SNOOZE_ACTION_ID,
] as const;
export type UsageCoachActionId = typeof USAGE_COACH_ACTION_IDS[number];

export function isUsageCoachUndoActionIdV1(value: string): value is typeof USAGE_COACH_UNDO_ACTION_ID {
  return value === USAGE_COACH_UNDO_ACTION_ID;
}
