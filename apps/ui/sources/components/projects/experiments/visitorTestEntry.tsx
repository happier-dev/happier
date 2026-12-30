import * as React from 'react';

import type { ExperimentsEntry } from '@/components/experiments/ExperimentsPage';
import { deploymentTestGroup, describeDeploymentTest, type DeploymentTestEntry } from '@/components/projects/deployments/versions/DeploymentTestsView';
import { doneTestLine, RunningTestLanes, TestPicture } from '@/components/projects/deployments/versions/TestListCards';
import { changeTitle } from '@/components/projects/deployments/versions/versionWords';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

/** A test with visitors as one of the Project's experiments: the words and pictures it has in Insights. */
export function visitorTestEntry({ change, version }: DeploymentTestEntry, facts: Readonly<{ id: string; nowMs: number; place?: string }>): ExperimentsEntry {
    const { id, nowMs, place } = facts;
    const saved = version.test?.reading;
    const reading = saved?.state === 'settled' ? { comparison: saved.comparison, measures: saved.measures } : null;
    const { answer, words } = describeDeploymentTest(version, reading, nowMs, true);
    const group = deploymentTestGroup(version);
    const entry = { id, title: changeTitle(change), withVisitors: true, ...(place ? { place } : {}) };
    if (group === 'done') {
        return {
            ...entry, state: 'ended', when: formatCalendarDate(version.test?.endedAtMs ?? version.changedAtMs),
            line: [doneTestLine({ version, reading, answer, words }), answer?.winner && answer.versionId === version.test?.keptVersionId ? answer.description : ''].filter(Boolean).join(' '),
            picture: <TestPicture version={version} answer={answer} />,
        };
    }
    if (group === 'running') return { ...entry, state: 'running', now: words, picture: <RunningTestLanes version={version} reading={null} /> };
    // A planned test begins by itself: it waits for its day, not for a person.
    return {
        ...entry, ...(group === 'planned' ? { state: 'running' as const, now: words } : { state: 'waiting' as const, line: answer?.title ?? words }),
        smallPicture: <TestPicture version={version} answer={answer} />,
    };
}
