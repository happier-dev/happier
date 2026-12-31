// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { standardCleanup } from '@/dev/testkit';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '../files/views/sessionFilesViewTestkit';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
const { resolveCompactAppDestinations, hrefForDestinationRef, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { WorkerUpdateCard } = await import('./WorkerUpdateCard');

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

type Worker = NonNullable<typeof fixture>['session'];

/** The lead's card about a worker that runs in its own folder; `change` is what this reader knows of that Session. */
async function mountCard(text: string, change: (worker: Worker) => Worker | null = worker => worker, leadLevel: 'owner' | 'view' = 'view') {
    fixture = await createSessionFilesViewFixture({ rootPath: '/helper/shop', serverIdentityId: 'srv_worker_card_links' });
    const { serverId } = fixture.scope;
    const worker = change(fixture.session);
    const { access } = fixture.session;
    if (!access) throw new Error('The worker fixture has no access');
    fixture.storage.getState().applySessions([{ ...fixture.session, id: 'lead', access: { ...access, level: leadLevel } }, ...(worker ? [worker] : [])]);
    fixture.setSnapshot(null);
    fixture.storage.setState({ isDataReady: true });
    const workerId = worker ? fixture.session.id : 'unknown-helper';
    const update: WorkerUpdateV1 = {
        v: 1, workerKind: 'session', workerId, ownerState: 'settled', wake: 'finished', headline: 'Orders page',
        result: text, deviations: text, canInspect: true, transcriptPointer: { kind: 'session', sessionId: workerId },
    };
    const source = createTestSessionTranscriptSource({ sessionId: 'lead', serverId, workspacePath: '/lead/shop', navigate: () => {} });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
    let navigation: WorkspaceNavigationContextValue | undefined;
    const screen = await fixture.render(<WorkspaceProvider enabled catalog={catalog}>{owner => {
        navigation = owner;
        return wrapWithSessionTranscriptSource(<WorkerUpdateCard update={update} messageId="update" serverId={serverId} at={1} />, source);
    }}</WorkspaceProvider>);
    return {
        workerId,
        offersToOpen: () => screen.findAllHostsByTestId('worker-update-inspect').length > 0,
        written: () => screen.findAllByType('EnrichedMarkdownText'),
        opened: () => Object.values(navigation!.state.tabs).flatMap(tab => {
            const href = hrefForDestinationRef(catalog, tab.target);
            return href?.includes('fileView=') ? [{ href, params: new URLSearchParams(resolveDestinationRefFromHref(catalog, href)?.params) }] : [];
        }),
    };
}

describe('WorkerUpdateCard files the worker names', () => {
    it.each([
        { text: 'Built `orders.html:12`.', url: 'orders.html:12', path: 'orders.html', root: null },
        { text: 'Built [the page](file:///helper/shop/web/page.html).', url: 'file:///helper/shop/web/page.html', path: 'web/page.html', root: null },
        { text: 'Wrote [the report](/helper/out/report.md).', url: '/helper/out/report.md', path: 'report.md', root: '/helper/out' },
    ])('opens $url in the worker’s own folder, not the lead’s', async ({ text, url, path, root }) => {
        const card = await mountCard(text);
        expect(card.offersToOpen()).toBe(true);
        const written = card.written();
        expect(written).toHaveLength(2);
        for (const node of written) expect(node.props.markdown).toMatch(/\]\(/);
        await act(async () => { written[0]!.props.onLinkPress({ url }); });
        // The workspace keeps its tabs between these cases, so each names its own file.
        await vi.waitFor(() => expect(card.opened().filter(file => file.params.get('path') === path)).toHaveLength(1));
        const file = card.opened().find(candidate => candidate.params.get('path') === path)!;
        expect(file.href).toContain(`/session/${card.workerId}?`);
        expect(file.params.get('rootPath')).toBe(root);
    });

    const text = 'Built `orders.html` and [the page](file:///helper/shop/orders.html), see [the guide](https://example.com/guide).';
    it.each([
        { reader: 'has no right to read that Session', change: (worker: Worker): Worker => ({ ...worker, access: undefined }) },
        { reader: 'does not know that Session', change: () => null },
    ])('leaves the path as text and offers no way into it for a person who $reader', async ({ change }) => {
        const card = await mountCard(text, change);
        expect(card.offersToOpen()).toBe(false);
        const written = card.written();
        expect(written).toHaveLength(2);
        for (const node of written) {
            expect(node.props.markdown).toBe('Built `orders.html` and the page, see [the guide](https://example.com/guide).');
        }
    });

    it('still opens a worker this device has not loaded for the owner of the lead', async () => {
        const card = await mountCard(text, () => null, 'owner');
        expect(card.offersToOpen()).toBe(true);
    });
});
