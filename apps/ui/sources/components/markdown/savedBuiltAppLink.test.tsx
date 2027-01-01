import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { hrefForDestinationRef, resolveCompactAppDestinations, resolveDestinationRefFromHref } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { WorkspaceNavigationProvider } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceEmptyTab, createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { ArtifactProseBody } from '@/components/artifacts/ArtifactProseBody';
import { parsePluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { ReviewFindingBody } from '@/components/reviews/finding/ReviewFindingBody';
import { act, renderScreen } from '@/dev/testkit';

import { installMarkdownCommonModuleMocks } from './markdownTestHelpers';

installMarkdownCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it.each(['Review evidence', 'result Artifact prose'] as const)('opens the saved earlier view when the link in %s is pressed', async surface => {
    const expected = { pluginId: 'happier.design', localId: 'design-studio', subPath: 'work/work/built/5/home/phone' };
    const url = `happier://plugins/${expected.pluginId}/${expected.localId}/${expected.subPath}`;
    const markdown = `[Built 5](${url})`;
    const catalog = resolveCompactAppDestinations({
        pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false },
    });
    const opened: ReturnType<typeof parsePluginAppPageRoutePath>[] = [];
    const content = surface === 'Review evidence'
        ? <ReviewFindingBody rowId="finding" finding={{ id: 'finding', title: 'The result', summary: 'The phone changed',
            category: 'correctness', severity: 'high', evidence: markdown }} reviewers={[]} conversation={null} arrange={parts => parts.verified} />
        : <ArtifactProseBody markdown={markdown} />;
    const screen = await renderScreen(<WorkspaceNavigationProvider value={{
        active: true, state: createWorkspaceState(createWorkspaceEmptyTab('source')), catalog, canGoBack: false, canGoForward: false,
        openHref(href) {
            const destination = resolveDestinationRefFromHref(catalog, href);
            const route = destination && hrefForDestinationRef(catalog, destination);
            if (!route) return false;
            opened.push(parsePluginAppPageRoutePath(route));
            return true;
        },
        activateTab() {}, closeTab() {}, closeTabs() {}, dispatch() {},
        navigationForTab: () => ({ push() {}, replace() {}, back() {} }),
        registerBackStep: () => () => {}, back() {}, forward() {},
    }}>{content}</WorkspaceNavigationProvider>);
    try {
        const link = screen.findByType('EnrichedMarkdownText');
        expect(link.props.markdown).toContain(markdown);
        await act(async () => { link.props.onLinkPress({ url }); });
        await vi.waitFor(() => expect(opened).toEqual([expected]));
    } finally {
        await screen.unmount();
    }
});
