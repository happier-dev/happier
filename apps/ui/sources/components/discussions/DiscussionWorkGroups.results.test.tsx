import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildReturnedTaskEditionPart, DiscussionProducerV1Schema, DiscussionTextMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';

import { DiscussionWorkGroups } from './DiscussionWorkGroups';
import { useDiscussionWork } from './useDiscussionWork';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

/** The browser's knowledge of what is on screen. */
const screenOf = new Map<Element, (visible: boolean) => void>();
class ScreenObserver {
    constructor(private readonly notify: (entries: readonly { isIntersecting: boolean }[]) => void) {}
    observe(node: Element) { screenOf.set(node, visible => this.notify([{ isIntersecting: visible }])); }
    disconnect() {}
}

const initialState = getStorage().getState();
const platform = Platform.OS;
let disposeHome: (() => Promise<void>) | undefined;
beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    vi.stubGlobal('IntersectionObserver', ScreenObserver);
});
afterEach(async () => {
    await act(async () => {
        sync?.disconnectServer();
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        getStorage().setState(initialState, true);
    });
    vi.unstubAllGlobals();
    screenOf.clear();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
});

const OPENED = '11111111-1111-4111-8111-111111112941';
const CLOSED = '11111111-1111-4111-8111-111111112942';
const EDITION_WORDS = 'February 412, March 331';
const SENTENCE = 'Fewer people went on to pay.';

/** The parts of an opened message these groups read. */
function returned(id: string, seq: number, editions: readonly string[]): DiscussionOpenedMessageV1 {
    return { id, discussionId: 'sales', seq, localId: null, authorAccountId: 'bob', replyTarget: null, createdAt: seq, updatedAt: seq,
        producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: 'report-agent' }),
        content: DiscussionTextMessageContentV1Schema.parse({ v: 1, parts: [
            { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, 'bob') } },
            { t: 'text', text: `Task ${id}` }, { t: 'text', text: `\n\n${SENTENCE}` },
            ...editions.map(edition => buildReturnedTaskEditionPart(edition, 'Sales')),
        ] }) } as unknown as DiscussionOpenedMessageV1;
}

it('draws what came back among the Results, only for somebody who may open it, and reads it once it is on screen', async () => {
    const reads: string[] = [];
    const header = { title: 'Sales', mime: 'text/markdown' };
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://discussion-results.test', accountId: 'alice', currentAccount: true }],
        route: request => {
            const id = /^\/v1\/artifacts\/([0-9a-f-]{36})$/u.exec(request.path)?.[1];
            if (id) {
                reads.push(id);
                return id === OPENED ? Response.json(createPlainArtifactHttpFixture({ id, title: header.title, header, rawHeader: header, body: EDITION_WORDS,
                    access: 'view', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true }, 'bob'))
                    : Response.json({ error: 'Artifact not found' }, { status: 404 });
            }
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
    disposeHome = served.dispose;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const serverId = served.homes.home!.id;
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const messages = [returned('opened', 1, [OPENED]), returned('closed', 2, [CLOSED]), returned('words', 3, [])];
    const opened: string[] = [];
    function Groups() {
        const work = useDiscussionWork({ discussion: null, accountLifetime, enabled: false });
        return <DiscussionWorkGroups serverId={serverId} discussionId="sales" accountLifetime={accountLifetime} open={false} work={work} messages={messages}
            resolveTaskSource={() => null} onOpenTaskSource={() => undefined} onOpenMessage={id => opened.push(id)} />;
    }
    const screen = await renderScreen(<Groups />, { createNodeMock: () => ({}) });
    const wordsOf = (id: string) => screen.getTextContent(screen.findHostByTestId(`discussion-details-result-${id}`)!);
    expect(wordsOf('opened')).toContain('Task opened');
    expect(reads).toEqual([]);

    await act(async () => { [...screenOf.values()].forEach(notify => notify(true)); });
    await waitForHomeGovernance(() => {
        expect(wordsOf('opened')).toContain(EDITION_WORDS);
        expect(wordsOf('closed')).toContain('sessionWork.cameBack.copyWithheld');
    });
    expect(reads.sort()).toEqual([OPENED, CLOSED]);
    expect(wordsOf('closed')).toContain(SENTENCE);
    expect(wordsOf('words')).toContain(SENTENCE);
    expect(wordsOf('words')).not.toContain('sessionWork.cameBack.copyWithheld');
    await screen.pressByTestIdAsync('discussion-details-result-opened');
    expect(opened).toEqual(['opened']);
    await screen.unmount();
});
