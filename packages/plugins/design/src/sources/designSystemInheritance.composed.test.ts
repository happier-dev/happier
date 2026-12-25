import { DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1 } from '@happier-dev/plugin-sdk/resources';
import { describe, expect, it } from 'vitest';
import {
    ProjectSourcesUpdateInputV1Schema,
    prepareProjectSourceUpdateV1,
    rehydratePluginContributionPointSemanticsV1,
    BrowserCommandDispatchResultV1Schema,
} from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { SessionsService } from '@happier-dev/plugin-sdk/sessions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { BrowserContextItemV1Schema } from '@happier-dev/plugin-sdk/browser';
import type { BrowserEventV1 } from '@happier-dev/plugin-sdk/browser';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { activate, activateAccount, manifest as designManifest } from '../manifest.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { designSourceActions } from '../actions/designSourceActions.js';

const proposed = {
    serverId: 'home', sourceId: 'project', expectedRevision: 1,
    patch: {
        designBreakpoints: [1440, 390],
        attachment: { kind: 'attach', attachment: {
            purpose: 'design_system', ref: { kind: 'design_system', artifactId: 'system' },
            revision: { kind: 'published', bodyVersion: 3 },
        } },
    },
};

describe('Project Design System attachment admission', () => {
    it('qualifies the published reference and verifies the selected revision with the requester reader', async () => {
        const input = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const result = await prepareProjectSourceUpdateV1({
            input,
            readSource: async () => { throw new Error('Unchanged audience should not require a separate Source read'); },
            readArtifact: async (ref, options) => {
                expect(ref).toEqual({ kind: 'design_system', artifactId: 'system', serverId: 'home' });
                expect(options?.bodyVersion).toBe(3);
                return { artifactId: ref.artifactId, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 } };
            },
        });
        expect(result).toEqual({ ok: true });
    });

    it('returns the saved attachment and reads the selected System once through Project Source admission', async () => {
        const { serverId, sourceId, expectedRevision, patch } = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const source = { id: sourceId, revision: expectedRevision, name: 'Checkout', owner: { kind: 'account', accountId: 'designer' } };
        const attachment = { ...proposed.patch.attachment.attachment,
            ref: { ...proposed.patch.attachment.attachment.ref, serverId } };
        const saved = { ...source, revision: expectedRevision + 1, designBreakpoints: patch.designBreakpoints, attachments: [attachment] };
        const systemReads: number[] = [];
        const readSystem = (bodyVersion: number) => {
            systemReads.push(bodyVersion);
            return { artifactId: attachment.ref.artifactId, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 },
                revision: { headerVersion: 1, bodyVersion } };
        };
        const actions = {
            async execute(id: string, value: unknown) {
                if (id === 'projects.sources.read') return { ok: true, source, canManage: true };
                if (id === 'artifact.get') {
                    const requested = value as { artifactId: string; revision: { bodyVersion: number } };
                    expect(requested.artifactId).toBe(attachment.ref.artifactId);
                    return { artifact: readSystem(requested.revision.bodyVersion) };
                }
                if (id === 'projects.sources.update') {
                    const update = ProjectSourcesUpdateInputV1Schema.parse(value);
                    expect(update).toMatchObject({
                        serverId, sourceId, expectedRevision, patch: { designBreakpoints: patch.designBreakpoints,
                            attachment: { kind: 'attach', attachment } },
                    });
                    const prepared = await prepareProjectSourceUpdateV1({ input: update,
                        readSource: async () => { throw new Error('Already selected Project Source'); },
                        readArtifact: async (ref, options) => {
                            expect(ref).toEqual(attachment.ref);
                            expect(options?.bodyVersion).toBe(attachment.revision.bodyVersion);
                            return readSystem(options!.bodyVersion!);
                        },
                    });
                    if (!prepared.ok) return prepared;
                    return { ok: true, source: saved };
                }
                throw new Error(`Unexpected Action ${id}`);
            },
        } as ActionsService;
        const kit = await createPluginTestkit({ manifest: designManifest, module: { activate, activateAccount }, services: { actions } });
        try {
            const result = await kit.invokeAction(DESIGN_ACTION_IDS.attach, { sourceId, serverId, expectedRevision,
                artifactId: attachment.ref.artifactId, revision: attachment.revision,
                breakpoints: proposed.patch.designBreakpoints }, { accountScope: { serverId, accountId: 'designer' }, surface: 'ui' });
            expect(result).toEqual({ sourceId, revision: saved.revision, source: saved });
            expect(systemReads).toEqual([attachment.revision.bodyVersion]);
        } finally { await kit.dispose(); }
    });

    it('returns typed unavailable when a Source viewer cannot open the Artifact', async () => {
        const input = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const result = await prepareProjectSourceUpdateV1({
            input,
            readSource: async () => { throw new Error('Source membership does not grant Artifact access'); },
            readArtifact: async () => null,
        });
        expect(result).toEqual({ ok: false, error: 'artifact_unavailable' });
    });

    it('says for which Project a Design System is shared with the Team that owns it', async () => {
        const { serverId, sourceId, expectedRevision, patch } = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const team = { kind: 'team', teamId: 'design-team' };
        const { ref, revision } = proposed.patch.attachment.attachment;
        const shares: unknown[] = [];
        const actions = {
            async execute(id: string, value: unknown) {
                if (id === 'projects.sources.read') return { ok: true, canManage: true, source: { id: sourceId, revision: expectedRevision, name: 'Checkout', owner: team } };
                if (id === 'artifact.get') return { artifact: { artifactId: ref.artifactId, header: { kind: 'design_system.v1' },
                    revision: { headerVersion: 1, bodyVersion: revision.bodyVersion } } };
                if (id === 'artifact.access.grants.list') return { missingAudience: [team] };
                if (id === 'artifact.access.grants.set') { shares.push(value); throw Object.assign(new Error('share_record_unavailable'), { code: 'share_record_unavailable' }); }
                throw new Error(`Unexpected Action ${id} after a refused share`);
            },
        } as ActionsService;
        const kit = await createPluginTestkit({ manifest: designManifest, module: { activate, activateAccount }, services: { actions } });
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.attach, { sourceId, serverId, expectedRevision,
                artifactId: ref.artifactId, revision, breakpoints: patch.designBreakpoints },
            { accountScope: { serverId, accountId: 'designer' }, surface: 'ui' })).rejects.toBeDefined();
            expect(shares).toEqual([{ artifactId: ref.artifactId, principal: team, accessLevel: 'view', projectSourceId: sourceId }]);
        } finally { await kit.dispose(); }
    });

    it('attaches a Design System the Team owns without sharing it again', async () => {
        const { serverId, sourceId, expectedRevision } = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const team = { kind: 'team', teamId: 'design-team' };
        const { ref, revision } = proposed.patch.attachment.attachment;
        const source = { id: sourceId, revision: expectedRevision, name: 'Checkout', owner: team };
        const calls: string[] = [];
        const actions = {
            async execute(id: string) {
                calls.push(id);
                if (id === 'projects.sources.read') return { ok: true, canManage: true, source };
                if (id === 'artifact.get') return { artifact: { artifactId: ref.artifactId, owner: team, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 },
                    revision: { headerVersion: 1, bodyVersion: revision.bodyVersion } } };
                if (id === 'projects.sources.update') return { ok: true, source: { ...source, revision: expectedRevision + 1 } };
                throw new Error(`Unexpected Action ${id} for the Team's own System`);
            },
        } as ActionsService;
        const kit = await createPluginTestkit({ manifest: designManifest, module: { activate, activateAccount }, services: { actions } });
        try {
            await kit.invokeAction(DESIGN_ACTION_IDS.attach, { sourceId, serverId, expectedRevision, artifactId: ref.artifactId, revision },
                { accountScope: { serverId, accountId: 'designer' }, surface: 'ui' });
            expect(calls).toEqual(['projects.sources.read', 'artifact.get', 'projects.sources.update']);
        } finally { await kit.dispose(); }
    });

    it('refuses the wrong Artifact kind before preparing or changing a Team grant', async () => {
        const { serverId, sourceId, expectedRevision, patch } = ProjectSourcesUpdateInputV1Schema.parse(proposed);
        const source = { id: sourceId, revision: expectedRevision, name: 'Checkout', owner: { kind: 'team', teamId: 'design-team' } };
        const { ref, revision } = proposed.patch.attachment.attachment;
        const actions = {
            async execute(id: string) {
                if (id === 'projects.sources.read') return { ok: true, source, canManage: true };
                if (id === 'artifact.get') return { artifact: { artifactId: ref.artifactId,
                    header: { kind: 'prompt_doc.v2' }, revision: { headerVersion: 1, bodyVersion: revision.bodyVersion } } };
                throw new Error(`Unexpected Action ${id} for an ineligible Artifact`);
            },
        } as ActionsService;
        const kit = await createPluginTestkit({ manifest: designManifest, module: { activate, activateAccount }, services: { actions } });
        try {
            await expect(kit.invokeAction(DESIGN_ACTION_IDS.attach, { sourceId, serverId, expectedRevision,
                artifactId: ref.artifactId, revision, breakpoints: patch.designBreakpoints },
            { accountScope: { serverId, accountId: 'designer' }, surface: 'ui' })).rejects.toMatchObject({ code: 'artifact_wrong_kind' });
        } finally { await kit.dispose(); }
    });
});
it('publishes the pinned Design registry sources through the plugin manifest', () => {
    const declared = designManifest.contributes.registrySources?.filter(source => source.format === 'design-md');
    expect(declared).toEqual(Object.entries(DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1)
        .map(([id, source]) => expect.objectContaining({ id, kinds: ['designSystem'], url: source.url })));
});

