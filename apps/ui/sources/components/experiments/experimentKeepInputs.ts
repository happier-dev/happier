import { WorkflowGoalConditionV1Schema } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { readVersionedArtifactReportV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { z } from 'zod/mini';

import type { ExperimentAttempt, ExperimentReading, ExperimentRun } from '@/sync/domains/workflows/experimentRun';

import type { ExperimentView } from './experimentView';
import { readExperimentAttemptId, readExperimentVersionReadings } from './experimentViewFromRun';

type Inputs = Readonly<Record<string, JsonValue>>;

/** What counted when that version was tried; a person can have changed it since the start. */
const ruleSchema = z.object({
    conditions: z.array(WorkflowGoalConditionV1Schema), goodEnough: z.nullable(WorkflowGoalConditionV1Schema), measurement: z.string(),
    confirmation: z.string(), confirmationReset: z.string(), repeats: z.number(),
});

/** A version with everything held about it: its readings, and who answered what must stay, so neither is done again. */
function toVersion(readings: readonly ExperimentReading[], name: string, attempt?: ExperimentAttempt) {
    // A version changed once more was measured before that, too. What counts is the commit it was settled on.
    const revision = attempt?.revision ?? readings[0]?.source.revision;
    if (revision === undefined) return null;
    const own = readings.filter(({ source }) => source.revision === revision);
    const answers = attempt?.conditions.flatMap(({ result }) => (result.evidence ?? []).flatMap((item) => item.kind === 'invocation' ? [item.invocation] : [])) ?? [];
    const build = attempt?.build;
    const reportSource = build && isJsonObject(build.result) && readVersionedArtifactReportV1(build.result.report) ? [build.address] : [];
    const held = new Map([...own.map(({ source }) => source.invocation), ...answers, ...reportSource]
        .map((address) => [address.invocationRecordId, { ...address }]));
    return { revision, name, invocations: [...held.values()] };
}

/**
 * Keep it: the same Workflow once more, comparing this version with today from the readings it already has, so that all
 * it does is measure this version again and say whether it holds. The version it was built on goes along, to fall back to.
 */
export function writeExperimentKeepInputs(run: ExperimentRun, view: ExperimentView, tryId: string, original: Inputs, todayName: string): Inputs | null {
    const find = (id: string | null | undefined) => run.attempts.find((attempt) => readExperimentAttemptId(attempt) === id);
    const item = view.tries.find((candidate) => candidate.id === tryId);
    const attempt = find(tryId);
    const today = toVersion(run.baselineReadings, todayName);
    const chosen = item && attempt ? toVersion(readExperimentVersionReadings(run, attempt), item.name, attempt) : null;
    if (!item || !attempt || !today || !chosen) return null;
    const earlier = view.tries.find((candidate) => candidate.id === item.baseId);
    const built = find(earlier?.id);
    const before = earlier && built ? toVersion(readExperimentVersionReadings(run, built), earlier.name, built) : null;
    const rule = ruleSchema.safeParse(attempt.rule?.result);
    return { ...original, ...(rule.success ? rule.data as Inputs : {}), mode: 'compare', versions: [today, ...(before ? [before] : []), chosen], keepVersion: chosen.revision };
}
