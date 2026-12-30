import { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { SessionsService } from '@happier-dev/plugin-sdk/sessions';
import { activate, activateAccount, manifest } from '../../manifest.js';

import { REGISTRY_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries/registryActionsV1';
import { PROJECT_SOURCE_READ_ACTION_ID_V1, REGISTRY_ITEMS_LIST_ACTION_ID_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { freezePublishedDesignSystemV1 } from '../../artifacts/publishedDesignContentV1.js';
import { blendDesignSystem } from '../../sources/blendDesignSystem.js';
import type { DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import { designSourceActions } from '../../actions/designSourceActions.js';
import { DesignRegistryBrowser } from './DesignRegistryBrowser.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import { sayRefusedDesignActions } from '../designMessages.js';
import { blendDesignReferences, DesignSystemCreate, readBlendResult, repoReference, type DesignBlendOutcome, type ExecuteDesignAction } from './DesignSystemCreate.js';
import { ProjectDesignSystemFlow } from './ProjectDesignSystemFlow.js';
import { routeDesignDrop, websiteReference, type DesignReference } from './designSystemsModel.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const repoEvidence = extractDesignEvidence({ source: 'repo', locator: 'session:s1/checkout', revision: 'r1',
    tokensCss: ':root{--background:#FBFAF8;--foreground:#1F1E1C;--primary:#C4471F;--primary-foreground:#FFFFFF;--radius:8px}' });
const registryItem = { item: { summary: { sourceId: 'catalog', itemId: 'design', kind: 'designSystem', title: 'Catalog design', version: 'a'.repeat(40) },
    payload: { kind: 'designSystem', itemId: 'design', state: 'ready', files: [], designMarkdown: '# Catalog design', tokensCss: ':root { --primary: #112233; }',
        ref: { kind: 'gitTree', repo: 'example/catalog', path: 'design', commit: 'a'.repeat(40), treeSha: 'b'.repeat(40) } }, fetchedAt: 1 } };
const registryEvidence = extractDesignEvidence({ source: 'registry', locator: 'example/catalog#design', revision: 'a'.repeat(40),
    designMarkdown: '# Catalog design', tokensCss: ':root { --primary: #112233; }' });
const siteEvidence = extractDesignEvidence({ source: 'website', locator: 'https://ledgerline.app', revision: 'r2',
    observedTokens: { '--background': '#FFFFFF', '--foreground': '#16181D', '--primary': '#4C5BD4' } });

function render(node: React.ReactNode) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    const button = (name: string) => [...container.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent)?.includes(name))!;
    return { container, button, render: () => act(async () => root.render(node)), unmount: () => act(async () => root.unmount()) };
}
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
const homeSessions = {
    sessions: [{ id: 'browser', serverId: 'home', title: 'Browser', active: true, presence: null, updatedAt: 1 }],
    nextCursor: null,
};

