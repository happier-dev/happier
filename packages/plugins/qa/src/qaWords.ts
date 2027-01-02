import type { usePluginTranslation } from '@happier-dev/plugin-ui';
import { describeWorkflowLocator } from '@happier-dev/plugin-ui';
import type { QaNeedsYouRow, QaStatus, QaTest } from './qaTests.js';

export type QaTranslate = ReturnType<typeof usePluginTranslation>;

export function statusWord(t: QaTranslate, status: QaStatus): string {
    switch (status) {
        case 'waiting': return t('plugins.qa.status.waiting', 'Waiting for you');
        case 'failed': return t('plugins.qa.status.failed', 'Didn’t pass');
        case 'running': return t('plugins.qa.status.running', 'Running');
        case 'stopped': return t('plugins.qa.status.stopped', 'Stopped early');
        case 'not_set_up': return t('plugins.qa.status.notSetUp', 'Not set up');
        case 'flaky': return t('plugins.qa.status.flaky', 'Flaky');
        case 'skipped': return t('plugins.qa.status.skipped', 'Skipped');
        case 'passed': return t('plugins.qa.status.passed', 'Passed');
        case 'not_run': return t('plugins.qa.status.notRun', 'Not run yet');
    }
}

/** What went wrong: the tests a suite failed through, or the step a test stopped at. Null when neither has a name. */
export function failureWords(t: QaTranslate, { status, failedTests = [], failedStepTitle: step }: QaTest): string | null {
    if (status === 'not_set_up') return step ? t('plugins.qa.status.notSetUpAt', 'Couldn’t start, stopped at “{step}”', { step }) : null;
    if (status !== 'failed') return null;
    const names = failedTests.map(({ title }) => title).filter(Boolean);
    if (names.length > 0) return t('plugins.qa.status.failedTests', 'Didn’t pass: {names}', { names: names.join(', ') });
    return step ? t('plugins.qa.status.failedAt', 'Didn’t pass at “{step}”', { step }) : null;
}

/** What stands behind a row, with what went wrong when that is known. */
export function resultWords(t: QaTranslate, test: QaTest): string | null {
    return test.status === undefined ? null : failureWords(t, test) ?? statusWord(t, test.status);
}

/** One problem that asks for the person: what is wrong with which test, or the control several tests stopped at. */
export function needsYouWords(t: QaTranslate, { tests, outcome, failedStepTitle, missingControl }: QaNeedsYouRow): Readonly<{ title: string; reason: string }> {
    const [test] = tests;
    const unassigned = test?.unassignedSuite;
    if (unassigned !== undefined) return { title: nameOf(t, test!),
        reason: unassignedResultWords(t, unassigned, outcome) };
    if (!missingControl) return { title: nameOf(t, test!), reason: failureWords(t, { ...test!, status: outcome, failedStepTitle })
        ?? (outcome === 'not_set_up' ? t('plugins.qa.needs.notStarted', 'Couldn’t start') : statusWord(t, outcome)) };
    const { name } = describeWorkflowLocator(missingControl.locator);
    const title = missingControl.ambiguous
        ? name ? t('plugins.qa.needs.ambiguous', 'There is more than one “{name}”', { name }) : t('plugins.qa.needs.ambiguousUnnamed', 'More than one control fits')
        : name ? t('plugins.qa.needs.missing', '“{name}” wasn’t found', { name }) : t('plugins.qa.needs.missingUnnamed', 'A control wasn’t found');
    return { title, reason: tests.length === 1 ? nameOf(t, test!) : t('plugins.qa.needs.stopped', '{count} tests stopped here', { count: tests.length }) };
}

/** A saved test whose name can't be read here still has a row to open. */
export function nameOf(t: QaTranslate, test: QaTest): string {
    const title = test.title || t('plugins.qa.untitled', 'Untitled test');
    return [title, test.duplicateTitleFile, test.project?.branch].filter(Boolean).join(' · ');
}

export function unassignedResultWords(t: QaTranslate, suite: string, outcome: QaStatus): string {
    return t('plugins.qa.status.suiteBranchUnknown', '{result} in {suite} · Branch unknown', {
        result: statusWord(t, outcome), suite: suite || t('plugins.qa.kind.suite', 'Suite'),
    });
}

export function savedLabel(t: QaTranslate): string {
    return t('plugins.qa.group.saved', 'Your Workflows');
}

export function whereLabel(t: QaTranslate, test: QaTest): string {
    return test.project?.label ?? savedLabel(t);
}

/** A file that may not run yet says so; everything else about a file is quiet. */
export function consentWords(t: QaTranslate, test: QaTest): string | null {
    if (test.consent === 'review_required') return t('plugins.qa.consent.review', 'Review it before it runs here');
    if (test.consent === 'changed_since_approved') return t('plugins.qa.consent.changed', 'Changed since you allowed it');
    return null;
}

export function testCount(t: QaTranslate, tests: readonly QaTest[]): string[] {
    const suites = tests.filter(test => test.purpose === 'suite').length;
    const single = tests.length - suites;
    return [
        ...(single === 0 ? [] : [single === 1 ? t('plugins.qa.count.test', '1 test') : t('plugins.qa.count.tests', '{count} tests', { count: single })]),
        ...(suites === 0 ? [] : [suites === 1 ? t('plugins.qa.count.suite', '1 suite') : t('plugins.qa.count.suites', '{count} suites', { count: suites })]),
    ];
}

/** "now", "12m", "3h", "2d", then the date. */
export function ageWords(t: QaTranslate, at: string, now: number, locale: string): string {
    const time = Date.parse(at);
    const minutes = Math.max(0, Math.floor((now - time) / 60_000));
    if (minutes < 1) return t('plugins.qa.age.now', 'now');
    if (minutes < 60) return t('plugins.qa.age.minutes', '{count}m', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('plugins.qa.age.hours', '{count}h', { count: hours });
    const days = Math.floor(hours / 24);
    if (days < 30) return t('plugins.qa.age.days', '{count}d', { count: days });
    return new Date(time).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
}