it('publishes the strict evidence extractor protocol in the plugin manifest', () => {
    const point = designManifest.contributes.pluginContributionPoints?.find(({ id }) => id === 'evidence-extract');
    expect(point?.protocols).toEqual([expect.objectContaining({ id: 'happier.design/evidence-extract', version: 1 })]);
    const protocol = point?.protocols[0];
    if (!protocol) throw new Error('Expected the published extraction protocol');
    const extract = rehydratePluginContributionPointSemanticsV1(protocol)?.operations.find(({ role }) => role === 'extract');
    if (extract?.input.kind !== 'protocolDefined') throw new Error('Expected typed extraction input');

    const input = { sourceRef: 'source-1' };
    expect(extract.input.schema.safeParse(input).success).toBe(true);
    expect(extract.input.schema.safeParse({ ...input, projectRef: 'project-1' }).success).toBe(true);
    expect(extract.input.schema.safeParse({ projectRef: 'project' }).success).toBe(false);
    expect(extract.input.schema.safeParse({ ...input, allowInput: true }).success).toBe(false);
    const result = { evidenceRef: 'evidence-1', completeness: 'partial' };
    expect(extract.resultSchema.safeParse(result).success).toBe(true);
    expect(extract.resultSchema.safeParse({ ...result, completeness: 'unknown' }).success).toBe(false);
});