describe('Design system sources and the run', () => {
    it('finishes reading the first window before starting another on its source Session', async () => {
        const pending = Promise.withResolvers<void>();
        const captures: number[] = [];
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === 'session.list') return homeSessions;
            if (id === DESIGN_ACTION_IDS.extract) {
                const { windowId } = input as { windowId: number };
                captures.push(windowId);
                if (windowId === 1) await pending.promise;
                return { evidence: siteEvidence };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const references = [1, 2].map(windowId => ({ id: String(windowId), kind: 'window' as const, name: String(windowId), detail: 'Window',
            input: { kind: 'window', machineId: 'machine', displayId: 'display', pid: 7, windowId } }));
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            initialReferences={references} phone={false} onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            await act(async () => view.button('Extract').click());
            expect(captures).toEqual([1]);
            await act(async () => pending.resolve());
            expect(captures).toEqual([1, 2]);
        } finally { pending.resolve(); await view.unmount(); }
    });

    it('binds a website reference from Home to a Session on the same Home', async () => {
        const reads: unknown[] = [];
        const row = (id: string, serverId: string) => ({ id, serverId, title: id, active: true, presence: null, updatedAt: 1 });
        const executeAction: ExecuteDesignAction = async (id, input, options) => {
            if (id === 'session.list') {
                expect(input).toEqual({});
                return { sessions: [row('foreign', 'other-home'), row('browser', 'home')], nextCursor: null };
            }
            if (id === DESIGN_ACTION_IDS.extract) {
                reads.push({ input, address: options.sessionAddress });
                return { evidence: siteEvidence };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={true} initialReferences={[websiteReference(new URL('https://ledgerline.app'))]}
            onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            await flush();
            await act(async () => view.button('Extract').click());
            expect(reads).toEqual([{ input: { kind: 'website', url: 'https://ledgerline.app/', viewId: expect.any(String), sessionId: 'browser' },
                address: { serverId: 'home', sessionId: 'browser' } }]);
        } finally { await view.unmount(); }
    });

    it('retries the first source Session page after a failed lookup', async () => {
        let failed = false;
        const executeAction: ExecuteDesignAction = async id => {
            if (id !== 'session.list') throw new Error(id);
            if (!failed) { failed = true; throw new Error('Lookup unavailable'); }
            return homeSessions;
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            initialReferences={[websiteReference(new URL('https://ledgerline.app'))]} phone={false} onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            expect(view.container.querySelector('[role="alert"]')).not.toBeNull();
            expect(view.button('Retry')).toBeDefined();
            await act(async () => view.button('Retry').click());
            expect(view.container.querySelector<HTMLSelectElement>('select[aria-label="Source Session"]')?.value).toBe('browser');
        } finally { await view.unmount(); }
    });

    it('sends Website and Window to the selected Session in this Project', async () => {
        const project = { serverId: 'home', projectKey: 'checkout' };
        const captures: unknown[] = [];
        const row = (id: string, serverId: string) => ({ id, serverId, title: id, active: true, presence: null, updatedAt: 1 });
        const executeAction: ExecuteDesignAction = async (id, input, options) => {
            if (id === 'session.list') {
                expect(input).toEqual({ project });
                return { sessions: [row('other-home', 'foreign'), row('editor', 'home'), row('reviewer', 'home')], nextCursor: null };
            }
            if (id === DESIGN_ACTION_IDS.extract) {
                captures.push({ input, address: (options as { sessionAddress?: unknown }).sessionAddress });
                return { evidence: siteEvidence };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const website = websiteReference(new URL('https://ledgerline.app'));
        const window = { id: 'window', kind: 'window', name: 'App window', detail: 'Window',
            input: { kind: 'window', machineId: 'project-machine', displayId: 'display', pid: 1, windowId: 1 } } as const;
        const view = render(<DesignSystemCreate serverId="home" project={project} executeAction={executeAction} signal={new AbortController().signal} phone={false}
            initialReferences={[website, window]} onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            await flush();
            const select = view.container.querySelector<HTMLSelectElement>('select[aria-label="Source Session"]')!;
            expect([...select.options].map(option => option.value)).toEqual(['', 'editor', 'reviewer']);
            await act(async () => { select.value = 'reviewer'; select.dispatchEvent(new Event('change', { bubbles: true })); });
            await act(async () => view.button('Extract & blend').click());
            expect(captures).toEqual([
                { input: { kind: 'website', url: 'https://ledgerline.app/', viewId: expect.any(String), sessionId: 'reviewer' },
                    address: { serverId: 'home', sessionId: 'reviewer' } },
                { input: { ...window.input, sessionId: 'reviewer' }, address: { serverId: 'home', sessionId: 'reviewer' } },
            ]);
        } finally { await view.unmount(); }
    });

    it.each(['Home', 'Project'] as const)('picks one window from %s on the chosen source Session’s Machine and reads it through that Session', async (surface) => {
        const project = surface === 'Project' ? { serverId: 'home', projectKey: 'checkout' } : undefined;
        const listed: unknown[] = [];
        const captures: unknown[] = [];
        // The mounted UI's session.list rows carry each Session's Machine (projectSessionSummaryV1); a Session the
        // person can see without a Machine has no field.
        const row = (id: string, machineId?: string) => ({ id, serverId: 'home', title: id, active: true, presence: null, updatedAt: 1,
            ...(machineId ? { machineId } : {}) });
        const executeAction: ExecuteDesignAction = async (id, input, options) => {
            if (id === 'session.list') {
                expect(input).toEqual(project ? { project } : {});
                return { sessions: [row('laptop-session', 'laptop'), row('cloud-session', project ? 'different-machine' : undefined)], nextCursor: null };
            }
            if (id === 'computer.targets.list') {
                listed.push({ input, address: options.sessionAddress });
                return { targets: [{ target: { kind: 'window', displayId: 'display', pid: 7, windowId: 3 }, appName: 'Ledgerline' }] };
            }
            if (id === DESIGN_ACTION_IDS.extract) {
                captures.push({ input, address: (options as { sessionAddress?: unknown }).sessionAddress });
                return { evidence: siteEvidence };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" {...(project ? { project, machineId: 'laptop' } : {})} executeAction={executeAction} signal={new AbortController().signal}
            phone={false} onClose={() => undefined} onBlended={() => undefined} />);
        const choose = async (sessionId: string) => {
            const select = view.container.querySelector<HTMLSelectElement>('select[aria-label="Source Session"]')!;
            await act(async () => { select.value = sessionId; select.dispatchEvent(new Event('change', { bubbles: true })); });
            await flush();
        };
        try {
            await view.render();
            await act(async () => view.button('App on this Machine').click());
            await flush();
            // The Session comes first; no window is listed before it is chosen.
            expect(view.container.querySelector('select[aria-label="Source Session"]')).not.toBeNull();
            expect(listed).toEqual([]);
            await choose('cloud-session');
            expect(listed).toEqual([]);
            expect(view.container.querySelector('[role="group"][aria-label="Open windows"]')).toBeNull();
            await choose('laptop-session');
            expect(listed).toEqual([{ input: { machineId: 'laptop' }, address: { serverId: 'home', sessionId: 'laptop-session' } }]);
            await act(async () => view.button('Ledgerline').click());
            await act(async () => view.button('Add').click());
            await act(async () => view.button('Extract').click());
            expect(captures).toEqual([{
                input: { kind: 'window', machineId: 'laptop', displayId: 'display', pid: 7, windowId: 3, sessionId: 'laptop-session' },
                address: { serverId: 'home', sessionId: 'laptop-session' },
            }]);
        } finally { await view.unmount(); }
    });

    it('reads identically numbered windows through the Sessions and Machines that listed them', async () => {
        const captured: unknown[] = [];
        const onBlended = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input, options) => {
            if (id === 'session.list') return { sessions: ['work', 'home'].map(machineId => ({
                id: machineId, machineId, serverId: 'home', title: machineId, active: true, presence: null, updatedAt: 1,
            })), nextCursor: null };
            if (id === 'computer.targets.list') return {
                targets: [{ target: { kind: 'window', displayId: 'display', pid: 7, windowId: 3 }, appName: 'Ledgerline' }],
            };
            if (id === DESIGN_ACTION_IDS.extract) {
                captured.push({ input, address: options.sessionAddress });
                return { evidence: extractDesignEvidence({ source: 'window', locator: `computer:${options.sessionAddress?.sessionId}`,
                    revision: 'observed-window', tokensCss: options.sessionAddress?.sessionId === 'work'
                        ? ':root { --primary: #123456; }' : ':root { --spacing-lg: 24px; }' }) };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={false} onClose={() => undefined} onBlended={onBlended} />);
        try {
            await view.render();
            for (const session of ['work', 'home']) {
                await act(async () => view.button('App on this Machine').click());
                const select = view.container.querySelector<HTMLSelectElement>('select[aria-label="Source Session"]')!;
                await act(async () => { select.value = session; select.dispatchEvent(new Event('change', { bubbles: true })); });
                const item = [...view.container.querySelectorAll<HTMLButtonElement>('.dss-drw button')]
                    .find(button => button.textContent?.includes('Ledgerline'))!;
                await act(async () => item.click());
                await act(async () => view.button('Add').click());
            }
            await act(async () => view.button('Extract').click());
            expect(captured).toEqual(['work', 'home'].map(session => ({
                input: { kind: 'window', machineId: session, displayId: 'display', pid: 7, windowId: 3, sessionId: session },
                address: { serverId: 'home', sessionId: session },
            })));
            expect(onBlended).toHaveBeenCalledWith(expect.objectContaining({
                evidence: ['work', 'home'].map(session => expect.objectContaining({ locator: `computer:${session}` })),
                result: expect.objectContaining({ system: expect.objectContaining({
                    provenance: ['work', 'home'].map(session => expect.objectContaining({ source: `computer:${session}`, revision: 'observed-window' })),
                }) }),
            }));
        } finally { await view.unmount(); }
    });

    it('finds a window on a later page of Source Sessions', async () => {
        const requests: unknown[] = [];
        const captures: unknown[] = [];
        const address = { serverId: 'home', sessionId: 'studio' };
        const row = (id: string, serverId: string, machineId: string) => ({
            id, serverId, machineId, title: id, active: true, presence: null, updatedAt: 1,
        });
        const executeAction: ExecuteDesignAction = async (id, input, options) => {
            if (id === 'session.list') {
                requests.push(input);
                return requests.length === 1
                    ? { sessions: [row('laptop', 'home', 'laptop-machine')], nextCursor: 'older', hasNext: true }
                    : { sessions: [row('studio', 'other-home', 'foreign-machine'), row('studio', 'home', 'studio-machine')], nextCursor: null, hasNext: false };
            }
            if (id === 'computer.targets.list') {
                return { targets: options.sessionAddress?.sessionId === address.sessionId && options.sessionAddress.serverId === address.serverId
                    ? [{ target: { kind: 'window', displayId: 'display', pid: 7, windowId: 3 }, appName: 'Pricing preview' }] : [] };
            }
            if (id === DESIGN_ACTION_IDS.extract) {
                captures.push({ input, address: options.sessionAddress });
                return { evidence: siteEvidence };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={false} onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            await act(async () => view.button('App on this Machine').click());
            const select = view.container.querySelector<HTMLSelectElement>('select[aria-label="Source Session"]')!;
            expect(select.value).toBe('laptop');
            expect(view.button('Pricing preview')).toBeUndefined();
            expect(requests).toEqual([{}]);
            expect(view.button('Load more')).toBeDefined();
            await act(async () => view.button('Load more').click());
            expect(requests).toEqual([{}, { cursor: 'older' }]);
            expect([...select.options].map(option => option.value)).toEqual(['laptop', 'studio']);
            expect(select.value).toBe('laptop');
            await act(async () => { select.value = 'studio'; select.dispatchEvent(new Event('change', { bubbles: true })); });
            await act(async () => view.button('Pricing preview').click());
            await act(async () => view.button('Add').click());
            await act(async () => view.button('Extract').click());
            expect(captures).toEqual([{
                input: { kind: 'window', machineId: 'studio-machine', displayId: 'display', pid: 7, windowId: 3, sessionId: 'studio' },
                address,
            }]);
        } finally { await view.unmount(); }
    });

    it.each(['drop', 'paste'] as const)('sends a screenshot from %s through the extraction and blend Actions', async eventType => {
        const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        const sessions = {
            current: null,
            async decodeImagePixels(image: { base64: string; mimeType: string }) {
                expect(image).toEqual({ mimeType: 'image/png', base64 });
                return { width: 1, height: 1, rgba: Uint8Array.of(17, 34, 51, 255) };
            },
        } satisfies Pick<SessionsService, 'current' | 'decodeImagePixels'>;
        // The only host boundary this Action uses is the image decoder.
        const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services: { sessions: sessions as SessionsService } });
        const onBlended = vi.fn();
        const executeAction = (actionId: string, input: Parameters<typeof kit.invokeAction>[1]) => kit.invokeAction(actionId, input,
            actionId === DESIGN_ACTION_IDS.blend ? { accountScope: { serverId: 'home', accountId: 'designer' }, surface: 'ui' } : undefined);
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={false} onClose={() => undefined} onBlended={onBlended} />);
        try {
            await view.render();
            const file = new File([bytes.buffer], 'screen.png', { type: 'image/png' });
            const event = new Event(eventType, { bubbles: true, cancelable: true });
            Object.defineProperty(event, eventType === 'drop' ? 'dataTransfer' : 'clipboardData', { value: { files: [file], getData: () => '' } });
            const loaded = Promise.withResolvers<void>();
            const readAsDataURL = FileReader.prototype.readAsDataURL;
            const reader = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, blob) {
                this.addEventListener('loadend', () => loaded.resolve(), { once: true });
                readAsDataURL.call(this, blob);
            });
            try {
                await act(async () => {
                    view.container.querySelector('[aria-label="Drop or paste references"]')!.dispatchEvent(event);
                    expect(reader).toHaveBeenCalledOnce();
                    await loaded.promise;
                });
            } finally {
                reader.mockRestore();
            }
            expect(view.button('Extract')).toBeDefined();
            await act(async () => view.button('Extract').click());
            await vi.waitFor(() => expect(onBlended).toHaveBeenCalledWith(expect.objectContaining({
                evidence: [expect.objectContaining({ source: 'screenshot', aspects: { colors: expect.objectContaining({ origin: 'observed' }) } })],
            })));
        } finally {
            await view.unmount();
            await kit.dispose();
        }
    });

    it('a pasted link becomes a Website reference, images become Screenshots, anything else is refused with the reason', () => {
        const link = routeDesignDrop({ text: 'ledgerline.app/pricing' });
        expect(link.added.map(item => [item.kind, item.input?.url])).toEqual([['website', 'https://ledgerline.app/pricing']]);
        const imageDataUrl = 'data:image/png;base64,AA==';
        const images = routeDesignDrop({ files: [{ name: 'checkout-1.png', imageDataUrl }, { name: 'checkout-2.png', imageDataUrl }] });
        expect(images.added.map(item => [item.name, item.input])).toEqual([
            ['checkout-1.png', { kind: 'screenshot', imageDataUrl }], ['checkout-2.png', { kind: 'screenshot', imageDataUrl }],
        ]);
        expect(routeDesignDrop({ files: [{ name: 'notes.pdf' }] })).toMatchObject({ added: [], refused: expect.any(String) });
        expect(routeDesignDrop({ text: 'make it warmer' }).added).toEqual([]);
    });

    it('reads each reference once; a refused read opens its row with the owner’s message, and continuing blends the rest', async () => {
        const website = websiteReference(new URL('https://ledgerline.app'));
        const calls: { actionId: string; input: unknown }[] = [];
        const onBlended = vi.fn();
        const executeAction = async (actionId: string, input: unknown) => {
            calls.push({ actionId, input });
            if (actionId === 'session.list') return homeSessions;
            if (actionId === DESIGN_ACTION_IDS.extract) throw new Error('ledgerline.app asked for sign-in at phone width.');
            if (actionId === DESIGN_ACTION_IDS.extractCheckout) {
                return { evidenceRef: repoEvidence.id, completeness: repoEvidence.completeness, evidence: repoEvidence };
            }
            if (actionId === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(actionId);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal} projectName="happier-web" phone={false}
            initialReferences={[repoReference('happier-web'), website]} onClose={() => undefined} onBlended={onBlended} />);
        await view.render();
        await act(async () => view.button('Extract & blend').click());
        await flush();
        expect(calls.filter(call => call.actionId === DESIGN_ACTION_IDS.extract || call.actionId === DESIGN_ACTION_IDS.extractCheckout)).toHaveLength(2);
        const rows = [...view.container.querySelectorAll('.dss-ck')];
        expect(rows.map(row => row.className.replace('dss-ck ', ''))).toEqual(['done', 'warn', 'todo']);
        expect(rows[1]?.querySelector('[role=alert]')?.textContent).toBe('ledgerline.app asked for sign-in at phone width.');
        expect(calls.some(call => call.actionId === DESIGN_ACTION_IDS.blend)).toBe(false);
        await act(async () => view.button('Continue without it').click());
        await flush();
        expect(calls.filter(call => call.actionId === DESIGN_ACTION_IDS.blend)).toEqual([
            { actionId: DESIGN_ACTION_IDS.blend, input: { evidence: [repoEvidence] } },
        ]);
        expect(onBlended).toHaveBeenCalledTimes(1);
        await view.unmount();
    });

    it('lets you replace the only failed reference after continuing without it', async () => {
        const failed = websiteReference(new URL('https://private.example'));
        const onBlended = vi.fn();
        const blend = vi.fn(blendDesignSystem);
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === 'session.list') return homeSessions;
            if (id === DESIGN_ACTION_IDS.extract) {
                if (input && typeof input === 'object' && 'url' in input && input.url === new URL(siteEvidence.locator).href) {
                    return { evidence: siteEvidence };
                }
                throw new Error('That website requires sign-in.');
            }
            if (id === DESIGN_ACTION_IDS.blend) return blend(input as Parameters<typeof blendDesignSystem>[0]);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={false} initialReferences={[failed]} onClose={() => undefined} onBlended={onBlended} />);
        try {
            await view.render();
            await act(async () => view.button('Extract').click());
            expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('That website requires sign-in.');
            await act(async () => view.button('Continue without it').click());

            const composer = view.container.querySelector('[role="dialog"][aria-label="New design system"]');
            expect(composer).not.toBeNull();
            expect(view.button('Extract').disabled).toBe(true);
            expect(blend).not.toHaveBeenCalled();

            const paste = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(paste, 'clipboardData', { value: { files: [], getData: () => siteEvidence.locator } });
            await act(async () => composer!.dispatchEvent(paste));
            expect(view.button('Extract').disabled).toBe(false);
            await act(async () => view.button('Extract').click());

            expect(blend).toHaveBeenCalledWith({ evidence: [siteEvidence] });
            expect(onBlended).toHaveBeenCalledOnce();
        } finally { await view.unmount(); }
    });

    it('keeps a long phone checklist scrollable with the recovery row above the Stop footer', async () => {
        const checkouts = Array.from({ length: 10 }, (_, index) => repoReference(`Checkout ${index + 1}`));
        const website = websiteReference(new URL('https://ledgerline.app'));
        const onBlended = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === 'session.list') return homeSessions;
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.extract) throw new Error('Sign-in is required.');
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<><style>{DESIGN_SYSTEMS_CSS}</style>
            <DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal} phone
                initialReferences={[...checkouts, website]} onClose={() => undefined} onBlended={onBlended} /></>);
        try {
            await view.render();
            await act(async () => view.button('Extract & blend').click());
            const sheet = view.container.querySelector('[role="dialog"].sheet')!;
            const list = sheet.querySelector('[role="list"]')!;
            const failedRow = list.querySelectorAll('[role="listitem"]')[checkouts.length]!;
            const recovery = view.button('Continue without it');
            const stop = [...sheet.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Stop')!;
            const { overflow, minHeight } = window.getComputedStyle(list);
            expect(failedRow.contains(recovery)).toBe(true);
            expect(list.contains(stop)).toBe(false);
            expect(sheet.contains(stop)).toBe(true);
            await act(async () => recovery.click());
            expect(onBlended.mock.calls[0]?.[0].references).toEqual(checkouts);
            await act(async () => stop.click());
            expect(view.container.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('New design system');
            expect(overflow).toBe('auto');
            expect(minHeight).toBe('0px');
        } finally { await view.unmount(); }
    });

    it('imports a design system from a registry without work on the computer the page is open on', async () => {
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === REGISTRY_ITEMS_READ_ACTION_ID_V1) {
                expect(input).toEqual({ kind: 'designSystem', sourceId: 'catalog', itemId: 'design', version: 'a'.repeat(40) });
                return registryItem;
            }
            const action = Object.entries(designSourceActions).find(([actionId]) => actionId === id)?.[1];
            if (action?.execution.target !== 'account' || !action.execution.invokingUi) {
                throw new PluginError({ code: 'target_unavailable' });
            }
            return await action.run(input as never, {} as never) as JsonValue;
        };
        const signal = new AbortController().signal;
        const imported = vi.fn(async (reference: DesignReference, evidence: DesignEvidenceV1) =>
            await blendDesignReferences(executeAction, [{ reference, evidence }], signal));
        const { sourceId, itemId, title, version } = registryItem.item.summary;
        const view = render(<DesignRegistryBrowser executeAction={executeAction} signal={signal} phone={false} onImported={async (reference, result) => {
                if (result.kind !== 'evidence') throw new Error('Expected Git evidence');
                await imported(reference, result.evidence);
            }}
            initial={{ sources: [{ sourceId, title: 'Catalog', total: 1 }], items: [{ sourceId, itemId, title, version }] }} />);
        try {
            await view.render();
            await act(async () => view.button('Import').click());
            expect(view.container.querySelector('[role="alert"]')?.textContent).toBeUndefined();
            const outcome = await imported.mock.results[0]!.value;
            expect(outcome.evidence).toEqual([registryEvidence]);
            expect(outcome.result.system.tokenModes[0]?.tokens).toMatchObject({ '--sc-primary': '#112233' });
        } finally { await view.unmount(); }
    });

    it.each([
        { version: 'a'.repeat(40), sessionId: undefined }, { version: 'a'.repeat(40), sessionId: 'reviewer' },
        { version: '2.0.0', sessionId: undefined }, { version: '2.0.0', sessionId: 'reviewer' },
    ])('extracts pinned Registry evidence through the Action ($version, $sessionId)', async ({ version, sessionId }) => {
        const pointer = { sourceId: 'catalog', itemId: 'design', version };
        const published = version === '2.0.0';
        const response = published ? { item: { ...registryItem.item,
            summary: { ...registryItem.item.summary, ...pointer },
            payload: { kind: 'designSystem', state: 'published', version,
                contentBase64: Buffer.from(freezePublishedDesignSystemV1(blendDesignSystem({ evidence: [repoEvidence] }).system, undefined)).toString('base64') },
        } } : registryItem;
        const execute = vi.fn(async (id, value) => {
            expect(id).toBe(REGISTRY_ITEMS_READ_ACTION_ID_V1);
            expect(REGISTRY_ACTION_INPUT_SCHEMAS_V1[REGISTRY_ITEMS_READ_ACTION_ID_V1].parse(value)).toEqual({ kind: 'designSystem', ...pointer });
            return response;
        });
        const context = { signal: new AbortController().signal, services: { actions: { execute } } } as unknown as
            Parameters<typeof designSourceActions[typeof DESIGN_ACTION_IDS.extract]['run']>[1];
        const extracted = await designSourceActions[DESIGN_ACTION_IDS.extract].run(
            { kind: 'registry', ...pointer, ...(sessionId ? { sessionId } : {}) }, context);
        expect(execute).toHaveBeenCalledOnce();
        expect(extracted).toMatchObject({ evidence: { source: 'registry', revision: version,
            locator: published ? 'catalog#design' : 'example/catalog#design' } });
    });

    it('adds a published System as blend evidence at the selected version', async () => {
        const pointer = { sourceId: 'community', itemId: 'published-system', version: '2.0.0' };
        let listedVersion = pointer.version;
        const summary = { ...pointer, kind: 'designSystem', title: 'Published system' };
        const repoSystem = blendDesignSystem({ evidence: [repoEvidence] }).system;
        const system = { ...repoSystem, designMarkdown: '# Published guidance',
            tokenModes: repoSystem.tokenModes.map(mode => ({ ...mode, id: 'paper', name: 'Paper' })) };
        const onBlended = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === 'registries.sources.list') return { sources: [{ id: pointer.sourceId, title: 'Community' }] };
            if (id === REGISTRY_ITEMS_LIST_ACTION_ID_V1) {
                return { pages: [{ sourceId: pointer.sourceId, status: { state: 'ok' }, items: [{ ...summary, version: listedVersion }], nextCursor: null }] };
            }
            if (id === REGISTRY_ITEMS_READ_ACTION_ID_V1) {
                const { version } = input as { version: string };
                expect([pointer.version, '3.0.0']).toContain(version);
                const revisionSystem = version === pointer.version ? system : {
                    ...system, designMarkdown: '# Updated spacing',
                    tokenModes: system.tokenModes.map(mode => ({ ...mode, tokens: { '--sc-spacing-lg': '24px' } })),
                };
                return { item: { summary: { ...summary, version }, fetchedAt: 1, payload: { kind: 'designSystem', state: 'published', version,
                    contentBase64: Buffer.from(freezePublishedDesignSystemV1(revisionSystem, undefined)).toString('base64') } } };
            }
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(id);
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal}
            phone={false} onClose={() => undefined} onBlended={onBlended} />);
        try {
            await view.render();
            await act(async () => view.button('Registry').click());
            await flush();
            const addPublished = async () => {
                const item = [...view.container.querySelectorAll<HTMLButtonElement>('.dss-drw button')]
                    .find(button => button.textContent?.includes('Published system'))!;
                await act(async () => item.click());
                await act(async () => [...view.container.querySelectorAll<HTMLButtonElement>('.dss-drw button')].find(button => button.textContent === 'Add')!.click());
            };
            await addPublished();
            listedVersion = '3.0.0';
            await act(async () => view.button('Registry').click());
            await flush();
            await addPublished();
            await act(async () => view.button('Extract').click());
            await flush();
            expect(onBlended).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                evidence: [expect.objectContaining({ source: 'registry', revision: pointer.version }),
                    expect.objectContaining({ source: 'registry', revision: '3.0.0' })],
                result: expect.objectContaining({ system: expect.objectContaining({
                    tokenModes: expect.arrayContaining([expect.objectContaining({ id: 'paper', tokens: expect.objectContaining({ '--sc-primary': '#C4471F' }) })]),
                    provenance: expect.arrayContaining([pointer.version, '3.0.0'].map(revision => expect.objectContaining({ source: 'community#published-system', revision }))),
                }) }),
            }));
        } finally { await view.unmount(); }
    });

    it.each([
        ['registries.items.read', 'rate_limited', 'GitHub limited requests from this computer. Try another computer.'],
        [DESIGN_ACTION_IDS.blend, 'target_unavailable', 'No computer can run this Action right now.'],
    ])('shows the host reason when %s is refused', async (refusedAction, code, ownerReason) => {
        const signal = new AbortController().signal;
        const presentFailure = vi.fn(async () => ownerReason);
        const refusal = new PluginError({ code });
        const executeAction = sayRefusedDesignActions<Parameters<ExecuteDesignAction>, unknown>(
            async id => {
                if (id === refusedAction) throw refusal;
                if (id === 'registries.items.read') return registryItem;
                throw new Error(id);
            },
            presentFailure, signal,
        );
        const { sourceId, itemId, title, version } = registryItem.item.summary;
        const view = render(<DesignRegistryBrowser executeAction={executeAction} signal={signal} phone={false}
            onImported={async (reference, result) => {
                if (result.kind !== 'evidence') throw new Error('Expected Git evidence');
                await blendDesignReferences(executeAction, [{ reference, evidence: result.evidence }], signal);
            }}
            initial={{ sources: [{ sourceId, title: 'Catalog', total: 1 }], items: [{ sourceId, itemId, title, version }] }} />);
        try {
            await view.render();
            await act(async () => view.button('Import').click());
            expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(ownerReason);
            expect(presentFailure).toHaveBeenCalledWith(refusal, signal);
        } finally { await view.unmount(); }
    });

    it('reads five sources on demand and blends once after retrying two failed sources together', async () => {
        const website = websiteReference(new URL('https://ledgerline.app'));
        const references: DesignReference[] = [
            repoReference('happier-web'), website,
            { id: 'window', kind: 'window', name: 'App window', detail: 'Window', input: { kind: 'window', machineId: 'machine', displayId: 'display', pid: 1, windowId: 1 } },
            { id: 'screenshot', kind: 'screenshot', name: 'Screenshot', detail: 'Image', input: { kind: 'screenshot', imageDataUrl: 'data:image/png;base64,AA==' } },
            { id: 'registry', kind: 'registry', name: 'Catalog', detail: 'Registry', input: { kind: 'registry', sourceId: 'catalog', itemId: 'design', version: 'a'.repeat(40) } },
        ];
        const evidence = Object.fromEntries(references.map(reference => [reference.kind, reference.kind === 'registry' ? registryEvidence : extractDesignEvidence({
            source: reference.kind, locator: reference.id, revision: 'r1', observedTokens: { '--primary': '#112233' },
        })]));
        const attempts = new Map<string, number>();
        const retryWaits = { website: Promise.withResolvers<void>(), window: Promise.withResolvers<void>() };
        const blended = vi.fn();
        const blendInputs: unknown[] = [];
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === 'session.list') return homeSessions;
            if (id === DESIGN_ACTION_IDS.blend) { blendInputs.push(input); return blendDesignSystem(input as never); }
            if (id === 'registries.items.read') { attempts.set('registry', (attempts.get('registry') ?? 0) + 1); return registryItem; }
            if ((id !== DESIGN_ACTION_IDS.extract && id !== DESIGN_ACTION_IDS.extractCheckout)
                || !input || typeof input !== 'object' || Array.isArray(input) || typeof input.kind !== 'string') throw new Error(id);
            const kind = input.kind;
            const attempt = (attempts.get(kind) ?? 0) + 1;
            attempts.set(kind, attempt);
            if (kind === 'website' || kind === 'window') {
                if (attempt === 1) throw new Error('Try this source again.');
                await retryWaits[kind].promise;
            }
            return { evidenceRef: evidence[kind]!.id, evidence: evidence[kind]!, completeness: evidence[kind]!.completeness };
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal} phone={false}
            initialReferences={references} onClose={() => undefined} onBlended={blended} />);
        try {
            await view.render();
            expect(attempts.size).toBe(0);
            await act(async () => view.button('Extract & blend').click());
            expect([...attempts]).toEqual(references.map(reference => [reference.kind, 1]));
            expect(blendInputs).toHaveLength(0);
            const retry = [...view.container.querySelectorAll<HTMLButtonElement>('button')].filter(button => button.textContent?.includes('Try again'));
            expect(retry).toHaveLength(2);
            for (const button of retry) await act(async () => button.click());
            await act(async () => { retryWaits.website.resolve(); retryWaits.window.resolve(); });
            expect([...attempts]).toEqual(references.map(reference => [reference.kind, reference.kind === 'website' || reference.kind === 'window' ? 2 : 1]));
            expect(blendInputs).toEqual([{ evidence: references.map(reference => evidence[reference.kind]) }]);
            expect(blended).toHaveBeenCalledOnce();
            expect(blended.mock.calls[0]?.[0].references).toEqual(references);
        } finally { await view.unmount(); }
    });

    it('stops active extraction and excludes a late result from the next attempt', async () => {
        const reads: { signal: AbortSignal; result: ReturnType<typeof Promise.withResolvers<unknown>> }[] = [];
        const blendCalls = vi.fn();
        const executeAction: ExecuteDesignAction = (id, input, { signal }) => {
            if (id === DESIGN_ACTION_IDS.blend) { blendCalls(); return Promise.resolve(blendDesignSystem(input as never)); }
            if (id !== DESIGN_ACTION_IDS.extractCheckout) return Promise.reject(new Error(id));
            const result = Promise.withResolvers<unknown>();
            reads.push({ signal, result });
            return result.promise;
        };
        const view = render(<DesignSystemCreate serverId="home" executeAction={executeAction} signal={new AbortController().signal} phone={false}
            initialReferences={[repoReference('happier-web')]} onClose={() => undefined} onBlended={() => undefined} />);
        try {
            await view.render();
            await act(async () => view.button('Extract').click());
            await act(async () => [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Stop')!.click());
            expect(reads[0]?.signal.aborted).toBe(true);
            await act(async () => view.button('Extract').click());
            expect(reads).toHaveLength(2);
            await act(async () => reads[0]!.result.resolve({ evidence: repoEvidence }));
            expect(view.container.textContent).toContain('Reading happier-web');
            expect(blendCalls).not.toHaveBeenCalled();
            await act(async () => reads[1]!.result.resolve({ evidence: repoEvidence }));
            expect(blendCalls).toHaveBeenCalledOnce();
        } finally { await view.unmount(); }
    });

    it('pressing a Blend plan pill and choosing another source swaps that aspect through the blend owner', async () => {
        const evidence = [repoEvidence, siteEvidence];
        const result = readBlendResult(blendDesignSystem({ evidence }));
        const site = websiteReference(new URL('https://ledgerline.app'));
        const outcome: DesignBlendOutcome = { result, evidence, references: [repoReference('happier-web'), site],
            evidenceOf: { 'repo-happier-web': repoEvidence.id, [site.id]: siteEvidence.id } };
        const calls: { actionId: string; input: unknown }[] = [];
        const executeAction = async (actionId: string, input: unknown) => { calls.push({ actionId, input }); return blendDesignSystem(input as never); };
        const view = render(<DesignSoulPreview outcome={outcome} executeAction={executeAction} signal={new AbortController().signal} title="happier-web design system"
            projectName="happier-web" phone={false} initialMode="light" saveLabel="Save to happier-web" onBack={() => undefined} onSave={async () => undefined} />);
        await view.render();
        const chosen = result.choices.colors;
        const other = evidence.find(item => item.id !== chosen)!;
        await act(async () => view.container.querySelector<HTMLButtonElement>('[aria-label^="Colour:"]')!.click());
        // Each colour reads by its token's name first; the hex follows the source.
        const options = [...view.container.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')];
        expect(options.map(item => item.querySelector('.x b')?.textContent)).toEqual(['Primary', 'Primary']);
        expect(options.map(item => item.querySelector('.x span')?.textContent)).toEqual(expect.arrayContaining(['happier-web · #C4471F']));
        const option = options.find(item => item.getAttribute('aria-checked') === 'false')!;
        await act(async () => option.click());
        await flush();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ actionId: DESIGN_ACTION_IDS.blend, input: { evidence, choices: { ...result.choices, colors: other.id } } });
        expect(view.container.querySelector('.dss-edits')?.textContent).toContain('1 change');
        await act(async () => view.button('Undo').click());
        expect(calls).toHaveLength(1);
        expect(view.container.querySelector('[aria-label^="Colour:"]')?.getAttribute('aria-label')).toBe('Colour: happier-web');
        await view.unmount();
    });

    it('previews the system on an app, a marketing page or a phone, and sends a refine request once', async () => {
        const evidence = [repoEvidence];
        const result = readBlendResult(blendDesignSystem({ evidence }));
        const outcome: DesignBlendOutcome = { result, evidence, references: [repoReference('happier-web')], evidenceOf: { 'repo-happier-web': repoEvidence.id } };
        const onRefine = vi.fn(async () => ({ delivered: true, outcome: 'Sent to your Session.' }));
        const view = render(<DesignSoulPreview outcome={outcome} executeAction={async () => undefined} signal={new AbortController().signal} title="happier-web design system"
            projectName="happier-web" phone={false} initialMode="light" saveLabel="Save to happier-web" onBack={() => undefined} onSave={async () => undefined} onRefine={onRefine} />);
        await view.render();
        const targets = [...view.container.querySelectorAll<HTMLButtonElement>('[aria-label="Preview on"] [role=tab]')];
        expect(targets.map(tab => tab.textContent)).toEqual(['App', 'Marketing page', 'Phone']);
        expect(view.container.querySelector('.dss-board.app .xs-app')).not.toBeNull();
        await act(async () => targets[1]!.click());
        expect(view.container.querySelector('.dss-board.app .xs-mkt')).not.toBeNull();
        await act(async () => targets[2]!.click());
        expect(view.container.querySelector('.dss-board.app .xs-ph')).not.toBeNull();
        await act(async () => view.button('Warmer').click());
        await act(async () => view.button('Send').click());
        await flush();
        expect(onRefine).toHaveBeenCalledTimes(1);
        expect(onRefine).toHaveBeenCalledWith('Warmer');
        expect(view.container.querySelector('.dss-ask .st')?.textContent).toBe('Sent to your Session.');
        await view.unmount();
    });
});

