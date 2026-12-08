import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));
const modal = vi.hoisted(() => ({ show: null as null | ((...args: unknown[]) => unknown) }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock();
    modal.show = mock.spies.show as never;
    return mock.module;
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const CODE = 'c'.repeat(32);

describe('SupporterCodeSheet', () => {
    beforeEach(() => {
        resetAccountPlanResourceForTests();
        upsertAndActivateServer({ serverUrl: 'https://self-hosted.example.test' });
    });
    afterEach(resetRuntimeFetch);

    it('explains a malformed code in place without asking any server, and Cancel closes it', async () => {
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            requests.push(String(input));
            return Response.json({});
        });
        const onClose = vi.fn();
        const { SupporterCodeSheet } = await import('./SupporterCodeSheet');
        const screen = await renderScreen(<SupporterCodeSheet onClose={onClose} profileName={null} />);

        await act(async () => { screen.root.find((node) => node.props.testID === 'supporter-code-input' && typeof node.props.onChangeText === 'function').props.onChangeText('not-a-code'); });
        await screen.pressByTestIdAsync('supporter-code-apply');
        await flush();
        expect(screen.findAllByTestId('supporter-code-error').length).toBeGreaterThan(0);
        expect(requests).toEqual([]);

        await screen.pressByTestIdAsync('supporter-code-cancel');
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('settles a real code on this account, then closes into the thank-you', async () => {
        const writes: unknown[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/supporter/lookup')) {
                return Response.json({ number: 12, kind: 'supporter_once', grantedAt: 1, recurringActive: false, revokedAt: null });
            }
            if (url.endsWith('/v1/account/supporter') && init?.method === 'PUT') {
                writes.push(JSON.parse(String(init.body)));
                return Response.json({ ok: true });
            }
            // The server's health probe and the plan re-read that follows a settled code.
            return Response.json({});
        });
        const onClose = vi.fn();
        const { SupporterCodeSheet } = await import('./SupporterCodeSheet');
        const screen = await renderScreen(<SupporterCodeSheet onClose={onClose} profileName={null} />);

        await act(async () => { screen.root.find((node) => node.props.testID === 'supporter-code-input' && typeof node.props.onChangeText === 'function').props.onChangeText(`  ${CODE.toUpperCase()}  `); });
        (modal.show as unknown as { mockClear: () => void }).mockClear();
        await screen.pressByTestIdAsync('supporter-code-apply');
        // Lookup on Cloud, the write here, then the plan re-read: several round trips.
        await vi.waitFor(async () => {
            await flush();
            expect(onClose).toHaveBeenCalled();
        });

        expect(writes).toEqual([expect.objectContaining({ code: CODE })]);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(modal.show).toHaveBeenCalledTimes(1);
        expect(screen.findAllByTestId('supporter-code-error')).toHaveLength(0);
    });
});
