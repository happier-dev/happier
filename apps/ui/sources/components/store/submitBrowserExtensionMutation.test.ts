import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createModalModuleMock } from '@/dev/testkit/mocks/modal';

const dialogs = vi.hoisted(() => ({ show: vi.fn(), confirm: vi.fn() }));
vi.mock('@/modal', async () => createModalModuleMock({ spies: dialogs }).module);

const shown = { permissions: ['storage'], hostPermissions: ['https://example.com/*'] };
const review = { version: '1.1', ...shown };
const extensionId = 'a'.repeat(32);
const updated = { status: 'updated', restartRequired: true, entry: { profileId: 'work', restartRequired: true, extension: {
    id: extensionId, name: 'Passwords', ...review, enabled: true, directory: '/browser/extensions/passwords',
    source: { kind: 'webStore', extensionId } } } };

/** The Machine's browser service answers the Action; everything above it is real. */
async function add(params: Readonly<{ shownPermissions?: typeof shown; needsReview: object; opensBeforeInstall?: boolean }>) {
    const { submitBrowserExtensionMutation } = await import('./submitBrowserExtensionMutation');
    const requests: Record<string, unknown>[] = [];
    const outcome = submitBrowserExtensionMutation({
        actionId: 'browser.extensions.install', machineId: 'machine-a',
        input: { machineId: 'machine-a', profileId: 'work', source: { kind: 'webStore', extensionId } },
        execute: async (_actionId, input) => {
            const request = input as Record<string, unknown>;
            requests.push(request);
            if (requests.length === 1) return { ok: true, result: { status: 'needs_review', ...params.needsReview } };
            if (params.opensBeforeInstall && !request.restartConfirmed) {
                return { ok: true, result: { status: 'needs_restart_confirmation', profileId: 'work' } };
            }
            return { ok: true, result: updated };
        },
        signal: new AbortController().signal, confirmText: 'Add',
        ...(params.shownPermissions ? { shownPermissions: params.shownPermissions } : {}),
    });
    return { requests, outcome };
}

describe('adding a browser extension', () => {
    beforeEach(() => { dialogs.show.mockReset(); dialogs.confirm.mockReset(); });
    afterEach(() => vi.resetModules());

    it('installs at the first press when its page already showed what it can access', async () => {
        const { requests, outcome } = await add({ shownPermissions: shown, needsReview: { review } });
        await expect(outcome).resolves.toEqual({ ok: true });
        expect(requests[1]).toMatchObject({ reviewedPermissions: review });
        expect(dialogs.show).not.toHaveBeenCalled();
        expect(dialogs.confirm).not.toHaveBeenCalled();
        // The form closes and the listing keeps its Add for other profiles, so a notice says where it went.
        const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
        expect(readPresentationNotices().at(-1)?.message).toMatch(/Passwords.*work/);
    });

    it('still asks before it closes the pages of a running browser', async () => {
        dialogs.confirm.mockResolvedValue(false);
        const { requests, outcome } = await add({ shownPermissions: shown, needsReview: { review, restartRequired: true } });
        await expect(outcome).resolves.toEqual({ ok: false, cancelled: true });
        expect(dialogs.confirm).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(1);
    });

    it('asks once before closing tabs opened after the access review and stops when declined', async () => {
        await import('./StoreSoftwareReview');
        dialogs.confirm.mockResolvedValue(false);
        const { requests, outcome } = await add({ needsReview: { review }, opensBeforeInstall: true });
        await vi.waitFor(() => expect(dialogs.show).toHaveBeenCalledTimes(1));
        expect(dialogs.show.mock.calls[0]![0]).toMatchObject({ props: { restartRequired: false } });
        dialogs.show.mock.calls[0]![0].props.onDecision(true);
        await expect(outcome).resolves.toEqual({ ok: false, cancelled: true });
        expect(dialogs.confirm).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(2);
    });

    it.each([
        ['the package asks for more than its page said', shown, { ...review, permissions: ['storage', 'tabs'] }],
        ['its page could not say', undefined, review],
    ])('shows the access once when %s', async (_name, shownPermissions, actual) => {
        await import('./StoreSoftwareReview');
        const { requests, outcome } = await add({ shownPermissions, needsReview: { review: actual } });
        await vi.waitFor(() => expect(dialogs.show).toHaveBeenCalledTimes(1));
        expect(dialogs.show.mock.calls[0]![0]).toMatchObject({ props: { review: actual } });
        dialogs.show.mock.calls[0]![0].props.onDecision(true);
        await expect(outcome).resolves.toEqual({ ok: true });
        expect(requests[1]).toMatchObject({ reviewedPermissions: actual });
    });
});