describe('Duplicate a read-only Design System', () => {
    it('offers Copy to only with the duplicate callback, stays busy while it runs and shows a failure', async () => {
        const evidence = [repoEvidence];
        const result = readBlendResult(blendDesignSystem({ evidence }));
        const outcome: DesignBlendOutcome = { result, evidence, references: [repoReference('happier-web')], evidenceOf: { 'repo-happier-web': repoEvidence.id } };
        const props = { outcome, executeAction: async () => undefined, signal: new AbortController().signal, title: 'happier-web design system',
            phone: false, initialMode: 'light' as const, saveLabel: 'Save', onBack: () => undefined };
        const plain = render(<DesignSoulPreview {...props} />);
        await plain.render();
        expect([...plain.container.querySelectorAll('button')].some(button => button.textContent === 'Copy to')).toBe(false);
        await plain.unmount();

        let fail: (error: Error) => void = () => undefined;
        const onDuplicate = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
        const view = render(<DesignSoulPreview {...props} onDuplicate={onDuplicate} />);
        await view.render();
        const duplicate = () => view.button('Copy to') as HTMLButtonElement;
        await act(async () => duplicate().click());
        expect(onDuplicate).toHaveBeenCalledTimes(1);
        expect(duplicate().disabled).toBe(true);
        await act(async () => { fail(new Error('Your Home could not make the copy.')); });
        await flush();
        expect(duplicate().disabled).toBe(false);
        expect(view.container.querySelector('.dss-err')?.textContent).toBe('Your Home could not make the copy.');
        await view.unmount();
    });
});

