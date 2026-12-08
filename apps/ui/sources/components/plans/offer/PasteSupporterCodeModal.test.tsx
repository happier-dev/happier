import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { CustomModalChromeConfig } from '@/modal';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import { PasteSupporterCodeModal } from './PasteSupporterCodeModal';

const CODE = 'ab12'.repeat(8);
const facts = { number: 9, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null };
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('PasteSupporterCodeModal', () => {
    let lookups: string[] = [];
    let stored: unknown[] = [];

    beforeEach(async () => {
        resetAccountPlanResourceForTests();
        await upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
        lookups = [];
        stored = [];
        // Happier Cloud's lookup and this server's own record are the network boundary.
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/lookup')) {
                const { code } = JSON.parse(String(init?.body)) as { code: string };
                lookups.push(code);
                return code === CODE ? Response.json(facts) : Response.json({ error: 'not_found' }, { status: 404 });
            }
            if (url.endsWith('/v1/account/supporter') && init?.method === 'PUT') {
                stored.push(JSON.parse(String(init.body)));
                return Response.json({ ok: true });
            }
            // Reachability probes and anything else the transport asks for.
            return Response.json({});
        });
    });
    afterEach(() => resetRuntimeFetch());

    it('applies a pasted code and closes, and says why a wrong one cannot apply without leaving the field', async () => {
        const onClose = vi.fn();
        let chrome: CustomModalChromeConfig | null = null;
        const screen = await renderScreen(<PasteSupporterCodeModal onClose={onClose} setChrome={(next) => { chrome = next; }} />);
        const field = () => screen.root.find((node) => node.props.testID === 'paste-supporter-code-input' && typeof node.props.onChangeText === 'function');
        // The footer's Apply lives in the card chrome the modal host draws.
        const pressApply = async () => {
            const footer = await renderScreen(<>{(chrome as { footer?: React.ReactNode } | null)?.footer}</>);
            await footer.pressByTestIdAsync('paste-supporter-code-apply');
            await flush();
        };

        await act(async () => { field().props.onChangeText('not a code'); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(lookups).toEqual([]);
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => { field().props.onChangeText('cd34'.repeat(8)); });
        await pressApply();
        expect(field().props.error).toBeTruthy();
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => { field().props.onChangeText(CODE); });
        await pressApply();
        expect(stored).toEqual([{ code: CODE, facts }]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
