/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionShellCommonModuleMocks } from '../sessionShellTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'span', Octicons: 'span' }));
vi.mock('expo-image', () => ({ Image: 'img' }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installSessionShellCommonModuleMocks({
    reactNative: async () => await vi.importActual('react-native-web'),
});

const { SessionPaneHeader } = await import('./SessionPaneHeader');
const { storage } = await import('@/sync/domains/state/storage');
const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
const { serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const { createSessionMetadataHttpBoundary } = await import('@/dev/testkit/harness/sessionMetadataHttpBoundary');
const syncRuntime = await import('@/sync/sync');
// Collect the lazy Action graph before timing the Home's held response.
await import('@/sync/ops/actions/defaultActionExecutor');

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let releaseHeldWrite: (() => void) | undefined;

const byTestId = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
const input = () => byTestId('session-header-title-input') as HTMLInputElement | null;
const trigger = () => byTestId('session-header-title');

async function beginEditing() {
    const title = trigger();
    if (!title) throw new Error('missing title trigger');
    await act(async () => { title.focus(); title.click(); });
    await vi.waitFor(() => expect(input()).not.toBeNull());
}

describe('SessionPaneHeader inline title (DOM keyboard)', () => {
    beforeEach(async () => {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await act(async () => {
            root.render(<SessionPaneHeader title="Fix settings modal remount" rename={{ sessionId: 'session-a', serverId: null }} />);
        });
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        container.remove();
        releaseHeldWrite?.();
        releaseHeldWrite = undefined;
        await home?.dispose();
        home = undefined;
        storage.setState(storage.getInitialState(), true);
    });

    it('exposes the rendered header, title and facts as independent theme parts', async () => {
        await act(async () => {
            root.render(<SessionPaneHeader title="Fix settings modal remount" subtitle="app · Development machine" showBackButton={false} />);
        });
        const part = (name: string) => container.querySelector<HTMLElement>(
            `[data-surface="chat-header"][data-part="${name}"][data-state="default"]`,
        );
        expect(part('root')).not.toBeNull();
        expect(part('title')?.textContent).toBe('Fix settings modal remount');
        expect(part('facts')?.textContent).toContain('app · Development machine');
    });

    it('names the Session page with a level-one heading that holds the rename control (C77)', () => {
        // Session at 1440 (11-17): the title was a heading inside its rename button, whose children a screen reader
        // flattens, and it read as level 2, so the page had no level-one heading (axe page-has-heading-one).
        const title = trigger()!;
        expect(title.closest('[role="heading"]')?.getAttribute('aria-level')).toBe('1');
        expect(title.querySelector('[role="heading"]')).toBeNull();
    });

    it('returns keyboard focus to the title after Escape, Cancel and an unchanged save', async () => {
        await beginEditing();
        await act(async () => {
            input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => expect(input()).toBeNull());
        expect(document.activeElement).toBe(trigger());

        await beginEditing();
        const cancel = byTestId('session-header-title-cancel');
        if (!cancel) throw new Error('missing cancel');
        await act(async () => { cancel.focus(); cancel.click(); });
        await vi.waitFor(() => expect(input()).toBeNull());
        expect(document.activeElement).toBe(trigger());

        await beginEditing();
        await act(async () => {
            input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => expect(input()).toBeNull());
        expect(document.activeElement).toBe(trigger());
    });

    it.each([
        { typeAgain: false, accepted: true },
        { typeAgain: true, accepted: true },
        { typeAgain: false, accepted: false },
    ])('settles a title save (newer typing: $typeAgain, accepted: $accepted)', async ({ typeAgain, accepted }) => {
        // The Home already has a current display projection, so opening the Session
        // does not issue a background metadata backfill while we hold its rename.
        const boundary = createSessionMetadataHttpBoundary(() => ({}));
        const session = createPlainSessionWithDisplayRecordFixture({ id: 'session-a',
            metadata: { path: '/repo', host: 'test', name: 'Fix settings modal remount' } });
        boundary.replaceSession(session.id, session);
        const writeAcknowledgement = new Promise<void>(resolve => { releaseHeldWrite = resolve; });
        let writeIssued = false;
        let holdRenameWrite = false;
        let acknowledgementStatus: number | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://title-focus.test', serverIdentityId: 'srv_title_focus', accountId: 'account-a', currentAccount: true }],
            route: async request => {
                const renameWrite = holdRenameWrite && request.method === 'PATCH' && request.path === '/v2/sessions/session-a';
                if (renameWrite) {
                    writeIssued = true;
                    await writeAcknowledgement;
                    if (!accepted) {
                        acknowledgementStatus = 403;
                        return Response.json({ error: 'rename_refused' }, { status: 403 });
                    }
                }
                const response = boundary.handle(request.url, { method: request.method, body: JSON.stringify(request.body) })
                    ?? (request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined);
                if (renameWrite) acknowledgementStatus = response?.status;
                return response;
            } });
        const server = home.homes.a!;
        await act(async () => {
            await syncRuntime.sync.refreshSessions({ awaitSessionListHydration: true });
            await expect(syncRuntime.sync.ensureSessionVisibleForMessageRoute(session.id, {
                serverId: server.id,
                hydrateMessages: false,
            })).resolves.toMatchObject({ kind: 'available' });
            root.render(<SessionPaneHeader title="Fix settings modal remount" rename={{ sessionId: session.id, serverId: server.id }} />);
        });
        holdRenameWrite = true;
        await beginEditing();
        await act(async () => {
            const field = input()!;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Renamed session');
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const save = byTestId('session-header-title-save');
        if (!save) throw new Error('missing save');
        await act(async () => { save.focus(); save.click(); });
        await vi.waitFor(() => expect(writeIssued, byTestId('session-header-title-reason')?.textContent ?? undefined).toBe(true));
        expect(input()?.value).toBe('Renamed session');
        expect(boundary.writes).toEqual([]);
        if (typeAgain) {
            await act(async () => {
                const field = input()!;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'My corrected title');
                field.dispatchEvent(new Event('input', { bubbles: true }));
            });
            expect(input()?.value).toBe('My corrected title');
        }
        await act(async () => { releaseHeldWrite!(); });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(acknowledgementStatus).toBe(accepted ? 200 : 403);
            const reason = byTestId('session-header-title-reason')?.textContent;
            if (!accepted) {
                expect(reason).toBeTruthy();
                expect(input()?.value).toBe('Renamed session');
            } else if (typeAgain) {
                expect(input()?.value, reason ?? undefined).toBe('My corrected title');
                expect(byTestId('session-header-title-save')?.getAttribute('aria-busy')).not.toBe('true');
            } else {
                expect(input(), reason ?? undefined).toBeNull();
            }
        });
        expect(boundary.writes).toEqual(accepted ? [session.id] : []);
        if (typeAgain) {
            const nextSave = byTestId('session-header-title-save');
            if (!nextSave) throw new Error('missing save for the corrected draft');
            await act(async () => { nextSave.click(); });
            await vi.waitFor(() => expect(input()).toBeNull());
            expect(boundary.writes).toEqual([session.id, session.id]);
        }
        if (accepted) expect(document.activeElement).toBe(trigger());
    });
});