it.each(['app.css', 'tokens.css'])('extracts and blends checkout evidence with theme path %s, reading each file once', async themeCssPath => {
    const checkout = { projectKey: 'checkout-project', workspace: { serverId: 'requester-home', workspaceId: 'checkout', machineId: 'requester-machine', rootPath: '/project/checkout' } };
    const unexpectedFs = async () => { throw new Error('Unexpected filesystem operation'); };
    const fileReads: string[] = [];
    const kit = await createPluginTestkit({ manifest: designManifest, module: { activate, activateAccount }, services: {
        fs: {
            getPluginDataDirectory: unexpectedFs, observeMachinePath: unexpectedFs, prepareDownload: unexpectedFs,
            writeFile: unexpectedFs, stat: unexpectedFs, list: unexpectedFs, remove: unexpectedFs,
            readFile: unexpectedFs,
        },
        worktreeEnvironment: {
            readDotenv: unexpectedFs,
            listDotenv: unexpectedFs,
            async readFiles({ paths, ...scope }) {
                expect(scope).toEqual(checkout);
                fileReads.push(...paths);
                const files: Record<string, string> = {
                    'DESIGN.md': 'Use plain language.',
                    'tokens.css': ':root { --background: #fff; --foreground: #000 }',
                    'app.css': '@theme { --spacing-panel: 24px }',
                    'tailwind.config.json': JSON.stringify({
                        theme: { extend: { colors: { accent: { 500: '#5d53d9' } }, borderRadius: { panel: '12px' } } },
                    }),
                };
                return paths.map(path => files[path] === undefined ? undefined : new TextEncoder().encode(files[path]));
            },
        },
    } });
    try {
        const extracted = await kit.invokeAction(DESIGN_ACTION_IDS.extract, { kind: 'repo', themeCssPath, checkout }) as { evidence: import('./designEvidenceV1.js').DesignEvidenceV1 };
        expect(extracted.evidence).toMatchObject({ completeness: 'partial', aspects: { colors: { origin: 'declared' } } });
        const result = await kit.invokeAction(DESIGN_ACTION_IDS.blend, { evidence: [extracted.evidence] }, { accountScope: { serverId: 'home', accountId: 'designer' }, surface: 'ui' });
        expect(result).toMatchObject({
            designMarkdown: expect.stringContaining('Use plain language.'),
            contrast: [{ ratio: 21, foreground: '--sc-foreground', background: '--sc-background' }],
        });
        if (themeCssPath === 'app.css') expect(result).toHaveProperty('tokensCss', expect.stringContaining('--sc-spacing-panel: 24px'));
        expect(result).toHaveProperty('tokensCss', expect.stringContaining('--sc-color-accent-500: #5d53d9'));
        expect(result).toHaveProperty('tokensCss', expect.stringContaining('--sc-radius-panel: 12px'));
        expect(fileReads).toEqual(['DESIGN.md', 'tokens.css', 'tailwind.config.json', ...(themeCssPath === 'app.css' ? ['app.css'] : [])]);
    } finally { await kit.dispose(); }
});

