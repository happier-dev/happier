import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { ProjectSourceV1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { projectDesignPromptText } from '../../artifacts/projectDesignPrompt.js';
import { blendDesignSystem } from '../../sources/blendDesignSystem.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import { ProjectDesignPage, refineOutcome, type ProjectDesignPageProps } from './ProjectDesignPage.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

type Handler = (input: unknown) => unknown;
/** The hosted page's Action transport is its system boundary; every owner result below mirrors the owner's shape. */
function transport(handlers: Record<string, Handler>) {
    const calls: { actionId: string; input: unknown }[] = [];
    const executeAction = async (actionId: string, input: unknown) => {
        calls.push({ actionId, input });
        const handler = handlers[actionId];
        if (!handler) throw new Error(`No owner for ${actionId}`);
        return handler(input);
    };
    return { calls, executeAction };
}

const SOURCE = {
    id: 'source-1', revision: 3, name: 'happier-web', audience: [], createdByAccountId: 'account-1', designBreakpoints: [1440, 768],
} as unknown as ProjectSourceV1;

async function mount(props: Partial<ProjectDesignPageProps> & Pick<ProjectDesignPageProps, 'executeAction'>) {
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(<ProjectDesignPage signal={new AbortController().signal} serverId="server-1" projectKey="happier-web" projectName="happier-web"
            phone={false} mode="light" onOpenWork={() => undefined} {...props} />);
    });
    await act(async () => { await Promise.resolve(); });
    const chips = () => [...container.querySelectorAll('.dss-bp:not(.add)')].map(chip => chip.getAttribute('aria-label'));
    const button = (name: string) => [...container.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') ?? item.textContent)?.includes(name))!;
    return { container, chips, button, unmount: () => act(async () => root.unmount()) };
}

/** The host's Artifact listing (Design reads its catalogs there, never through the Machine-placed `work/list`). */
const LIST = 'artifact.list';
const base = {
    [LIST]: () => ({ items: [], nextCursor: null }),
};

/** A design system document as the host's `artifact.get` returns it. */
function systemDocument(title: string, body: string) {
    return { artifact: { artifactId: 'system', header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title }, body,
        ownerAccountId: 'account-1', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 } } };
}

