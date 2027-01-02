import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import type { WorkflowExperimentPicturesV1 } from '@happier-dev/protocol/workflows/workflowExperimentV1';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { imagePreviewCache } from '@/components/ui/media/imagePreviewCache';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createFallenExperimentRows } from '@/dev/testkit/fixtures/experimentRunFixture';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storageStore';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { t } from '@/text';

import { ExperimentRunPage } from './ExperimentRunPage';

const boundary = vi.hoisted(() => ({
    execute: vi.fn<(actionId: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>>(),
    readPicture: vi.fn<(address: string) => Promise<Uint8Array | null>>(),
    width: 1440,
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: boundary.width, height: 900 }) });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// The Account server answers behind the Action front door and hands out the stored pictures; everything in front of it is real.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => (actionId: string, input: Record<string, unknown>) => boundary.execute(actionId, input),
}));
vi.mock('@/sync/ops/actions/defaultActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/defaultActionExecutor')>(),
    readArtifactViewThroughAction: async (artifactId: string, _scope: unknown, _signal: unknown, options?: { bodyVersion?: number }) => {
        const binaryBytes = await boundary.readPicture(`${artifactId}@${options?.bodyVersion}`);
        return binaryBytes && { artifact: { body: { mime: 'image/png' } }, binaryBytes };
    },
}));

const RUN = 'run-product-page';
/** Everything mounted here is on screen. */
class OnScreen {
    constructor(private readonly notify: (entries: readonly { isIntersecting: boolean }[]) => void) {}
    observe() { this.notify([{ isIntersecting: true }]); }
    disconnect() {}
}
const pair = (name: string, height = 844): WorkflowExperimentPicturesV1 => ({
    before: { address: { artifactId: `${name}-before`, bodyVersion: 3 }, width: 390, height: 844 },
    after: { address: { artifactId: `${name}-after`, bodyVersion: 1 }, width: 390, height },
});
const FIRST = 'trials:0';
const SECOND = 'trials:3';

async function open(options: Readonly<{ pictures?: Parameters<typeof createFallenExperimentRows>[2]; again?: number; openId?: string }> = {}) {
    const rows = await createFallenExperimentRows(RUN, options.again ?? 1.8, options.pictures);
    boundary.execute.mockImplementation(async (actionId) => {
        if (actionId === 'workflow.run.invocations.list') return { ok: true, result: WorkflowInvocationListResultV1Schema.parse({ invocations: rows.map(({ index }) => index), parentRevision: 4, invocationDetails: rows }) };
        if (actionId === 'workflow.run.get') return { ok: true, result: WorkflowRunGetResultV1Schema.parse(createWorkflowRunStepsFixture({ runId: RUN, title: 'Product page', revision: 4, definition: IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 })) };
        return { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
    });
    const screen = await renderScreen(<AppPaneProvider>
        <ExperimentRunPage run={createWorkflowRunSummaryFixture({ id: RUN, revision: 4, state: 'succeeded', origin: { kind: 'direct', originSessionId: 'session-1' } })}
            accountLifetime={{ scope: { serverId: 'home-1', accountId: 'account-1' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } as never} title="Product page"
            definition={IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1} maxTries={12} steps={null} stepsUnderTitle={() => null} inputs={{ mode: 'keep_trying' }} canAnswer initialOpenId={options.openId}
            onOpenSession={() => {}} onOpenCommit={() => {}} onOpenReviewHref={() => {}} onBack={() => {}} onOpenExperiments={() => {}} />
    </AppPaneProvider>, { createNodeMock: ({ props }) => String((props as { testID?: string }).testID).match(/^experiment-(pictures|step-picture)/) ? {} : null });
    await vi.waitFor(() => expect(screen.findByTestId('experiment-page')).not.toBeNull());
    // A wide path draws its steps once it knows its size.
    await act(async () => { for (const path of screen.root.findAll(({ type, props }) => typeof type === 'string' && props.testID === 'experiment-path'))
        for (const node of path.findAll(({ type, props }) => typeof type === 'string' && typeof props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 560 } } }); });
    return screen;
}
type Screen = Awaited<ReturnType<typeof open>>;
const has = (screen: Screen, testID: string) => screen.findByTestId(testID) !== null;
const seen = (screen: Screen, testID: string) => vi.waitFor(() => expect(has(screen, testID)).toBe(true));
const reads = () => boundary.readPicture.mock.calls.map(([address]) => address).sort();
const label = (screen: Screen, side: 'before' | 'after') => screen.root.findAll(({ props }) => props.testID === `experiment-picture-${side}-open`)[0]!.props.accessibilityLabel;

beforeEach(async () => {
    await prepareSessionDraftPersistenceStorage();
    boundary.width = 1440;
    boundary.execute.mockReset();
    boundary.readPicture.mockReset().mockImplementation(async () => Uint8Array.of(137, 80, 78, 71));
    vi.stubGlobal('IntersectionObserver', OnScreen);
    getStorage().setState({ settings: settingsDefaults, localSettings: localSettingsDefaults, workflowRunsById: {}, workflowRunDetailsById: {}, workflowRunInvocationsByRunId: {} });
});
afterEach(async () => {
    await standardCleanup();
    vi.unstubAllGlobals();
    for (const name of ['first-before', 'first-after', 'second-before', 'second-after']) imagePreviewCache.invalidateSession(JSON.stringify(['experiment-picture', { serverId: 'home-1', accountId: 'account-1' }, name]));
});

