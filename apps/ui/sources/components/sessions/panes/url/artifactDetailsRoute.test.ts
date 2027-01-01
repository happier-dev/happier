import { expect, it } from 'vitest';
import { createArtifactDetailsTab } from '@/components/artifacts/artifactDetailsTab';
import { buildSessionDetailsTabHref, createSessionPaneDetailsTab, parseSessionPaneUrlState } from './sessionPaneUrlState';

it('keeps an opened result and its version in the Session link, on one tab per result', () => {
    const second = createArtifactDetailsTab({ artifactId: 'sale page', bodyVersion: 2 }, 'Sale page');
    expect(createArtifactDetailsTab({ artifactId: 'sale page', bodyVersion: 1 }).key).toBe(second.key);
    const url = new URL(buildSessionDetailsTabHref({ sessionId: 'spring', serverId: 'home', tab: second })!, 'https://example.test');
    const target = parseSessionPaneUrlState(Object.fromEntries(url.searchParams))?.details;
    expect(target).toEqual({ kind: 'artifact', artifactId: 'sale page', bodyVersion: 2 });
    expect(createSessionPaneDetailsTab(target!)?.key).toBe(second.key);
    const filePosition = { pluginId: 'happier.document-previews', position: { format: 'docx', paragraph: 4, text: 'New words' } };
    const placed = new URL(buildSessionDetailsTabHref({ sessionId: 'spring', serverId: 'home',
        tab: createArtifactDetailsTab({ artifactId: 'letter', bodyVersion: 2, filePosition }) })!, 'https://example.test');
    const place = parseSessionPaneUrlState(Object.fromEntries(placed.searchParams))?.details;
    expect(createSessionPaneDetailsTab(place!)?.resource).toEqual({ kind: 'artifact', artifactId: 'letter', bodyVersion: 2, filePosition });
    expect(parseSessionPaneUrlState({ details: 'artifact', bodyVersion: '2' })).toBeNull();
    // A link whose version isn't a version opens the newest one.
    expect(parseSessionPaneUrlState({ details: 'artifact', artifactId: 'a', bodyVersion: 'x' })?.details).toEqual({ kind: 'artifact', artifactId: 'a' });
});