describe('Project Design tab', () => {
    it('M-3 paints the attached Soul thumbnail and strip with the host dark appearance', async () => {
        const source: ProjectSourceV1 = { ...SOURCE, attachments: [{
            purpose: 'design_system', ref: { kind: 'design_system', serverId: 'server-1', artifactId: 'system' },
            revision: { kind: 'published', bodyVersion: 1 },
        }] };
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/meridian',
            revision: 'a'.repeat(40),
            tokensCss: ':root{--paper:#FAF9F6;--ink:#222222}.dark{--paper:#222222;--ink:#FAF9F6}', designMarkdown: '# Meridian' });
        const { executeAction } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            'projects.sources.read': () => ({ ok: true, source, canManage: true }),
            'artifact.get': () => systemDocument('Meridian', JSON.stringify(blendDesignSystem({ evidence: [evidence] }).system)),
        });
        const page = await mount({ executeAction, source, mode: 'dark', phone: true });
        try {
            const samples = [...page.container.querySelectorAll<HTMLElement>('.xs-app, .xs-strip')];
            expect(samples.map(sample => sample.style.getPropertyValue('--x-bg'))).toEqual(['#222222', '#222222']);
        } finally { await page.unmount(); }
    });

    it('previews the published attachment even after the Design System head advances', async () => {
        const source: ProjectSourceV1 = { ...SOURCE, attachments: [{
            purpose: 'design_system', ref: { kind: 'design_system', serverId: 'server-1', artifactId: 'system' },
            revision: { kind: 'published', bodyVersion: 1 },
        }] };
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/meridian#design/meridian',
            revision: 'a'.repeat(40), tokensCss: ':root{--primary:#3B5BDB}', designMarkdown: '## Voice\nPlain and warm.' });
        const published = blendDesignSystem({ evidence: [evidence] }).system;
        const revisions = new Map([
            [1, JSON.stringify(published)],
            [2, JSON.stringify({ ...published, designMarkdown: '## Voice\nFormal and distant.' })],
        ]);
        const { executeAction, calls } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            'projects.sources.read': () => ({ ok: true, source, canManage: true }),
            'artifact.get': input => {
                const bodyVersion = (input as { revision?: { bodyVersion: number } }).revision?.bodyVersion ?? 2;
                return systemDocument('Design system', revisions.get(bodyVersion)!);
            },
        });
        const page = await mount({ executeAction, source });
        try {
            await act(async () => page.button('Open preview').click());
            const soul = [...page.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
                .find(tab => tab.textContent?.startsWith('Soul'));
            await act(async () => soul!.click());
            expect(page.container.textContent).toContain('Plain and warm.');
            expect(projectDesignPromptText(revisions.get(source.attachments![0]!.revision.bodyVersion))).toContain('Plain and warm.');
            expect(calls.filter(call => call.actionId === 'artifact.get').map(call => call.input)).toEqual([
                { artifactId: 'system', projectSourceId: source.id, revision: { bodyVersion: 1 } },
            ]);
        } finally { await page.unmount(); }
    });

    it.each([false, true])('opens extraction and Registry Add URL with an attached system (read failed: %s)', async (failed) => {
        const source: ProjectSourceV1 = { ...SOURCE, attachments: [{
            purpose: 'design_system', ref: { kind: 'design_system', serverId: 'server-1', artifactId: 'system' },
            revision: { kind: 'published', bodyVersion: 1 },
        }] };
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/meridian',
            revision: 'a'.repeat(40), tokensCss: ':root{--primary:#3B5BDB}', designMarkdown: '## Voice\nPlain and warm.' });
        const { executeAction } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            'projects.sources.read': () => ({ ok: true, source, canManage: true }),
            'artifact.get': () => {
                if (failed) throw new Error('Artifact unavailable');
                return systemDocument('Meridian', JSON.stringify(blendDesignSystem({ evidence: [evidence] }).system));
            },
        });
        const page = await mount({ executeAction, source, registrySeed: { sources: [], items: [] } });
        try {
            expect(failed ? page.container.textContent : page.button('Open preview')).toBeTruthy();
            if (failed) expect(page.container.textContent).toContain('Artifact unavailable');
            await act(async () => page.button('Extract from Source').click());
            const dialog = page.container.querySelector('[role=dialog]')!;
            expect(dialog).toBeTruthy();
            await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
            await act(async () => page.button('Registry Add URL').click());
            expect(page.container.querySelector('input[type=url]')).toBeTruthy();
        } finally { await page.unmount(); }
    });

    it('reads breakpoints Project first, and "Always include my personal breakpoints" saves the preference once', async () => {
        const { calls, executeAction } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: { breakpoints: [1280], alwaysIncludePersonalBreakpoints: false } }),
            'projects.sources.read': () => ({ ok: true, source: SOURCE, canManage: true }),
            [DESIGN_ACTION_IDS.updateSettings]: (input) => ({ preferences: { breakpoints: [1280], ...(input as object) } }),
        });
        const page = await mount({ executeAction, source: SOURCE });
        expect(page.chips()).toEqual(['Desktop 1440 px', 'Tablet 768 px']);
        expect(calls.map(call => call.actionId)).toEqual([DESIGN_ACTION_IDS.settings, LIST, 'projects.sources.read']);
        await act(async () => page.button('Always include my personal breakpoints').click());
        expect(calls.filter(call => call.actionId === DESIGN_ACTION_IDS.updateSettings)).toEqual([
            { actionId: DESIGN_ACTION_IDS.updateSettings, input: { alwaysIncludePersonalBreakpoints: true } },
        ]);
        expect(page.chips()).toEqual(['Desktop 1440 px', 'Tablet 768 px', 'Desktop 1280 px, yours']);
        await page.unmount();
    });

    it('falls back to the Account widths, then to Happier’s default, when the Project sets none', async () => {
        const account = transport({ ...base, [DESIGN_ACTION_IDS.settings]: () => ({ preferences: { breakpoints: [1280, 390] } }) });
        const withAccount = await mount({ executeAction: account.executeAction });
        expect(withAccount.chips()).toEqual(['Desktop 1280 px', 'Phone 390 px']);
        expect(account.calls.map(call => call.actionId)).toEqual([DESIGN_ACTION_IDS.settings, LIST]);
        await withAccount.unmount();
        const none = transport({ ...base, [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }) });
        const withDefault = await mount({ executeAction: none.executeAction });
        expect(withDefault.chips()).toEqual(['Desktop 1440 px', 'Phone 390 px']);
        await withDefault.unmount();
    });

    it('a registry listing imports through the evidence owner at its pinned commit, then opens the preview', async () => {
        const commit = 'a'.repeat(40);
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/meridian#design/meridian', revision: commit,
            tokensCss: ':root{--background:#FFFFFF;--foreground:#101820;--primary:#3B5BDB}', designMarkdown: '## Voice\nPlain and warm.' });
        const { calls, executeAction } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            [DESIGN_ACTION_IDS.extract]: () => ({ evidenceRef: evidence.id, completeness: evidence.completeness, evidence }),
            [DESIGN_ACTION_IDS.blend]: (input) => blendDesignSystem(input as never),
        });
        const page = await mount({ executeAction, initialView: { kind: 'registry' }, registrySeed: {
            sources: [{ sourceId: 'catalog', title: 'Community catalog', total: 1 }],
            items: [{ sourceId: 'catalog', itemId: 'design/meridian', title: 'Meridian', version: commit }],
        } });
        await act(async () => page.button('Import Meridian').click());
        expect(calls.find(call => call.actionId === DESIGN_ACTION_IDS.extract)?.input).toEqual({ kind: 'registry', sourceId: 'catalog', itemId: 'design/meridian', version: commit });
        expect(page.container.querySelector('.dss-pv')).not.toBeNull();
        await page.unmount();
    });

    it('saves the proposed system and renders the admitted attachment without rereading either write', async () => {
        const commit = 'a'.repeat(40);
        const evidence = extractDesignEvidence({ source: 'registry', locator: 'catalog/meridian#design/meridian', revision: commit,
            tokensCss: ':root{--primary:#3B5BDB}', designMarkdown: '## Voice\nPlain and warm.' });
        const current: ProjectSourceV1 = { ...SOURCE, revision: 4, attachments: [{
            purpose: 'design_system', ref: { kind: 'design_system', serverId: 'server-1', artifactId: 'system' },
            revision: { kind: 'published', bodyVersion: 1 },
        }] };
        let source = SOURCE;
        const { calls, executeAction } = transport({
            ...base,
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            'projects.sources.read': () => ({ ok: true, source, canManage: true }),
            [DESIGN_ACTION_IDS.extract]: () => ({ evidenceRef: evidence.id, completeness: evidence.completeness, evidence }),
            [DESIGN_ACTION_IDS.blend]: input => blendDesignSystem(input as never),
            'artifact.create': () => ({ artifactId: 'system', revision: { headerVersion: 1, bodyVersion: 1 } }),
            [DESIGN_ACTION_IDS.attach]: () => { source = current; return { sourceId: current.id, revision: current.revision, source: current }; },
            'artifact.get': () => systemDocument('happier-web design system', JSON.stringify(blendDesignSystem({ evidence: [evidence] }).system)),
        });
        const page = await mount({ executeAction, source: SOURCE, initialView: { kind: 'registry' }, registrySeed: {
            sources: [{ sourceId: 'catalog', title: 'Community catalog', total: 1 }],
            items: [{ sourceId: 'catalog', itemId: 'design/meridian', title: 'Meridian', version: commit }],
        } });
        try {
            await act(async () => page.button('Import Meridian').click());
            expect(page.button('Save to happier-web')).toBeDefined();
            const beforeSave = calls.length;
            await act(async () => page.button('Save to happier-web').click());
            expect(calls.slice(beforeSave).map(call => call.actionId)).toEqual(['artifact.create', DESIGN_ACTION_IDS.attach]);
            expect(page.container.textContent).toContain('happier-web design system');
            expect(page.button('Open preview')).toBeDefined();
            await act(async () => page.button('Open preview').click());
            expect(page.container.querySelector('.dss-pv')).not.toBeNull();
            expect(calls.slice(beforeSave)).toHaveLength(2);
        } finally { await page.unmount(); }

        const beforeReopen = calls.length;
        const reopened = await mount({ executeAction, source: current });
        try {
            expect(reopened.button('Open preview')).toBeDefined();
            const coldActions = [DESIGN_ACTION_IDS.settings, LIST, 'projects.sources.read', 'artifact.get'];
            expect(calls.slice(beforeReopen).map(call => call.actionId)).toEqual(coldActions);
            await act(async () => reopened.button('Open preview').click());
            expect(reopened.container.querySelector('.dss-pv')).not.toBeNull();
            expect(calls.slice(beforeReopen).map(call => call.actionId)).toEqual(coldActions);
        } finally { await reopened.unmount(); }
    });

    it('M-N7 settles linked works from the host Artifact listing while the Machine-placed work/list never answers', async () => {
        const { calls, executeAction } = transport({
            [DESIGN_ACTION_IDS.settings]: () => ({ preferences: {} }),
            [DESIGN_ACTION_IDS.list]: () => new Promise(() => undefined),
            [LIST]: () => ({ items: [{ artifactId: 'landing', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Landing Redesign' }, updatedAt: Date.now() }],
                nextCursor: null }),
            'projects.sources.read': () => ({ ok: true, source: { ...SOURCE, revision: 4 }, canManage: true }),
        });
        const page = await mount({ executeAction, source: SOURCE });
        try {
            expect(page.container.textContent).not.toContain('Loading design works…');
            expect(page.button('Landing Redesign')).toBeDefined();
            expect(calls.find(call => call.actionId === LIST)?.input).toEqual({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey: 'happier-web' });
            expect(calls.some(call => call.actionId === DESIGN_ACTION_IDS.list)).toBe(false);
        } finally { await page.unmount(); }
    });

    it('says what the Session handoff did with a refine request, passing a failure’s own message through', () => {
        expect(refineOutcome({ kind: 'sendResult' })).toBe('Sent to your Session.');
        expect(refineOutcome({ kind: 'approvalPending' })).toBe('Waiting for approval before it is sent.');
        expect(refineOutcome({ kind: 'failed', phase: 'send', failure: { message: 'The Session is archived.' } })).toBe('The Session is archived.');
        expect(refineOutcome(undefined)).toBe('The request could not be sent.');
    });
});
