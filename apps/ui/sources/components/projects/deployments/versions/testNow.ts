import type { DeploymentVersionTestView, DeploymentVersionView } from './deploymentVersionViews';

/** What a running test's two dates mean now: the Home follows them without anybody pressing. */
export function testNow(test: DeploymentVersionTestView, nowMs: number): DeploymentVersionTestView {
    if (test.state !== 'running') return test;
    if (test.resultOnMs !== null && nowMs >= test.resultOnMs) return { ...test, state: 'decide' };
    if (test.newVisitorsUntilMs !== null && nowMs >= test.newVisitorsUntilMs) return { ...test, state: 'lastVisitors' };
    return test;
}

export function versionNow(version: DeploymentVersionView, nowMs: number): DeploymentVersionView {
    const test = version.test && testNow(version.test, nowMs);
    return test === version.test ? version : { ...version, test };
}
