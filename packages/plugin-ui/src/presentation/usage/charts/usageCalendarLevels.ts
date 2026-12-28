import type { UsageCalendarArtModel } from './publicUsageChartModels.js';

/** 0 = no activity, 1–4 = how busy, null = not recorded (unknown is not zero). */
export type UsageCalendarLevel = UsageCalendarArtModel['days'][number]['level'];
type UsageCalendarRun = Readonly<{
  start: number;
  end: number;
  days: number;
}>;

/** Unbroken runs of active days (index ranges). An unrecorded day breaks a run: a run is only what was witnessed. */
function usageActiveRuns(
  days: UsageCalendarArtModel['days'],
): readonly UsageCalendarRun[] {
  const runs: UsageCalendarRun[] = [];
  let start = -1;
  for (let index = 0; index <= days.length; index++) {
    const active = index < days.length && (days[index]!.level ?? 0) > 0;
    if (active && start < 0) start = index;
    if (!active && start >= 0) {
      runs.push({ start, end: index - 1, days: index - start });
      start = -1;
    }
  }
  return runs;
}

/**
 * Matches the supplied streak counts to witnessed runs of the same length. The current run can end on the last
 * day or, with the owner's grace, the day before. The best is the latest run of the supplied length.
 */
export function usageStreakRuns(model: UsageCalendarArtModel) {
  const runs = usageActiveRuns(model.days);
  const last = model.days.length - 1;
  const current =
    model.currentStreakDays === undefined
      ? null
      : (runs.find(
          (run) =>
            run.days === model.currentStreakDays &&
            (run.end === last ||
              (run.end === last - 1 && (model.days[last]?.level ?? 0) === 0)),
        ) ?? null);
  const best =
    model.bestStreakDays === undefined
      ? null
      : ([...runs].reverse().find((run) => run.days === model.bestStreakDays) ??
        null);
  return {
    runs,
    current,
    best,
  };
}

const dateUtc = (date: string) =>
  Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );

/** Monday-first weekday index (0–6) of a calendar date. */
export function usageWeekdayOf(date: string): number {
  return (new Date(dateUtc(date)).getUTCDay() + 6) % 7;
}

/** Groups the admitted dates by Monday week and keeps active and unrecorded day indices for the plot and Values. */
export function usageCalendarWeeks(days: UsageCalendarArtModel['days']) {
  const weeks: {
    start: string;
    firstDate: string;
    dayCount: number;
    activeDays: number[];
    unrecordedDays: number[];
  }[] = [];
  days.forEach((day, index) => {
    const start = new Date(
      dateUtc(day.date) - usageWeekdayOf(day.date) * 86_400_000,
    )
      .toISOString()
      .slice(0, 10);
    let week = weeks[weeks.length - 1];
    if (week?.start !== start) {
      week = { start, firstDate: day.date, dayCount: 0, activeDays: [], unrecordedDays: [] };
      weeks.push(week);
    }
    week.dayCount++;
    if (day.level === null) week.unrecordedDays.push(index);
    else if (day.level > 0) week.activeDays.push(index);
  });
  return weeks;
}
