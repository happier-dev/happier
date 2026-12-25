import type { UsageObservation } from './usageObservation.js';

export type ExactTurnUsage = Readonly<{
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}>;

export type ExactTurnUsageAccumulator = Readonly<{
  /** `observationId` is the Agent's own name for this reading; a corrected reading repeats it. */
  observe(observation: UsageObservation, observationId?: string): void;
  current(): ExactTurnUsage | undefined;
}>;

type Reading = Readonly<{ [Key in keyof Required<ExactTurnUsage>]: number | null }>;

function readTokens(available: boolean | undefined, value: number | null | undefined): number | null {
  return available === true && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readUsage(observation: UsageObservation): Reading {
  const costUsd = observation.availability?.reportedCostUsd === true
    && observation.cost?.currency === 'USD'
    && (observation.cost.costSource === 'provider_reported'
      || observation.cost.costSource === 'provider_reported_api_equivalent')
    ? observation.cost.reportedUsd
    : null;
  return {
    inputTokens: readTokens(observation.availability?.inputTokens, observation.tokens?.input),
    outputTokens: readTokens(observation.availability?.outputTokens, observation.tokens?.output),
    costUsd: costUsd !== null && Number.isFinite(costUsd) && costUsd >= 0 ? costUsd : null,
  };
}

/** One reading without this figure leaves the whole sum unknown. */
function sum(readings: readonly Reading[], key: keyof Reading, valid: (value: number) => boolean): number | undefined {
  let total: number | undefined;
  for (const reading of readings) {
    const value = reading[key];
    if (value === null) return undefined;
    total = (total ?? 0) + value;
    if (!valid(total)) return undefined;
  }
  return total;
}

/**
 * One exact-turn aggregation policy shared by Session transcript observation
 * and detached Workflow observation. Session-wide snapshots are deliberately
 * ignored: adding them to deltas would double count provider usage. A corrected
 * reading takes the place of the earlier one with the same id.
 */
export function createExactTurnUsageAccumulator(): ExactTurnUsageAccumulator {
  const readings = new Map<unknown, Reading>();

  return Object.freeze({
    observe(observation, observationId) {
      if (observation.scope !== 'turn_delta') return;
      readings.set(observationId ?? Symbol(), readUsage(observation));
    },
    current() {
      const all = [...readings.values()];
      const inputTokens = sum(all, 'inputTokens', Number.isSafeInteger);
      const outputTokens = sum(all, 'outputTokens', Number.isSafeInteger);
      const costUsd = sum(all, 'costUsd', Number.isFinite);
      return inputTokens === undefined && outputTokens === undefined && costUsd === undefined
        ? undefined
        : {
            ...(inputTokens === undefined ? {} : { inputTokens }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
            ...(costUsd === undefined ? {} : { costUsd }),
          };
    },
  });
}
