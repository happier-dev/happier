import { t } from '@/text';

import { FIRST_LINE_DAY } from './TestLine';
import { uncountedWords, type DeploymentTestReading, type TestComparison } from './testReading';
import type { VersionNote } from './VersionNotes';

/** Its events came and none could count. In the first days of a test that may only be visitors who aren't in it. */
export function unversionedNote(comparison: TestComparison, { id, unversionedEvents }: TestComparison['goals'][number] | TestComparison['limits'][number], over: boolean, onAsk?: (measureId: string) => void): VersionNote | null {
    if (!unversionedEvents || (!over && comparison.cohorts.length < FIRST_LINE_DAY)) return null;
    return { id: `unversioned.${id}`, icon: 'info', text: t(comparison.limits.some((limit) => limit.id === id) ? 'visitorVersions.unversionedLimit' : 'visitorVersions.unversionedGoal', { count: unversionedEvents }),
        ...(onAsk ? { action: { label: t('visitorVersions.unversionedAsk'), onPress: () => onAsk(id) } } : {}) };
}

/** Some of the people who were given these versions couldn't be counted for this measure. */
export function uncountedNote(reading: DeploymentTestReading, measure: TestComparison['goals'][number] | TestComparison['limits'][number], versionIds: readonly string[]): VersionNote | null {
    const text = uncountedWords(reading, measure, versionIds);
    return text === null ? null : { id: `uncounted.${measure.id}`, icon: 'info', text };
}