describe('the pictures of a try', () => {
    it('stand in the opened try with the numbers that belong to them, read once at exactly their version', async () => {
        const screen = await open({ pictures: [pair('first'), pair('second')], openId: SECOND });
        await seen(screen, 'experiment-picture-before');
        await seen(screen, 'experiment-picture-after');
        expect(has(screen, 'experiment-pictures-details')).toBe(true);
        expect([label(screen, 'before'), label(screen, 'after')]).toEqual([`${t('experiments.before')} 2.6 s`, `${t('experiments.readingWith')} 1.8 s`]);
        // Its step shows the same picture: that one is read once as well.
        await vi.waitFor(() => expect(reads()).toEqual(['first-after@1', 'first-before@3', 'second-after@1', 'second-before@3']));
    });

    it.each([['a wide page', 1440, 'step'], ['a phone', 390, 'rung']] as const)('stand small on the steps of %s, Before with what was there first, and a step opens as before', async (_name, width, kind) => {
        boundary.width = width;
        const screen = await open({ pictures: [pair('first'), pair('second')] });
        await seen(screen, 'experiment-step-picture-before');
        await seen(screen, 'experiment-step-picture-trials:0');
        await seen(screen, 'experiment-step-picture-trials:3');
        for (const [id, testID] of [['before', 'before'], ['first', FIRST], ['second', SECOND]] as const) {
            const step = screen.root.findAll(({ props }) => props.testID === `experiment-${kind}-${testID}`)[0]!;
            expect(step.findAll(({ props }) => props.testID === `experiment-step-picture-${testID}`).length, id).toBeGreaterThan(0);
        }
        // A wide page opens the best try beside its path, a phone opens none.
        const all = ['first-after@1', 'first-before@3', 'second-after@1', ...width === 390 ? [] : ['second-before@3']];
        expect(has(screen, 'experiment-pictures-details')).toBe(width !== 390);
        await vi.waitFor(() => expect(reads()).toEqual(all));
        await screen.pressByTestIdAsync(`experiment-${kind}-${FIRST}`);
        await seen(screen, 'experiment-pictures-details');
        await vi.waitFor(() => expect(label(screen, 'after')).toBe(`${t('experiments.readingWith')} 2.6 s`));
        expect(reads()).toEqual(all);
    });

    it.each([1440, 390])('are missing on the step of a try that fell or that has none, at %i px', async (width) => {
        boundary.width = width;
        const screen = await open({ pictures: [undefined, pair('second')], again: 2.4, openId: width === 390 ? undefined : FIRST });
        // The fallen try was the first one with a picture, so it still says how it looked before.
        await seen(screen, 'experiment-step-picture-before');
        expect(reads()).toEqual(['second-before@3']);
        expect([FIRST, SECOND].map((id) => has(screen, `experiment-step-picture-${id}`))).toEqual([false, false]);
    });

    it('leave nothing on a step whose picture cannot be read', async () => {
        boundary.width = 390;
        boundary.readPicture.mockImplementation(async (address) => address.startsWith('first-after') ? null : Uint8Array.of(137, 80, 78, 71));
        const screen = await open({ pictures: [pair('first')] });
        await seen(screen, 'experiment-step-picture-before');
        await vi.waitFor(() => expect(reads()).toEqual(['first-after@1', 'first-before@3']));
        await vi.waitFor(() => expect(has(screen, `experiment-step-picture-${FIRST}`)).toBe(false));
        expect(screen.getTextContent()).toContain('Send smaller pictures');
        expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
    });

    it('leave the page as it was where a try has none', async () => {
        const screen = await open({ openId: FIRST });
        expect(screen.getTextContent()).toContain('Send smaller pictures');
        expect(['experiment-pictures-details', 'experiment-step-picture-before', `experiment-step-picture-${FIRST}`].map((id) => has(screen, id))).toEqual([false, false, false]);
        expect(reads()).toEqual([]);
    });

    it('say which one cannot be shown and keep the other one and the details', async () => {
        boundary.readPicture.mockImplementation(async (address) => address.startsWith('second-before') ? null : Uint8Array.of(137, 80, 78, 71));
        const screen = await open({ pictures: [undefined, pair('second')], openId: SECOND });
        await seen(screen, 'experiment-picture-before-unavailable');
        await seen(screen, 'experiment-picture-after');
        expect([has(screen, 'experiment-picture-before'), has(screen, 'experiment-picture-after-unavailable')]).toEqual([false, false]);
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        expect(screen.getTextContent()).toContain('Less to load');
    });

    it('keep their own proportions in frames of one size, held before a picture arrives', async () => {
        let arrive = () => {};
        const held = new Promise<void>((resolve) => { arrive = resolve; });
        boundary.readPicture.mockImplementation(async () => { await held; return Uint8Array.of(137, 80, 78, 71); });
        const screen = await open({ pictures: [undefined, pair('second', 1200)], openId: SECOND });
        await seen(screen, 'experiment-pictures-details');
        const shapes = () => {
            const ratios = screen.root.findAll(({ props }) => props.testID === 'experiment-pictures-details')[0]!
                .findAll(({ type, props }) => typeof type === 'string' && JSON.stringify(props.style ?? null).includes('aspectRatio'))
                .flatMap(({ props }) => [props.style].flat(5)).flatMap((style) => typeof style?.aspectRatio === 'number' ? [Number(style.aspectRatio.toFixed(3))] : []);
            return [...new Set(ratios)].sort();
        };
        const before = shapes();
        arrive();
        await seen(screen, 'experiment-picture-before');
        // The frames don't change; inside them each picture stands in the size it was given.
        expect(before).toHaveLength(1);
        expect(shapes()).toEqual(expect.arrayContaining([...before, Number((390 / 844).toFixed(3)), Number((390 / 1200).toFixed(3))]));
    });
});