it('reads the captured Window image while accessibility evidence is still in flight', async () => {
    const media = { mediaId: 'image-1', mediaKind: 'image' as const, sizeBytes: 4, width: 1, height: 1, file: {
        sessionId: 'requester-session', storage: 'session' as const, path: 'media/window.png', sha256: 'a'.repeat(64), mimeType: 'image/png' as const,
    } };
    const actions = {
        async execute(id: string) {
            if (id === 'computer.target.select') return { sourceId: 'selected-window', access: 'see' };
            if (id === 'computer.capture') return { status: 'captured', media };
            if (id === 'computer.query') {
                await Promise.resolve();
                expect(imageRead).toBe(true);
                return { status: 'queried', accessibility: { nodes: [{ role: 'button' }] } };
            }
            throw new Error(`Unexpected Action ${id}`);
        },
    } as ActionsService;
    let imageRead = false;
    const sessions = { current: { media: { async readImagePixels(reference: unknown) {
        expect(reference).toEqual(media);
        imageRead = true;
        return { width: 1, height: 1, rgba: Uint8Array.of(17, 34, 51, 255) };
    } } } } as SessionsService;
    await expect(designSourceActions[DESIGN_ACTION_IDS.extract].run({
        kind: 'window', machineId: 'requester-machine', displayId: 'display', pid: 1, windowId: 1,
    }, { signal: new AbortController().signal, services: { actions, sessions } } as PluginInvocationContext)).resolves.toMatchObject({
        evidence: { source: 'window', locator: 'computer:selected-window', revision: media.file.sha256,
            aspects: { components: { markdown: expect.stringContaining('button') } } },
    });
});

