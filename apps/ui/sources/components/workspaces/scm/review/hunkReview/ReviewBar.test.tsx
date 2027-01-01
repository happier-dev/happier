/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { ReviewBar } from './ReviewBar';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const textOf = (node: { props: { children?: unknown } }) => [node.props.children].flat().join('');

describe('ReviewBar (phone review, lab rvp)', () => {
    let portal: ReturnType<typeof installReactDomPortalBoundaryForTests>;
    beforeEach(() => { portal = installReactDomPortalBoundaryForTests(); });
    afterEach(() => { portal.restore(); });

    it('P4: pressing unavailable Discard reveals its reason and leaves Keep working', async () => {
        const keep = vi.fn();
        const discard = vi.fn();
        const reason = 'Individual changes cannot be discarded in untracked files.';
        const screen = await renderScreen(<ReviewBar current={2} total={3} onPrevious={() => {}} onNext={() => {}}
            onKeep={keep} onDiscard={discard} discardDisabledReason={reason} />);
        const discardButton = screen.findByTestId('review-bar-discard')!;
        expect(discardButton.props).toMatchObject({ accessibilityState: { disabled: true }, accessibilityHint: reason });
        expect(screen.findByTestId('review-bar-discard-tooltip')).toBeNull();

        await act(async () => discardButton.props.onPress?.());

        expect(discard).not.toHaveBeenCalled();
        expect(screen.findByTestId('review-bar-discard-tooltip')?.props.label).toBe(reason);
        expect(screen.tree.findByProps({ testID: 'review-bar-keep' }).props.disabled).toBe(false);
        await screen.pressByTestIdAsync('review-bar-keep');
        expect(keep).toHaveBeenCalledTimes(1);
        // An added-file hunk offers no Discard at all; omission is distinct from disabled-with-reason.
        await screen.update(<ReviewBar current={2} total={3} onKeep={keep} />);
        expect(screen.tree.findAllByProps({ testID: 'review-bar-discard' })).toHaveLength(0);
        expect(screen.tree.findByProps({ testID: 'review-bar-keep' }).props.disabled).toBe(false);
    });
    it('reveals the Keep refusal from the unavailable phone control', async () => {
        const keep = vi.fn();
        const screen = await renderScreen(<ReviewBar current={2} total={3} onPrevious={() => {}} onNext={() => {}}
            onKeep={keep} onDiscard={() => {}} keepDisabledReason="Keep needs the original machine"
            discardDisabledReason="Discard needs the original machine" />);

        await act(async () => screen.findByTestId('review-bar-keep')?.props.onPress?.());

        expect(keep).not.toHaveBeenCalled();
        expect(screen.findByTestId('review-bar-keep-tooltip')?.props.label)
            .toBe('Keep needs the original machine');
    });
    it('P2: the completion names the file Next file opens', async () => {
        const next = vi.fn();
        const screen = await renderScreen(<ReviewBar current={0} total={1} complete={{ nextFileName: 'stageNotes.ts', onNextFile: next }} />);
        expect(textOf(screen.tree.findByProps({ testID: 'review-bar-next-file-name' }))).toContain('stageNotes.ts');
        await screen.pressByTestIdAsync('review-bar-next-file');
        expect(next).toHaveBeenCalledTimes(1);
        const done = await renderScreen(<ReviewBar current={0} total={1} complete={{ nextFileName: null }} />);
        expect(done.tree.findAllByProps({ testID: 'review-bar-next-file' })).toHaveLength(0);
        expect(done.tree.findAllByProps({ testID: 'review-bar-next-file-name' })).toHaveLength(0);
    });
});