describe('ProjectDesignSystemFlow', () => {
    it.each([
        ['rejected', { status: 'rejected', code: 'session_input_target_unavailable' }, 'This Session could not accept the request.'],
        ['outcomeUnknown', { status: 'outcomeUnknown', localId: 'refine-unknown', code: 'session_input_outcome_unknown' },
            'Delivery could not be confirmed. Check your Session before retrying.'],
        ['settled after admission', { status: 'failed', localId: 'refine-failed', code: 'session_input_turn_failed' }, 'Sent to your Session.'],
    ] as const)('uses the real message admission for %s and keeps unaccepted refinement text', async (_label, result, outcome) => {
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: { id: 'src-1', revision: 1, attachments: [] } };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'session.input.handoff') return { kind: 'sendResult', session: { serverId: 'home', sessionId: 'refine' }, result };
            throw new Error(id);
        };
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={project} flow="create-repo" initialRepoEvidence={repoEvidence}
            phone={false} mode="light" onSaved={() => undefined} onLeave={() => undefined} />);
        try {
            await view.render(); await flush();
            await act(async () => view.button('Warmer').click());
            await act(async () => view.button('Send').click());
            await flush();
            expect(view.container.querySelector('.dss-ask [role="status"]')?.textContent).toBe(outcome);
            expect(view.container.querySelector('.dss-ask input')).toHaveProperty('value', result.status === 'failed' ? '' : 'Warmer');
        } finally { await view.unmount(); }
    });

    it('uses the configured Design destination through the real handoff and locks the submitted refinement', async () => {
        let complete!: () => void;
        const delivered = new Promise<void>(resolve => { complete = resolve; });
        let submitted: string | undefined;
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: { id: 'src-1', revision: 1, attachments: [] } };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: { redesignSessionId: 'preferred-design-session' } };
            if (id === 'session.input.handoff') {
                const handoff = SessionInputHandoffInputV1Schema.parse(input);
                expect(handoff.defaults?.destination).toEqual({ kind: 'existing', session: 'preferred-design-session' });
                return runSessionInputHandoffV1(handoff, {
                compose: async (session, content) => {
                    expect(session).toEqual({ serverId: 'home', sessionId: 'preferred-design-session' });
                    submitted = content.text;
                    await delivered;
                    return { ok: true, result: 'composed' };
                },
                send: async () => { throw new Error('Configured compose must not send'); },
            }, { resolvedSession: { serverId: 'home', sessionId: 'preferred-design-session' } });
            }
            throw new Error(id);
        };
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={project} flow="create-repo" initialRepoEvidence={repoEvidence}
            phone={false} mode="light" onSaved={() => undefined} onLeave={() => undefined} />);
        try {
            await view.render(); await flush();
            await act(async () => view.button('Warmer').click());
            await act(async () => view.button('Send').click()); await flush();
            expect(submitted).toContain('Warmer');
            expect(view.container.querySelector('.dss-ask input')).toHaveProperty('disabled', true);
            expect(view.button('Softer corners').disabled).toBe(true);
            await act(async () => view.button('Softer corners').click());
            expect(view.container.querySelector('.dss-ask input')).toHaveProperty('value', 'Warmer');
            await act(async () => { complete(); }); await flush();
            expect(view.container.querySelector('.dss-ask input')).toHaveProperty('value', '');
            expect(view.container.querySelector('.dss-ask [role="status"]')?.textContent).toContain('Ready in the composer');
        } finally { complete(); await view.unmount(); }
    });

    const checkout = { serverId: 'home', workspaceId: 'ws-1', machineId: 'm-1', rootPath: '/repo' };
    const project = { projectKey: 'landing', name: 'Landing', sourceId: 'src-1', checkout };

    it('imports the listed publication into a Team Project after the registry advances', async () => {
        const pointer = { sourceId: 'community', itemId: 'published-system', version: '2.0.0' };
        const summary = { ...pointer, kind: 'designSystem', title: 'Published system' };
        const system = blendDesignSystem({ evidence: [repoEvidence] }).system;
        const published = { ...system, designMarkdown: '# Guidance\n\nRetain the reserved space for annotations.' };
        const latest = { ...system, designMarkdown: '# Guidance\n\nFill the space with a status card.' };
        const owner = { kind: 'team', teamId: 'design-team' };
        const source = { id: 'src-1', revision: 7, attachments: [], owner };
        const revision = { headerVersion: 1, bodyVersion: 4 };
        const saved = vi.fn();
        const attached = vi.fn();
        const onSaved = vi.fn();
        const actions = {
            async execute(id: string | { localId: string }, input: JsonValue) {
                if (id === 'registries.sources.list') return { sources: [{ id: pointer.sourceId, title: 'Community' }] };
                if (id === REGISTRY_ITEMS_LIST_ACTION_ID_V1) {
                    return { pages: [{ sourceId: pointer.sourceId, status: { state: 'ok' }, items: [summary], nextCursor: null }] };
                }
                if (id === REGISTRY_ITEMS_READ_ACTION_ID_V1) {
                    const version = (input as { version?: string }).version ?? '3.0.0';
                    const content = version === pointer.version ? published : latest;
                    return { item: { summary: { ...summary, version }, fetchedAt: 1, payload: {
                        kind: 'designSystem', state: 'published', version,
                        contentBase64: Buffer.from(freezePublishedDesignSystemV1(content, undefined)).toString('base64'),
                    } } };
                }
                if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source };
                if (id === 'artifact.create') {
                    saved(input);
                    return { artifactId: 'published-copy', revision };
                }
                if (id === DESIGN_ACTION_IDS.attach) {
                    attached(input);
                    return { source };
                }
                throw new Error(String(id));
            },
        };
        const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services: { actions } });
        const caller = { accountScope: { serverId: 'home', accountId: 'designer' }, surface: 'ui' } as const;
        const executeAction: ExecuteDesignAction = (id, input) => id === DESIGN_ACTION_IDS.storeAdopt
            ? kit.invokeAction(id, input, caller)
            : actions.execute(id, input);
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={{ ...project, team: true }} flow="registry" phone={false} mode="light"
            onSaved={onSaved} onLeave={() => undefined} />);
        try {
            await view.render();
            await flush();
            await act(async () => view.button('Import').click());
            expect(view.container.querySelector('[role="alert"]')?.textContent).toBeUndefined();
            expect(view.container.textContent).toContain('Retain the reserved space for annotations.');
            expect(view.container.textContent).not.toContain('Fill the space with a status card.');
            await act(async () => view.button('Save to Landing').click());
            await flush();
            expect(saved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                owner, header: expect.objectContaining({ storeLineage: expect.objectContaining({ source: pointer }) }),
                body: Buffer.from(freezePublishedDesignSystemV1(published, undefined)).toString('utf8'),
            }));
            expect(attached).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                artifactId: 'published-copy', sourceId: source.id, expectedRevision: source.revision,
                revision: { kind: 'published', bodyVersion: revision.bodyVersion },
            }));
            expect(onSaved).toHaveBeenCalledExactlyOnceWith('published-copy');
        } finally { await view.unmount(); }
    });

    it('blocks Save to Project when Project Source read fails, avoids orphan artifacts, and attaches once the read recovers', async () => {
        let sourceReadAttempts = 0;
        let allowSourceRead = false;
        const calls: string[] = [];
        const onSaved = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            calls.push(id);
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) {
                sourceReadAttempts += 1;
                if (!allowSourceRead) throw new Error('Source temporarily unavailable');
                return { ok: true, source: { id: 'src-1', revision: 7, attachments: [] } };
            }
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === 'artifact.create') return { artifactId: 'sys-1', revision: { headerVersion: 1, bodyVersion: 2 } };
            if (id === DESIGN_ACTION_IDS.attach) return { source: { id: 'src-1', revision: 8, attachments: [] } };
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(
            <ProjectDesignSystemFlow
                executeAction={executeAction}
                signal={new AbortController().signal}
                serverId="home"
                project={project}
                flow="create-repo"
                phone={false}
                mode="light"
                onSaved={onSaved}
                onLeave={() => undefined}
            />,
        );
        try {
            await view.render();
            await flush();
            await act(async () => view.button('Extract').click());
            await flush();
            expect(sourceReadAttempts).toBe(0);
            await act(async () => view.button('Save to Landing').click());
            await flush();
            expect(onSaved).not.toHaveBeenCalled();
            expect(calls).not.toContain('artifact.create');
            expect(calls).not.toContain(DESIGN_ACTION_IDS.attach);
            expect(view.container.textContent).toContain('Source temporarily unavailable');

            allowSourceRead = true;
            await act(async () => view.button('Save to Landing').click());
            await flush();
            expect(sourceReadAttempts).toBe(2);
            expect(calls.filter(id => id === 'artifact.create')).toHaveLength(1);
            expect(calls.filter(id => id === DESIGN_ACTION_IDS.attach)).toHaveLength(1);
            expect(onSaved.mock.calls.map(([artifactId]) => artifactId)).toEqual(['sys-1']);
        } finally {
            await view.unmount();
        }
    });

    it('goes on with the same design system when sharing it had to be approved first', async () => {
        let shared: string | undefined;
        let copies = 0;
        const asked: string[] = [];
        const onSaved = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: { id: 'src-1', revision: 7, attachments: [] } };
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === 'artifact.create') {
                copies += 1;
                return { artifactId: `sys-${copies}`, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            if (id === DESIGN_ACTION_IDS.attach) {
                const { artifactId } = input as { artifactId: string };
                if (shared === artifactId) return { source: { id: 'src-1', revision: 8, attachments: [] } };
                asked.push(artifactId);
                throw new PluginError({ code: 'design_source_approval_required', message: 'Approve the requested source operation to continue.' });
            }
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={project} flow="create-repo" phone={false} mode="light" onSaved={onSaved} onLeave={() => undefined} />);
        try {
            await view.render(); await flush();
            await act(async () => view.button('Extract').click()); await flush();
            await act(async () => view.button('Save to Landing').click()); await flush();
            expect(onSaved).not.toHaveBeenCalled();
            expect(view.container.textContent).toContain('then save again');
            shared = asked[0];
            await act(async () => view.button('Save to Landing').click()); await flush();
            expect(copies).toBe(1);
            expect(onSaved.mock.calls).toEqual([[shared]]);
        } finally { await view.unmount(); }
    });

    it('says that it will belong to the Team before the first save to a Project that a Team owns by now', async () => {
        const calls: string[] = [];
        const owners: unknown[] = [];
        const onSaved = vi.fn();
        const source = { id: 'src-1', revision: 7, attachments: [], owner: { kind: 'team', teamId: 'team' } };
        const executeAction: ExecuteDesignAction = async (id, input) => {
            calls.push(id);
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source };
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === 'artifact.create') {
                owners.push((input as { owner?: unknown }).owner);
                return { artifactId: 'sys-1', revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            if (id === DESIGN_ACTION_IDS.attach) return { source };
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={project} flow="create-repo" phone={false} mode="light" onSaved={onSaved} onLeave={() => undefined} />);
        try {
            await view.render(); await flush();
            await act(async () => view.button('Extract').click()); await flush();
            expect(view.container.textContent).not.toContain('belong to the Project’s Team');
            await act(async () => view.button('Save to Landing').click()); await flush();
            expect(view.container.textContent).toContain('belong to the Project’s Team');
            expect(view.container.textContent).not.toContain('Owner');
            expect(calls).not.toContain('artifact.create');
            expect(calls).not.toContain(DESIGN_ACTION_IDS.attach);
            await act(async () => view.button('Save to Landing').click()); await flush();
            expect(onSaved.mock.calls).toEqual([['sys-1']]);
            expect(owners).toEqual([source.owner]);
        } finally { await view.unmount(); }
    });

    it('attaches a design system of the Team, not the personal copy an earlier press made before the Project went to the Team', async () => {
        const personal = { id: 'src-1', revision: 7, attachments: [], owner: { kind: 'account', accountId: 'me' } };
        const team = { ...personal, revision: 8, owner: { kind: 'team', teamId: 'team' } };
        let source: typeof personal | typeof team = personal;
        const created: unknown[] = [];
        const attached: unknown[] = [];
        const onSaved = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source };
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === 'artifact.create') {
                created.push((input as { owner?: unknown }).owner);
                return { artifactId: `sys-${created.length}`, revision: { headerVersion: 1, bodyVersion: 1 } };
            }
            if (id === DESIGN_ACTION_IDS.attach) {
                if (source === personal) { source = team; throw new Error('The Project Source changed.'); }
                attached.push((input as { artifactId: string }).artifactId);
                return { source };
            }
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(<ProjectDesignSystemFlow executeAction={executeAction} signal={new AbortController().signal}
            serverId="home" project={project} flow="create-repo" phone={false} mode="light" onSaved={onSaved} onLeave={() => undefined} />);
        try {
            await view.render(); await flush();
            await act(async () => view.button('Extract').click()); await flush();
            for (let press = 0; press < 3; press += 1) {
                await act(async () => view.button('Save to Landing').click()); await flush();
            }
            expect(created).toEqual([undefined, team.owner]);
            expect(attached).toEqual(['sys-2']);
            expect(onSaved.mock.calls).toEqual([['sys-2']]);
        } finally { await view.unmount(); }
    });

    it('awaits an in-flight Project Source read before creating and attaching on Save to Project', async () => {
        let resolveSource!: (value: unknown) => void;
        const calls: string[] = [];
        const onSaved = vi.fn();
        const executeAction: ExecuteDesignAction = async (id, input) => {
            calls.push(id);
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) {
                return new Promise(resolve => { resolveSource = resolve; });
            }
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            if (id === 'artifact.create') return { artifactId: 'sys-2', revision: { headerVersion: 1, bodyVersion: 1 } };
            if (id === DESIGN_ACTION_IDS.attach) return { source: { id: 'src-1', revision: 2, attachments: [] } };
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(
            <ProjectDesignSystemFlow
                executeAction={executeAction}
                signal={new AbortController().signal}
                serverId="home"
                project={project}
                flow="create-repo"
                phone={false}
                mode="light"
                onSaved={onSaved}
                onLeave={() => undefined}
            />,
        );
        try {
            await view.render();
            await flush();
            await act(async () => view.button('Extract').click());
            await flush();
            await act(async () => view.button('Save to Landing').click());
            await flush();
            expect(calls).not.toContain('artifact.create');
            expect(onSaved).not.toHaveBeenCalled();

            resolveSource({ ok: true, source: { id: 'src-1', revision: 1, attachments: [] } });
            await flush();
            expect(calls.filter(id => id === PROJECT_SOURCE_READ_ACTION_ID_V1)).toHaveLength(1);
            expect(calls.filter(id => id === 'artifact.create')).toHaveLength(1);
            expect(calls.filter(id => id === DESIGN_ACTION_IDS.attach)).toHaveLength(1);
            expect(onSaved.mock.calls.map(([artifactId]) => artifactId)).toEqual(['sys-2']);
        } finally {
            await view.unmount();
        }
    });

    it('reuses carried repo evidence without a second extract and still allows a fresh extract after going Back', async () => {
        const calls: string[] = [];
        const executeAction: ExecuteDesignAction = async (id, input) => {
            calls.push(id);
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: { id: 'src-1', revision: 1, attachments: [] } };
            if (id === DESIGN_ACTION_IDS.extractCheckout) return { evidence: repoEvidence };
            if (id === DESIGN_ACTION_IDS.blend) return blendDesignSystem(input as never);
            throw new Error(`unexpected action: ${id}`);
        };
        const view = render(
            <ProjectDesignSystemFlow
                executeAction={executeAction}
                signal={new AbortController().signal}
                serverId="home"
                project={project}
                flow="create-repo"
                initialRepoEvidence={repoEvidence}
                phone={false}
                mode="light"
                onSaved={() => undefined}
                onLeave={() => undefined}
            />,
        );
        try {
            await view.render();
            await flush();
            expect(calls.filter(id => id === DESIGN_ACTION_IDS.extractCheckout)).toHaveLength(0);
            expect(calls.filter(id => id === DESIGN_ACTION_IDS.blend)).toHaveLength(1);
            expect(view.button('Save to Landing')).toBeTruthy();

            await act(async () => view.button('Back').click());
            await flush();
            await act(async () => view.button('Extract').click());
            await flush();
            expect(calls.filter(id => id === DESIGN_ACTION_IDS.extractCheckout)).toHaveLength(1);
        } finally {
            await view.unmount();
        }
    });
});
