import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { ReturnedResults } from './ReturnedResults';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const HEADER = { title: 'Help article', mime: 'text/markdown', excerpt: 'How the spring sale works' };

let scope: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;
afterEach(async () => {
    await act(async () => { scope?.dispose(); });
    scope = undefined;
    await standardCleanup();
});

describe('ReturnedResults', () => {
    it.each([
        ['answers that it could not', async (): Promise<boolean> => false],
        ['fails', async (): Promise<boolean> => { throw new Error('PRIVATE_CAUSE'); }],
    ] as const)('says a result is unavailable when opening it %s, and opens it on the next press', async (_case, first) => {
        const onOpen = vi.fn<() => Promise<boolean>>().mockImplementationOnce(first).mockResolvedValue(true);
        const screen = await renderScreen(<ReturnedResults serverId="home" items={[{ key: 'page', testID: 'result', onOpen,
            reference: { kind: 'preview_url', url: 'https://preview.example.test/sale' } }]} />);

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        expect(screen.getTextContent()).not.toContain('PRIVATE_CAUSE');

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
        expect(onOpen).toHaveBeenCalledTimes(2);
    });

    it.each([
        { kind: 'pull_request', url: 'https://code.example.test/pull/42' },
        { kind: 'source_item', title: 'Checklist', address: { kind: 'url', url: 'https://work.example.test/checklist' } },
    ] as const)('shows that a $kind was not added and still opens the link', async item => {
        const onOpen = vi.fn(() => true);
        const reference = { ...item, notKept: { code: 'permission_denied' } };
        const screen = await renderScreen(<ReturnedResults serverId="home" layout="cards" items={[{ key: 'link', testID: 'result', reference, onOpen }]} />);
        const row = screen.findByTestId('result')!;
        expect(screen.getTextContent(row)).toContain(t('sessionWork.cameBack.notKept.notListed'));
        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(onOpen).toHaveBeenCalledOnce();
    });

    it('shows three of many results in a conversation, and all of them on a press', async () => {
        const items = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `${index}`, testID: `result-${index}`,
            reference: { kind: 'preview_url', url: `https://preview-${index}.example.test/` } as const }));
        const check = { key: 'check', testID: 'check', reference: { kind: 'check_outcome', name: 'Links open', outcome: 'passed' } as const };
        const screen = await renderScreen(<ReturnedResults testID="results" serverId="home" items={[...items(24), check]} />);
        expect(screen.findByTestId('result-2')).toBeTruthy();
        expect(screen.findByTestId('result-3')).toBeNull();
        expect(screen.findByTestId('check')).toBeTruthy();
        await screen.pressByTestIdAsync('results-all');
        expect(screen.findByTestId('result-23')).toBeTruthy();
        expect(screen.findByTestId('results-all')).toBeNull();
        // One that could not be kept is among the three.
        const lost = { key: 'lost', testID: 'lost', reference: { kind: 'workspace_file', sessionId: 'step', path: 'lost.md', notKept: { code: 'ENOENT' } } as const };
        const withLost = await renderScreen(<ReturnedResults testID="results" serverId="home" items={[...items(8), lost]} />);
        expect(withLost.findByTestId('lost')).toBeTruthy();
        expect(withLost.findByTestId('result-1')).toBeTruthy();
        expect(withLost.findByTestId('result-2')).toBeNull();
        const few = await renderScreen(<ReturnedResults testID="results" serverId="home" items={items(4)} />);
        expect(few.findByTestId('results-all')).toBeNull();
    });

    it('tells results of one name apart by the conversation they came back to and their age', async () => {
        const page = { kind: 'artifact', artifactId: 'page', title: 'Weekend itinerary', mime: 'text/html' } as const;
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState({ sessionListRowsByServerId: { home: Object.fromEntries(['Weekend plans', 'Weekend work'].map((name, index) =>
            [`lead-${index}`, buildSessionListRenderableFromSession(createSessionFixture({
                id: `lead-${index}`, serverId: 'home', metadata: { path: '/repo', host: 'dev', name },
            }))])) } });
        const screen = await renderScreen(<ReturnedResults serverId="home" items={[0, 1].map(index => ({
            key: `result-${index}`, testID: `result-${index}`, reference: page, onOpen: () => true,
            cameBack: { at: Date.now() - 3_600_000, to: { serverId: 'home', sessionId: `lead-${index}` } },
        }))} />);

        const facts = [0, 1].map(index => screen.getTextContent(screen.findByTestId(`result-${index}:fact`)!));
        expect(facts[0]).toContain('Weekend plans');
        expect(facts[1]).toContain('Weekend work');
    });

    it('says what was checked instead of what it is, a failed check first and never by its name alone', async () => {
        const reference = { kind: 'artifact', artifactId: 'sale', bodyVersion: 2, title: 'Sale page', mime: 'text/html', checks: [
            { name: 'Opened on a phone', outcome: 'passed' }, { name: 'Print version', outcome: 'skipped' }, { name: 'Every link opens', outcome: 'failed' }] } as const;
        const row = async (item: WorkerDeliverableReferenceV1) => await renderScreen(<ReturnedResults serverId="home" items={[{ key: 'sale', testID: 'result', reference: item, onOpen: () => true }]} />);
        const checked = await row({ ...reference, checks: [...reference.checks] });
        const words = checked.getTextContent(checked.findByTestId('result:checks')!);
        expect(words).toMatch(/Every link opens.*Opened on a phone.*Print version/u);
        expect(words).toContain(t('sessionWork.cameBack.checks.failed', { name: 'Every link opens' }));
        expect(words).toContain(t('sessionWork.cameBack.checks.skipped', { name: 'Print version' }));
        expect(checked.findByTestId('result:fact')).toBeNull();

        // A check of the whole report looks and reads like one of a single result.
        const { ResultChecks } = await import('./ResultChecks');
        const check = { name: 'Links', outcome: 'failed' } as const;
        const looks = (screen: typeof checked, testID: string) => { const { testID: _id, ...props } = screen.findHostByTestId(testID)!.props; return [props.accessibilityLabel ?? props['aria-label'], screen.findByTestId(testID)!.findAllByType(Icon).map(({ props: { name, color } }) => [name, color]), screen.getTextContent(screen.findByTestId(testID)!)]; };
        const reported = looks(await row({ kind: 'check_outcome', ...check }), 'result');
        const opened = looks(await renderScreen(<ResultChecks checks={{ by: { kind: 'person', accountId: 'nora' }, at: 1, items: [check] }} bodyVersion={1} serverId="home" />), 'artifact:check:0');
        expect(reported).toEqual(opened);
        expect(reported[0]).toBe(t('sessionWork.cameBack.checks.failed', { name: 'Links' }));

        const unchecked = await row({ ...reference, checks: [] });
        expect(unchecked.findByTestId('result:checks')).toBeNull();
        expect(unchecked.getTextContent(unchecked.findByTestId('result:fact')!)).toContain(t('sessionWork.cameBack.kind.page'));
    });

    it('names the version a report returned, and draws a small picture from the words this device already holds', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        scope = await activateStorageAccountScope({ serverId: 'home', accountId: 'owner' });
        const note = { kind: 'artifact', artifactId: 'help', bodyVersion: 2, title: 'Help article', mime: 'text/markdown' } as const;
        const items = [{ key: 'help', testID: 'result', reference: note, onOpen: () => true }];
        const screen = await renderScreen(<ReturnedResults serverId="home" items={items} />);
        expect(screen.getTextContent(screen.findByTestId('result:version')!)).toContain('2');
        expect(screen.getTextContent()).not.toContain(HEADER.excerpt);

        await act(async () => storage.setState({ artifacts: { help: {
            id: 'help', title: 'Help article', header: HEADER, rawHeader: HEADER, headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
        } satisfies DecryptedArtifact } }));
        expect(screen.getTextContent()).toContain(HEADER.excerpt);
    });

    it('says in a conversation who can see a result once its Home has said it, and what it is until then', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        scope = await activateStorageAccountScope({ serverId: 'home', accountId: 'owner' });
        const hold = (sharedWithOthers?: boolean) => act(async () => storage.setState({ artifacts: { sale: {
            id: 'sale', title: 'Spring sale', header: { title: 'Spring sale', mime: 'text/html' }, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true,
            ...(sharedWithOthers === undefined ? {} : { sharedWithOthers }),
        } satisfies DecryptedArtifact } }));
        await hold();
        const items = [{ key: 'sale', testID: 'result', onOpen: () => true, reference: { kind: 'artifact', artifactId: 'sale', bodyVersion: 1, title: 'Spring sale', mime: 'text/html' } as const }];
        const chat = await renderScreen(<ReturnedResults serverId="home" items={items} />);
        const overview = await renderScreen(<ReturnedResults serverId="home" items={items} layout="cards" />);
        const otherHome = await renderScreen(<ReturnedResults serverId="other-home" items={items} />);
        const says = (screen: typeof chat) => screen.getTextContent(screen.findByTestId('result:fact')!);
        const kind = t('sessionWork.cameBack.kind.page');
        expect(says(chat)).toBe(kind);

        await hold(false);
        expect(says(chat)).toBe(t('memoryContext.memory.accessPrivate'));
        await hold(true);
        expect(says(chat)).toBe(t('memoryContext.memory.accessShared'));
        expect(says(overview)).toBe(kind);
        // Another Home's result of the same id: this row says nothing about it.
        expect(says(otherHome)).toBe(kind);
        // What was checked stands in that place where there is any (lab agents-at-work, story 2 "One answer, four results").
        const checked = await renderScreen(<ReturnedResults serverId="home" items={[{ ...items[0]!, reference: { ...items[0]!.reference, checks: [{ name: 'Links work', outcome: 'passed' }] } }]} />);
        expect(checked.getTextContent(checked.findByTestId('result:checks')!)).toBe('Links work');
        await hold();
        expect(says(chat)).toBe(kind);
    });
});
