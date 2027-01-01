// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ComposerRefV1 } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it } from 'vitest';

import { buildTriageEntryDetailLaunchInput } from '../../composer/entryDetailLaunchInput.js';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';
import { useTriageRetainedEntryDetailLaunchV1 } from './retainedComposerOrigin.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COMPOSER = Object.freeze({ kind: 'session', sessionId: 'session-a' }) as ComposerRefV1;
const LAUNCHED = testkitEntryRef({ entryId: '17' });
const OTHER = testkitEntryRef({ entryId: '18' });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
    act(() => { root?.unmount(); });
    container?.remove();
    root = null;
    container = null;
});

type Props = Readonly<{
    launch: ReturnType<typeof buildTriageEntryDetailLaunchInput> | undefined;
    selectedEntryRef: TriageEntryRefV1 | null;
}>;

function render(initial: Props): Readonly<{
    origin: () => ComposerRefV1 | null;
    update: (next: Props) => Promise<void>;
    /** Value rendered during each commit, oldest first. */
    renderedOrigins: () => readonly (ComposerRefV1 | null)[];
}> {
    let current: ComposerRefV1 | null = null;
    const rendered: Array<ComposerRefV1 | null> = [];

    function Harness(props: Props): React.ReactElement {
        current = useTriageRetainedEntryDetailLaunchV1(props)?.originComposer ?? null;
        rendered.push(current);
        return <span>{current === null ? 'none' : 'bound'}</span>;
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => { root?.render(<Harness {...initial} />); });

    return {
        origin: () => current,
        update: async (next) => {
            rendered.length = 0;
            await act(async () => { root?.render(<Harness {...next} />); });
        },
        renderedOrigins: () => rendered,
    };
}

describe('useTriageRetainedEntryDetailLaunchV1', () => {
    it('still answers for the launched entry after the host retires the launch', async () => {
        // The deciding case. The host retires a delivered launch the moment the
        // page's own location moves, which is the same moment the launch is
        // adopted — so an address read straight off the prop is absent for the
        // entire life of the detail it opened.
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: COMPOSER,
            }),
            selectedEntryRef: LAUNCHED,
        });
        expect(harness.origin()).toEqual(COMPOSER);

        await harness.update({ launch: undefined, selectedEntryRef: LAUNCHED });

        expect(harness.origin()).toEqual(COMPOSER);

        await harness.update({ launch: undefined, selectedEntryRef: null });
        await harness.update({ launch: undefined, selectedEntryRef: LAUNCHED });

        expect(harness.renderedOrigins()).toEqual([null]);
    });

    it('answers for no other entry than the one the composer opened', async () => {
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: COMPOSER,
            }),
            selectedEntryRef: LAUNCHED,
        });
        expect(harness.origin()).toEqual(COMPOSER);

        await harness.update({ launch: undefined, selectedEntryRef: OTHER });

        expect(harness.origin()).toBeNull();
    });

    it('holds nothing for an app-origin open', async () => {
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
            }),
            selectedEntryRef: LAUNCHED,
        });

        expect(harness.origin()).toBeNull();
    });

    it('derives the Composer origin in the very commit that delivers the launch', async () => {
        // The deciding derivation case: the origin is a fact of the open the
        // reader just performed, not one commit later.
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: COMPOSER,
            }),
            selectedEntryRef: LAUNCHED,
        });

        expect(harness.renderedOrigins()[0]).toEqual(COMPOSER);
    });

    it('never renders the previous Composer for the commit that opens from another Composer', async () => {
        const composerB = Object.freeze({ kind: 'session', sessionId: 'session-b' }) as ComposerRefV1;
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: COMPOSER,
            }),
            selectedEntryRef: LAUNCHED,
        });
        expect(harness.origin()).toEqual(COMPOSER);

        await harness.update({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: composerB,
            }),
            selectedEntryRef: LAUNCHED,
        });

        expect(harness.renderedOrigins().length).toBeGreaterThan(0);
        expect(harness.renderedOrigins().every((origin) => origin === composerB)).toBe(true);
        expect(harness.origin()).toEqual(composerB);
    });

    it('clears a retained Composer origin the moment a same-entry app launch arrives, and keeps it cleared', async () => {
        const harness = render({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
                originComposer: COMPOSER,
            }),
            selectedEntryRef: LAUNCHED,
        });
        expect(harness.origin()).toEqual(COMPOSER);

        await harness.update({
            launch: buildTriageEntryDetailLaunchInput({
                entryRef: LAUNCHED,
                sourceInstance: { source: LAUNCHED.source, sourceInstanceId: 'instance-a' },
            }),
            selectedEntryRef: LAUNCHED,
        });

        // The app-origin open replaced the open's origin fact: the earlier
        // Composer never renders for that commit and does not return after
        // the launch retires.
        expect(harness.renderedOrigins().length).toBeGreaterThan(0);
        expect(harness.renderedOrigins().every((origin) => origin === null)).toBe(true);

        await harness.update({ launch: undefined, selectedEntryRef: LAUNCHED });
        expect(harness.origin()).toBeNull();
    });
});
