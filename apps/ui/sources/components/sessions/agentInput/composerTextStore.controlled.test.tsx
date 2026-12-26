import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createComposerTextStore, useComposerTextSource, useComposerTextValue, type ComposerTextSource } from './composerTextStore';
import { usePermissionRedirectDraftPresent, type MountedPermissionComposer } from '../composer/sessionPermissionComposer';

afterEach(standardCleanup);

it('publishes controlled text to its memoized input leaf in the parent commit', async () => {
    let commits = 0;
    let setText: React.Dispatch<React.SetStateAction<string>> | undefined;
    const Leaf = React.memo(function Leaf({ source }: { source: ComposerTextSource }) {
        return React.createElement('ComposerText', { value: useComposerTextValue(source) });
    });
    function Controlled() {
        const [text, update] = React.useState('Initial prompt');
        setText = update;
        const source = useComposerTextSource(text);
        return <React.Profiler id="controlled-text" onRender={() => { commits += 1; }}>
            <Leaf source={source} />
        </React.Profiler>;
    }
    const screen = await renderScreen(<Controlled />);
    commits = 0;
    await act(async () => { setText!('Edited prompt'); });
    expect(screen.root.findByType('ComposerText').props.value).toBe('Edited prompt');
    expect(commits).toBe(1);
});

it('computes draft presence once per text update for multiple permission cards', async () => {
    const textSource = createComposerTextStore('');
    const composer: MountedPermissionComposer = { kind: 'mounted', sessionId: 's1', targets: [], textSource,
        readRedirectDraftPresent: textSource.getHasText, attachmentState: 'ready', uploadingAttachmentCount: 0, recoveringDelivery: false, redirect() {} };
    const payload = ` ${'Draft guidance '.repeat(512)} `;
    const originalTrim = String.prototype.trim;
    let payloadTrims = 0;
    const trim = vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
        if (this === payload) payloadTrims += 1;
        return originalTrim.call(this);
    });
    function Card({ id }: { id: string }) {
        return React.createElement('PermissionDraftPresence', { id, present: usePermissionRedirectDraftPresent(composer) });
    }
    try {
        const screen = await renderScreen(<><Card id="one" /><Card id="two" /><Card id="three" /></>);
        const presence = () => screen.root.findAllByType('PermissionDraftPresence').map(node => node.props.present);
        expect(presence()).toEqual([false, false, false]);
        await act(async () => { textSource.setPrompt(payload); });
        expect(presence()).toEqual([true, true, true]);
        expect(payloadTrims).toBe(1);
        await act(async () => { textSource.setPrompt(' \n '); });
        expect(presence()).toEqual([false, false, false]);
    } finally {
        trim.mockRestore();
    }
});