it.each(['ready on open', 'ready on listing', 'still loading'] as const)('reads a Website with navigation %s', async state => {
    const readyOnOpen = state === 'ready on open';
    const browserSessionId = 'requester-session';
    const viewId = 'reference';
    const input = { kind: 'website', url: 'https://website.example.com/page', viewId };
    const view = { browserSessionId, viewId };
    const navigation = (loadingState: 'loading' | 'ready', navigationGeneration: number): BrowserEventV1 => ({
        ...view, kind: 'navigationStateChanged', eventId: `event-${navigationGeneration}`, occurredAt: 1,
        currentUrl: 'https://redirect.example.com/article', loadingState, navigationGeneration, canGoBack: false, canGoForward: false,
    });
    const media = { mediaId: 'image-1', mediaKind: 'image' as const, sizeBytes: 4, width: 1, height: 1, file: {
        sessionId: 'requester-session', storage: 'session' as const, path: 'media/reference.png', sha256: 'a'.repeat(64), mimeType: 'image/png' as const,
    } };
    const calls: string[] = [];
    let browserLifetime: AbortSignal | undefined;
    const actions = {
        async execute(id: string, value: unknown, options?: { signal: AbortSignal }) {
            calls.push(id);
            if (id === 'browser.view.open') {
                expect(value).toMatchObject({ browserSessionId, retireOnAbort: true });
                browserLifetime = options?.signal;
                return BrowserCommandDispatchResultV1Schema.parse({
                v: 1, status: 'dispatched', commandId: (value as { commandId: string }).commandId, adapterKind: 'chromiumSidecar',
                events: [navigation(readyOnOpen ? 'ready' : 'loading', 0)],
                });
            }
            if (id === 'browser.view.list') return { protocolVersion: 1, views: [{ ...view, sourceId: viewId, platform: 'web',
                target: { kind: 'externalUrl', targetId: viewId, url: input.url }, adapterKind: 'chromiumSidecar',
                events: [navigation(state === 'still loading' ? 'loading' : 'ready', readyOnOpen ? 0 : 1)],
            }] };
            if (id === 'browser.context.captureScreenshot') {
                const navigationGeneration = readyOnOpen ? 0 : 1;
                expect(value).toEqual({ ...view, navigationGeneration, includeDesignStyles: true });
                return BrowserContextItemV1Schema.parse({
                    v: 1, contextId: 'capture', kind: 'browserScreenshot', sourceViewId: viewId, sourceAdapterKind: 'chromiumSidecar',
                    fidelity: 'cdp', capturedAtMs: 1, navigationGeneration, lifecycleState: 'available', redactionLevel: 'metadataOnly',
                    media, designStyles: { background: '#112233' },
                });
            }
            throw new Error(`Unexpected Action ${id}`);
        },
    } as ActionsService;
    const sessions = { current: { media: { async readImagePixels(reference: unknown) {
        expect(reference).toEqual(media);
        return { width: 1, height: 1, rgba: Uint8Array.of(17, 34, 51, 255) };
    } } } } as SessionsService;
    const kit = await createPluginTestkit({ manifest: designManifest, module: { activate }, services: { actions, sessions } });
    try {
        await expect(kit.invokeAction(DESIGN_ACTION_IDS.extract, { ...input, browserSessionId: 'someone-else' }, { sessionId: 'requester-session' })).rejects.toMatchObject({ code: 'session_access_denied' });
        expect(calls).toEqual([]);
        const result = kit.invokeAction(DESIGN_ACTION_IDS.extract, input, { sessionId: browserSessionId });
        if (state === 'still loading') await expect(result).rejects.toMatchObject({ code: 'design_website_loading' });
        else await expect(result).resolves.toMatchObject({ evidence: { source: 'website', locator: 'https://redirect.example.com' } });
        expect(browserLifetime?.aborted).toBe(true);
        expect(calls).toEqual([
            'browser.view.open',
            ...(readyOnOpen ? [] : ['browser.view.list']),
            ...(state === 'still loading' ? [] : ['browser.context.captureScreenshot']),
        ]);
    } finally { await kit.dispose(); }
});
