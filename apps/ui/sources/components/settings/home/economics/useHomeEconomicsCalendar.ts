import * as React from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';

import { listHomeEconomicsMonths } from './homeEconomicsStatement';

export function useHomeEconomicsCalendar(nowMs?: number) {
  const layoutPresented = useLayoutPresentationActive();
  const focused = useOptionalScreenIsFocused();
  const presented = layoutPresented && focused;
  const [revision, advance] = React.useReducer((value: number) => value + 1, 0);
  const readToday = React.useCallback(() => new Date(nowMs ?? Date.now()).toISOString().slice(0, 10), [nowMs]);
  // Explicit actions and focus share one UTC period. An idle console never polls the clock.
  const day = React.useMemo(readToday, [readToday, presented, revision]);
  const refresh = advance;
  const months = React.useMemo(() => listHomeEconomicsMonths(Date.parse(day)), [day]);
  const resolveMonth = (selected: string | null) => {
    const today = readToday();
    const available = today === day ? months : listHomeEconomicsMonths(Date.parse(today));
    return available.find(month => month.key === selected) ?? available[0]!;
  };
  return { months, presented, refresh, resolveMonth };
}
