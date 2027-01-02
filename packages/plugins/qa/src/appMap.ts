import type { AppFeaturePageV1 } from '@happier-dev/plugin-sdk/resources';

import { isRed, type QaProject } from './overview.js';
import type { QaTest } from './qaTests.js';

export type AppFeatureState = 'passed' | 'failed' | 'not_run' | 'no_test' | 'unread' | 'moved';
export type AppFeatureTest = Readonly<{ path: string; title: string } & (
    { test: QaTest; unavailable?: never } | { test?: never; unavailable: 'unread' | 'moved' }
)>;
export type AppFeature = Readonly<{ page: AppFeaturePageV1; project: QaProject; state: AppFeatureState; tests: readonly AppFeatureTest[] }>;
export type AppMapGroup = Readonly<{ name?: string; features: readonly AppFeature[] }>;
export type AppMap = Readonly<{
    groups: readonly AppMapGroup[];
    notReached: readonly AppFeature[];
    unreadable: number;
    unreadableFiles?: readonly string[];
    changed?: Readonly<{ by: string; at: string }>;
}>;

const orderOf = (page: AppFeaturePageV1) => page.order ?? Number.POSITIVE_INFINITY;
const needsAttention = (feature: AppFeature) => feature.state !== 'passed' && feature.state !== 'not_run';
const comparePages = (left: AppFeature, right: AppFeature) =>
    orderOf(left.page) - orderOf(right.page) || left.page.title.localeCompare(right.page.title);

export function buildAppMap({ project, pages, tests, testsComplete, unreadable, changed }: {
    project: QaProject;
    pages: readonly AppFeaturePageV1[];
    tests: readonly QaTest[];
    testsComplete: boolean;
    unreadable: Readonly<{ count: number; files?: readonly string[] }>;
    changed?: AppMap['changed'];
}): AppMap {
    const byPath = new Map<string, QaTest>();
    for (const test of tests) {
        if (test.path && test.open.kind === 'repository' && test.project?.key === project.key && (test.checkoutIds ?? [test.open.workspaceId]).includes(project.workspaceId)) {
            byPath.set(test.path, test);
        }
    }

    const groups = new Map<string | undefined, { order: number; features: AppFeature[] }>();
    const notReached: AppFeature[] = [];
    for (const page of pages) {
        const unavailable = testsComplete ? 'moved' : 'unread';
        let missing = false;
        let failed = false;
        let allPassed = true;
        const links = page.tests.map((link): AppFeatureTest => {
            const test = byPath.get(link.path);
            if (!test) {
                missing = true;
                return { ...link, unavailable };
            }
            failed ||= isRed(test.status);
            allPassed &&= test.status === 'passed';
            return { ...link, test };
        });
        let state: AppFeatureState;
        if (!links.length) state = 'no_test';
        else if (failed) state = 'failed';
        else if (missing) state = unavailable;
        else state = allPassed ? 'passed' : 'not_run';

        const feature: AppFeature = { page, project, state, tests: links };
        if (page.notReached !== undefined) {
            notReached.push(feature);
            continue;
        }
        const order = orderOf(page);
        const group = groups.get(page.group);
        if (group) {
            group.order = Math.min(group.order, order);
            group.features.push(feature);
        } else {
            groups.set(page.group, { order, features: [feature] });
        }
    }
    return {
        groups: [...groups].sort(([name, a], [other, b]) => a.order - b.order || (name ?? '').localeCompare(other ?? ''))
            .map(([name, group]) => ({
                ...(name !== undefined ? { name } : {}),
                features: group.features.sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)) || comparePages(a, b)),
            })),
        notReached: notReached.sort(comparePages),
        unreadable: unreadable.count,
        unreadableFiles: unreadable.files,
        ...(changed ? { changed } : {}),
    };
}
