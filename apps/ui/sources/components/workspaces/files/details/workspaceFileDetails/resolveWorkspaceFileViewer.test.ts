import { describe, expect, it } from 'vitest';

import type {
    OpenableContentMetadataV1,
    PluginOpenableContentViewerContributionV1,
} from '@happier-dev/protocol/plugins/openableContentViewerV1';
import type {
    WorkspaceFileViewerPreferencesV1,
} from '@happier-dev/protocol/account/settings/workspaceFileViewerPreferencesV1';
import { accountSettingsParse} from '@happier-dev/protocol/account/settings/accountSettings';
import { serializeOpenableContentPreferenceSelectorV1 } from '@happier-dev/protocol/plugins/openableContentViewerV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import {
    computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1,
    normalizePluginUiDestinationBindingV1,
    PluginUiArtifactsManifestEntryV2Schema,
} from '@happier-dev/protocol/plugins/ui';

import type {
    PluginUiOpenableContentViewerProjection,
    PluginUiSurfacePlacementProjection,
} from '@/sync/domains/plugins/ui/projection';
import { EMPTY_PLUGIN_UI_PROJECTION, normalizePluginInstalledUiDeclarations } from '@/sync/domains/plugins/ui/projection';
import { resolveArtifactFileViewer } from '@/components/artifacts/artifactFileViewer';
import { createPluginUiProjectionUnionPublication, mergeInstalledPluginUiProjections, readPluginUiContributionSupplies } from '@/sync/domains/plugins/ui/projectionUnion';

import {
    isWorkspaceFileOpenableContentViewerEligible,
    isWorkspaceFileViewerExtensionDefault,
    resolveWorkspaceFileViewer,
    resolveWorkspaceFileViewerCandidates,
    resolveWorkspaceFileViewerChoiceModel,
    type WorkspaceFileViewerCandidate,
} from './resolveWorkspaceFileViewer';

const markdownMetadata: OpenableContentMetadataV1 = {
    contentClass: 'text',
    mimeType: 'text/markdown',
    extension: '.md',
};

type WorkspaceFileViewerDeclaration = Extract<PluginOpenableContentViewerContributionV1, { destination: string }>;

function viewer(input: Readonly<{
    id: string;
    mimeTypes?: readonly string[];
    extensions?: readonly string[];
}>): WorkspaceFileViewerDeclaration {
    return {
        id: input.id,
        destination: `${input.id}-view`,
        contentClasses: ['text'],
        ...(input.mimeTypes ? { mimeTypes: [...input.mimeTypes] } : {}),
        ...(input.extensions ? { extensions: [...input.extensions] } : {}),
    };
}

function candidate(input: Readonly<{
    pluginId: string;
    viewer: WorkspaceFileViewerDeclaration;
    targetKind?: 'project' | 'session' | 'app';
    instancePolicy?: 'singleton' | 'multiple';
}>): WorkspaceFileViewerCandidate {
    const { id, destination, ...selector } = input.viewer;
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: input.pluginId,
        destinationId: destination,
        rendererId: `${id}-renderer`,
        container: 'detailsTab',
        target: { kind: input.targetKind ?? 'session' },
        instancePolicy: input.instancePolicy,
    });
    if (!binding) throw new Error('test viewer destination binding must be admitted');
    const entry = {
        id: `openableContentViewer:${input.pluginId}:${id}`,
        pluginId: input.pluginId,
        contributionKind: 'openableContentViewer',
        descriptorId: id,
        identity: { pluginId: input.pluginId, localId: id },
        viewer: selector,
        destination: { pluginId: input.pluginId, localId: destination },
    } satisfies PluginUiOpenableContentViewerProjection;
    const placement = {
        id: `surfacePlacement:${input.pluginId}:${destination}`,
        pluginId: input.pluginId,
        occurrenceId: `${input.pluginId}-occurrence`,
        contributionKind: 'surfacePlacement',
        descriptorId: destination,
        binding,
        target: binding.target,
        renderer: { kind: 'declarative', contributionId: `${id}-renderer` },
        display: { developerFallback: id },
        availability: { state: 'available', reason: 'available', diagnostics: [] },
        headerActions: [],
    } satisfies PluginUiSurfacePlacementProjection;
    return { entry, placement };
}

function preferences(selections: WorkspaceFileViewerPreferencesV1['selections']): WorkspaceFileViewerPreferencesV1 {
    return { v: 1, selections };
}

function keptArtifactViewerInput(name: string, mime: string, projection: Parameters<typeof resolveArtifactFileViewer>[0]['projection']) {
    return {
        artifactId: 'document', name, mime,
        reference: { blobId: '4a294370-7575-4e56-9220-ea2c06025f32', mime, sizeBytes: 1, sha256: '0'.repeat(64) },
        readBytes: async () => new Uint8Array(1),
        scope: { serverId: 'home', accountId: 'account' },
        projection,
        formFactor: 'tablet',
    } as const;
}

describe('resolveWorkspaceFileViewer', () => {
    it('launches the opened PowerPoint Artifact edition with its own picture notice', () => {
        const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        const { entry, placement: destination } = candidate({
            pluginId: 'happier.document-previews', targetKind: 'app',
            viewer: { id: 'pptx-app-viewer', destination: 'pptx-app-file', contentClasses: ['binary'],
                mimeTypes: [mime], defaultForExtensions: true },
        });
        const placement: PluginUiSurfacePlacementProjection = {
            ...destination, renderer: { kind: 'hostedWeb', contributionId: 'office-pptx-kept' },
        };
        const input = {
            ...keptArtifactViewerInput('deck.pptx', mime, { ...EMPTY_PLUGIN_UI_PROJECTION,
                openableContentViewersById: { [entry.id]: entry }, surfacePlacementsById: { [placement.id]: placement } }),
            platform: 'web',
        } as const;
        const edited = resolveArtifactFileViewer({ ...input, bodyVersion: 7, previousPictureMayRemain: true });
        expect(edited?.placement).toEqual(placement);
        expect(edited?.launch).toEqual({ format: 'pptx', writable: false, previousPictureMayRemain: true });
        expect(resolveArtifactFileViewer({ ...input, bodyVersion: 6 })?.launch).toEqual({ format: 'pptx', writable: false });
    });

    it('launches a kept workbook on the page that can show and take back a change', () => {
        const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        const { entry, placement: destination } = candidate({
            pluginId: 'happier.document-previews', targetKind: 'app',
            viewer: { id: 'xlsx-app-viewer', destination: 'xlsx-app-file', contentClasses: ['binary'],
                mimeTypes: [mime], defaultForExtensions: true },
        });
        const placement: PluginUiSurfacePlacementProjection = {
            ...destination, renderer: { kind: 'hostedWeb', contributionId: 'office-xlsx-kept' },
        };
        const input = {
            ...keptArtifactViewerInput('Prices', mime, { ...EMPTY_PLUGIN_UI_PROJECTION,
                openableContentViewersById: { [entry.id]: entry }, surfacePlacementsById: { [placement.id]: placement } }),
            platform: 'web', bodyVersion: 3,
        } as const;
        expect(resolveArtifactFileViewer(input)?.launch).toEqual({ format: 'xlsx', writable: false });
        expect(resolveArtifactFileViewer({ ...input, writableRevision: { headerVersion: 1, bodyVersion: 3 } })?.launch)
            .toEqual({ format: 'xlsx', writable: true });
    });

    it.each(['ios', 'android', 'desktop'] as const)('opens the Office quick previews from Files on %s without hosted engines', async platform => {
        const { manifest: sourceManifest } = await import('../../../../../../../../packages/plugins/document-previews/src/manifest');
        const manifest = PluginPortableReleaseManifestV1Schema.parse(sourceManifest);
        // Only the React Native preview assets are delivered in this package.
        const artifacts = ['docx', 'xlsx', 'pptx'].map(artifactId => {
            const entry = `react-native/${artifactId}/entry.cjs.bundle`;
            const bytes = new TextEncoder().encode('exports.renderSurface = () => null;');
            return PluginUiArtifactsManifestEntryV2Schema.parse({
                artifactId, tier: 'reactNative', entry, hostUiApiRange: '^1.0.0',
                files: [{ relativePath: entry, byteSize: bytes.byteLength, digest: computePluginUiArtifactSha256DigestV1(bytes) }],
                digest: computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]),
                builtWith: { bundler: 'esbuild', version: '0.27.2' },
                executable: { exports: ['renderSurface'] },
            });
        });
        const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest, artifacts), platform);

        const word = resolveArtifactFileViewer({
            ...keptArtifactViewerInput('document.docx',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document', projection),
            platform, bodyVersion: 7,
        });
        expect(word?.placement).toMatchObject({
            descriptorId: 'docx-app-file',
            renderer: { kind: 'reactNative', contributionId: 'docx' },
        });
        expect(word?.launch).toBeUndefined();

        for (const targetKind of ['project', 'session'] as const) {
            const availablePluginViewers = resolveWorkspaceFileViewerCandidates({ projection, targetKind, platform, formFactor: 'tablet' });
            for (const [extension, format] of [['.docx', 'docx'], ['.xlsx', 'xlsx'], ['.xlsm', 'xlsx'], ['.pptx', 'pptx']]) {
                const selected = resolveWorkspaceFileViewer({
                    metadata: { contentClass: 'binary', extension },
                    availablePluginViewers,
                    preferences: preferences({}),
                });
                expect(selected, `${targetKind} ${extension}`).toMatchObject({
                    kind: 'plugin',
                    candidate: {
                        identity: { pluginId: manifest.id, localId: `${format}-${targetKind}-file-viewer` },
                        candidate: { placement: { renderer: { kind: 'reactNative', contributionId: format }, availability: { state: 'available' } } },
                    },
                });
            }
        }
    });

    it.each([
        { pluginId: 'happier.asciinema', format: 'cast', contentClass: 'text' as const,
            sessionId: 'cast-session', projectId: 'cast-project' },
        { pluginId: 'happier.document-previews', format: 'docx', contentClass: 'binary' as const,
            sessionId: 'docx-session-file-viewer', projectId: 'docx-project-file-viewer' },
    ])('honors $pluginId viewer preferences across Session and Project targets', ({ pluginId, format, contentClass, sessionId, projectId }) => {
        const viewers = (['session', 'project'] as const).map(targetKind => candidate({ pluginId, targetKind,
            viewer: { id: targetKind === 'session' ? sessionId : projectId, destination: `view-${targetKind}`,
                contentClasses: [contentClass], extensions: [`.${format}`], defaultForExtensions: true } }));
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION,
            openableContentViewersById: Object.fromEntries(viewers.map(view => [view.entry.id, view.entry])),
            surfacePlacementsById: Object.fromEntries(viewers.map(view => [view.placement.id, view.placement])) };
        for (const target of viewers) {
            const preferred = viewers.find(view => view !== target)!;
            const model = resolveWorkspaceFileViewerChoiceModel({
                metadata: { contentClass, extension: `.${format}` },
                preferences: preferences({ [`extension:.${format}`]: { kind: 'plugin', pluginId,
                    contributionLocalId: preferred.entry.identity.localId } }),
                projection, availablePluginViewers: [target],
            });
            expect(model.selected).toMatchObject({ kind: 'plugin', candidate: { identity: target.entry.identity } });
            expect(model.unavailablePreference).toBeUndefined();
        }
    });

    it.each([
        { preferredTarget: 'session' as const, extensions: ['.cast', '.txt'] },
        { preferredTarget: 'project' as const, extensions: ['.cast'] },
    ])('keeps unavailable intent when a sibling differs or the preferred contribution already targets this surface ($preferredTarget)', ({ preferredTarget, extensions }) => {
        const preferred = candidate({ pluginId: 'happier.asciinema', targetKind: preferredTarget,
            viewer: { id: 'preferred', destination: 'preferred-view', contentClasses: ['text'], extensions } });
        const current = candidate({ pluginId: 'happier.asciinema', targetKind: 'project',
            viewer: { id: 'current', destination: 'current-view', contentClasses: ['text'], extensions: ['.cast'] } });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION,
            openableContentViewersById: { [preferred.entry.id]: preferred.entry, [current.entry.id]: current.entry },
            surfacePlacementsById: { [preferred.placement.id]: preferred.placement, [current.placement.id]: current.placement } };
        const model = resolveWorkspaceFileViewerChoiceModel({ metadata: { contentClass: 'text', extension: '.cast' },
            preferences: preferences({ 'extension:.cast': { kind: 'plugin', pluginId: 'happier.asciinema', contributionLocalId: 'preferred' } }),
            projection, availablePluginViewers: [current] });
        expect(model.selected).toEqual({ kind: 'builtin' });
        expect(model.unavailablePreference).toEqual({ pluginId: 'happier.asciinema', contributionLocalId: 'preferred' });
    });

    it('never classifies a path-scoped declaration as a generic JSON extension default', () => {
        const design = candidate({ pluginId: 'happier.design', targetKind: 'project', viewer: {
            id: 'design', destination: 'design-view', contentClasses: ['text'],
            extensions: ['.json'], defaultForExtensions: true, relativePathPattern: '.happier/designs/*/work.json',
        } });
        expect(isWorkspaceFileViewerExtensionDefault(design, '.json')).toBe(false);
    });

    it('opens the declared SQLite viewer when the Account destination carries the same Machine supply', () => {
        const sqlite = candidate({ pluginId: 'happier.database', targetKind: 'project', viewer: {
            id: 'database', destination: 'database-view', contentClasses: ['binary'],
            extensions: ['.sqlite'], defaultForExtensions: true,
        } });
        const executionOrigin = { serverIdentityId: 'srv_home', materializationRef: {
            pluginId: 'happier.database', machineId: 'machine', materializationId: 'installation',
        } };
        const machine = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            generation: 1,
            openableContentViewersById: { [sqlite.entry.id]: { ...sqlite.entry, executionOrigin } },
            surfacePlacementsById: { [sqlite.placement.id]: { ...sqlite.placement, executionOrigin } },
        };
        const publication = createPluginUiProjectionUnionPublication().publish([{
            machineId: 'machine', serverId: 'home', projection: machine, phase: 'current', interactionEnabled: true,
        }], new Map([['happier.database', executionOrigin]]));
        const accountPlacement: PluginUiSurfacePlacementProjection = {
            ...sqlite.placement,
            occurrenceId: 'account-selection',
            hostAccountOrigin: { serverId: 'home', accountId: 'account', custodyId: 'account-selection', sourceCustody: {
                kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-database-workbench' },
            } },
            hostSupplies: [],
        };
        const account = { ...EMPTY_PLUGIN_UI_PROJECTION, surfacePlacementsById: { [accountPlacement.id]: accountPlacement } };
        const projection = mergeInstalledPluginUiProjections([account], publication.pluginUiProjection);
        if (!projection) throw new Error('Expected the composed projection');

        const availablePluginViewers = resolveWorkspaceFileViewerCandidates({
            projection, targetKind: 'project', platform: 'web', formFactor: 'tablet',
        });
        expect(resolveWorkspaceFileViewer({ metadata: { contentClass: 'binary', extension: '.sqlite' },
            availablePluginViewers, preferences: preferences({}) })).toMatchObject({ kind: 'plugin', candidate: { identity: sqlite.entry.identity } });
        const withoutSupply = { ...projection, surfacePlacementsById: { [accountPlacement.id]: accountPlacement } };
        expect(resolveWorkspaceFileViewerCandidates({
            projection: withoutSupply, targetKind: 'project', platform: 'web', formFactor: 'tablet',
        })).toEqual([]);
        const [supply] = readPluginUiContributionSupplies(projection.surfacePlacementsById[accountPlacement.id]);
        if (!supply) throw new Error('Expected the Machine supply for the Account destination');
        const mismatchedPlacement: PluginUiSurfacePlacementProjection = { ...accountPlacement, hostSupplies: [{
            ...supply, executionOrigin: { ...executionOrigin, materializationRef: {
                ...executionOrigin.materializationRef, materializationId: 'other-installation',
            } },
        }] };
        expect(resolveWorkspaceFileViewerCandidates({
            projection: { ...projection, surfacePlacementsById: { [mismatchedPlacement.id]: mismatchedPlacement } },
            targetKind: 'project', platform: 'web', formFactor: 'tablet',
        })).toEqual([]);
    });

    it('uses the declared SQLite extension default until a saved preference applies', () => {
        const extensions = ['.sqlite', '.db', '.sqlite3'];
        const sqlite = candidate({ pluginId: 'happier.database', viewer: {
            id: 'database', destination: 'database-view', contentClasses: ['binary'], extensions,
        } });
        const declared = { ...sqlite, entry: { ...sqlite.entry, viewer: { ...sqlite.entry.viewer, defaultForExtensions: true as const } } };
        for (const extension of extensions) {
            const input = { metadata: { contentClass: 'binary' as const, extension }, availablePluginViewers: [declared] };
            expect(resolveWorkspaceFileViewer({ ...input, preferences: preferences({}) })).toMatchObject({ kind: 'plugin', candidate: { candidate: declared } });
            expect(resolveWorkspaceFileViewer({ ...input, preferences: preferences({ [`extension:${extension}`]: { kind: 'builtin' } }) })).toEqual({ kind: 'builtin' });
        }
        expect(resolveWorkspaceFileViewer({ metadata: { contentClass: 'binary', extension: '.dat' },
            availablePluginViewers: [declared], preferences: preferences({}) })).toEqual({ kind: 'builtin' });
    });

    it('can select a declared extension default without admitting snapshot-only viewers', () => {
        const viewer = { id: 'database', destination: 'database-view', contentClasses: ['binary' as const], extensions: ['.sqlite'] };
        const sqlite = candidate({ pluginId: 'happier.database', viewer: { ...viewer, defaultForExtensions: true } });
        const snapshot = candidate({ pluginId: 'example.snapshot', viewer });
        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: { contentClass: 'binary', extension: '.sqlite' }, metadataSource: 'filename',
            availablePluginViewers: [sqlite, snapshot], preferences: preferences({}),
        });
        expect(model.selected).toMatchObject({ kind: 'plugin', candidate: { candidate: sqlite } });
        expect(model.choices).not.toContainEqual(expect.objectContaining({ kind: 'plugin', candidate: expect.objectContaining({ candidate: snapshot }) }));
    });

    it('opens a file position in its admitted viewer despite a saved built-in preference', () => {
        const addressedViewer = candidate({ pluginId: 'example.notes', viewer: viewer({ id: 'notes', extensions: ['.md'] }) });
        const input = {
            metadata: markdownMetadata,
            preferences: preferences({ 'extension:.md': { kind: 'builtin' } }),
            filePosition: { pluginId: 'example.notes', position: { section: 'references' } },
        } as const;
        expect(resolveWorkspaceFileViewerChoiceModel({ ...input, availablePluginViewers: [addressedViewer] }).selected)
            .toMatchObject({ kind: 'plugin', candidate: { candidate: addressedViewer } });
        expect(resolveWorkspaceFileViewerChoiceModel({ ...input, availablePluginViewers: [] }).selected)
            .toEqual({ kind: 'builtin' });
    });

    it('offers a tab-local built-in text alternative without changing the Account preference', () => {
        const stored = preferences({});
        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: { contentClass: 'binary', mimeType: 'application/octet-stream', extension: '.bin' },
            preferences: stored, availablePluginViewers: [], builtinViewer: 'text',
        });
        expect(model.choices.slice(0, 2)).toEqual([{ kind: 'builtin' }, { kind: 'text' }]);
        expect(model.selected).toEqual({ kind: 'text' });
        expect(stored.selections).toEqual({});
    });
    it('offers Open as text only where the built-in view is not already the text', () => {
        const text = resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata, preferences: preferences({}), availablePluginViewers: [],
        });
        // A text file's Default already reads as text (Source): a second text entry would be noise on every file.
        expect(text.choices).toEqual([{ kind: 'builtin' }]);
        const opaque = resolveWorkspaceFileViewerChoiceModel({
            metadata: { contentClass: 'binary', mimeType: 'application/octet-stream', extension: '.bin' },
            preferences: preferences({}), availablePluginViewers: [],
        });
        expect(opaque.choices).toEqual([{ kind: 'builtin' }, { kind: 'text' }]);
        const picture = resolveWorkspaceFileViewerChoiceModel({
            metadata: { contentClass: 'image', mimeType: 'image/png', extension: '.png' },
            preferences: preferences({}), availablePluginViewers: [],
        });
        expect(picture.choices).toEqual([{ kind: 'builtin' }]);
        // A PDF, a video or a sound is binary bytes the built-in view already shows (FV5, FV6), so no text band.
        for (const mimeType of ['application/pdf', 'video/mp4', 'audio/wav']) {
            const document = resolveWorkspaceFileViewerChoiceModel({
                metadata: { contentClass: 'binary', mimeType }, preferences: preferences({}), availablePluginViewers: [],
            });
            expect(document.choices, mimeType).toEqual([{ kind: 'builtin' }]);
        }
    });
    it('excludes both live and first-hydration persisted editor scopes', () => {
        expect(isWorkspaceFileOpenableContentViewerEligible({
            isEditingFile: true,
            hasPersistedEditingDraft: false,
        })).toBe(false);
        expect(isWorkspaceFileOpenableContentViewerEligible({
            isEditingFile: false,
            hasPersistedEditingDraft: true,
        })).toBe(false);
        expect(isWorkspaceFileOpenableContentViewerEligible({
            isEditingFile: false,
            hasPersistedEditingDraft: false,
        })).toBe(true);
    });

    it('orders matching plugin choices deterministically without making one authoritative by default', () => {
        const extensionViewer = viewer({ id: 'extension', extensions: ['.md'] });
        const exactMimeViewer = viewer({ id: 'markdown', mimeTypes: ['text/markdown'] });

        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata,
            preferences: preferences({}),
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.zeta', viewer: extensionViewer }),
                candidate({ pluginId: 'plugin.alpha', viewer: exactMimeViewer }),
            ],
        });

        expect(model.selected).toEqual({ kind: 'builtin' });
        expect(model.choices).toMatchObject([
            { kind: 'builtin' },
            {
                kind: 'plugin',
                candidate: {
                    identity: { pluginId: 'plugin.alpha', localId: 'markdown' },
                    match: { selector: 'mimeExact', specificity: 3 },
                },
            },
            { kind: 'plugin', candidate: { identity: { pluginId: 'plugin.zeta', localId: 'extension' } } },
        ]);
    });

    it('breaks equal-strength choice ordering by qualified identity rather than install order', () => {
        const beta = viewer({ id: 'markdown', extensions: ['.md'] });
        const alpha = viewer({ id: 'markdown', extensions: ['.md'] });

        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata,
            preferences: preferences({}),
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.beta', viewer: beta }),
                candidate({ pluginId: 'plugin.alpha', viewer: alpha }),
            ],
        });

        expect(model.selected).toEqual({ kind: 'builtin' });
        expect(model.choices).toMatchObject([
            { kind: 'builtin' },
            { kind: 'plugin', candidate: { identity: { pluginId: 'plugin.alpha', localId: 'markdown' } } },
            { kind: 'plugin', candidate: { identity: { pluginId: 'plugin.beta', localId: 'markdown' } } },
        ]);
    });

    it('honors an available Settings-owned plugin preference over the deterministic match', () => {
        const preferenceKey = serializeOpenableContentPreferenceSelectorV1({ kind: 'extension', value: '.md' });
        const extensionViewer = viewer({ id: 'extension', extensions: ['.md'] });
        const exactMimeViewer = viewer({ id: 'markdown', mimeTypes: ['text/markdown'] });

        const selected = resolveWorkspaceFileViewer({
            metadata: markdownMetadata,
            preferences: preferences({
                [preferenceKey]: { kind: 'plugin', pluginId: 'plugin.zeta', contributionLocalId: 'extension' },
            }),
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.alpha', viewer: exactMimeViewer }),
                candidate({ pluginId: 'plugin.zeta', viewer: extensionViewer }),
            ],
        });

        expect(selected).toMatchObject({
            kind: 'plugin',
            candidate: { identity: { pluginId: 'plugin.zeta', localId: 'extension' } },
        });
    });

    it('keeps an unavailable plugin preference intact while visibly falling back to the built-in viewer', () => {
        const preferenceKey = serializeOpenableContentPreferenceSelectorV1({ kind: 'mime', value: 'text/markdown' });
        const source = preferences({
            ...Object.fromEntries(Array.from({ length: 96 }, (_, index) => [
                serializeOpenableContentPreferenceSelectorV1({ kind: 'extension', value: `.${'x'.repeat(250)}${index}` }),
                { kind: 'plugin', pluginId: 'plugin.retired', contributionLocalId: 'markdown' },
            ])),
            [preferenceKey]: { kind: 'plugin', pluginId: 'plugin.retired', contributionLocalId: 'markdown' },
        });
        expect(new TextEncoder().encode(JSON.stringify(source)).byteLength).toBeGreaterThan(16 * 1024);
        const storedPreferences = Object.freeze(accountSettingsParse(JSON.parse(JSON.stringify({
            workspaceFileViewerPreferencesV1: source,
        }))).workspaceFileViewerPreferencesV1);
        expect(storedPreferences).toEqual(source);
        const otherwiseMatchingViewer = viewer({
            id: 'markdown',
            mimeTypes: ['text/markdown'],
        });

        const selected = resolveWorkspaceFileViewer({
            metadata: markdownMetadata,
            preferences: storedPreferences,
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.available', viewer: otherwiseMatchingViewer }),
            ],
        });

        expect(selected).toEqual({ kind: 'builtin' });
        expect(storedPreferences.selections[preferenceKey]).toEqual({
            kind: 'plugin',
            pluginId: 'plugin.retired',
            contributionLocalId: 'markdown',
        });
        expect(resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata,
            preferences: storedPreferences,
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.available', viewer: otherwiseMatchingViewer }),
            ],
        }).unavailablePreference).toEqual({
            pluginId: 'plugin.retired',
            contributionLocalId: 'markdown',
        });
        expect(resolveWorkspaceFileViewer({ metadata: markdownMetadata, preferences: storedPreferences,
            availablePluginViewers: [candidate({ pluginId: 'plugin.retired', viewer: otherwiseMatchingViewer })],
        })).toMatchObject({ kind: 'plugin', candidate: { identity: { pluginId: 'plugin.retired', localId: 'markdown' } } });
    });

    it('honors an explicit built-in preference', () => {
        const preferenceKey = serializeOpenableContentPreferenceSelectorV1({ kind: 'class', value: 'text' });
        const pluginViewer = viewer({ id: 'markdown', mimeTypes: ['text/markdown'] });

        expect(resolveWorkspaceFileViewer({
            metadata: markdownMetadata,
            preferences: preferences({ [preferenceKey]: { kind: 'builtin' } }),
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.alpha', viewer: pluginViewer }),
            ],
        })).toEqual({ kind: 'builtin' });
    });

    it('keeps the built-in viewer visible beside every currently matching plugin choice', () => {
        const markdown = viewer({ id: 'markdown', mimeTypes: ['text/markdown'] });
        const extension = viewer({ id: 'extension', extensions: ['.md'] });

        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata,
            preferences: preferences({}),
            availablePluginViewers: [
                candidate({ pluginId: 'plugin.beta', viewer: extension }),
                candidate({ pluginId: 'plugin.alpha', viewer: markdown }),
            ],
        });

        expect(model.preferenceSelector).toEqual({ kind: 'mime', value: 'text/markdown' });
        expect(model.choices).toMatchObject([
            { kind: 'builtin' },
            { kind: 'plugin', candidate: { identity: { pluginId: 'plugin.alpha', localId: 'markdown' } } },
            { kind: 'plugin', candidate: { identity: { pluginId: 'plugin.beta', localId: 'extension' } } },
        ]);
    });

    it('offers all eleven matching installed viewers and allows each to be selected with a retained unavailable preference', () => {
        const preferenceKey = serializeOpenableContentPreferenceSelectorV1({ kind: 'mime', value: 'text/markdown' });
        const availablePluginViewers = Array.from({ length: 11 }, (_, index) => candidate({
            pluginId: `plugin.${String(index).padStart(2, '0')}`,
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        }));
        const model = resolveWorkspaceFileViewerChoiceModel({
            metadata: markdownMetadata,
            preferences: preferences({
                [preferenceKey]: {
                    kind: 'plugin',
                    pluginId: 'plugin.retired',
                    contributionLocalId: 'markdown',
                },
            }),
            availablePluginViewers,
        });

        expect(model.choices).toHaveLength(13);
        expect(model.choices.slice(0, 2)).toMatchObject([
            { kind: 'builtin' },
            {
                kind: 'unavailable',
                preference: { pluginId: 'plugin.retired', contributionLocalId: 'markdown' },
            },
        ]);
        expect(model.choices.slice(2)).toMatchObject(availablePluginViewers.map((available) => ({
            kind: 'plugin',
            candidate: { identity: { pluginId: available.entry.pluginId, localId: 'markdown' } },
        })));
        for (const available of availablePluginViewers) {
            const selectedModel = resolveWorkspaceFileViewerChoiceModel({
                metadata: markdownMetadata,
                availablePluginViewers,
                preferences: preferences({
                    [preferenceKey]: {
                        kind: 'plugin',
                        pluginId: available.entry.pluginId,
                        contributionLocalId: 'markdown',
                    },
                }),
            });
            expect(selectedModel.selected).toMatchObject({
                kind: 'plugin',
                candidate: { identity: { pluginId: available.entry.pluginId, localId: 'markdown' } },
            });
            expect(selectedModel.choices.filter((choice) => choice.kind === 'plugin')).toHaveLength(11);
        }
    });

    it('projects a current workspace viewer as a semantic details candidate without host capability data', () => {
        const available = candidate({
            pluginId: 'plugin.workspace-viewer',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const projection = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            openableContentViewersById: {
                [available.entry.id]: available.entry,
            },
            surfacePlacementsById: {
                [available.placement.id]: available.placement,
            },
        };

        expect(resolveWorkspaceFileViewerCandidates({
            projection,
            targetKind: 'session',
            platform: 'web',
            formFactor: 'tablet',
        })).toEqual([available]);
    });

    it('derives plugin candidates only from a current, renderable projected details destination', () => {
        const current = candidate({
            pluginId: 'plugin.current',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const unavailable = candidate({
            pluginId: 'plugin.unavailable',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const mismatched = candidate({
            pluginId: 'plugin.mismatched',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const splitOrigin = candidate({
            pluginId: 'plugin.split-origin',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const incompleteOrigin = candidate({
            pluginId: 'plugin.incomplete-origin',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const viewerRoleBinding = candidate({
            pluginId: 'plugin.viewer-role-binding',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
        });
        const multipleInstances = candidate({
            pluginId: 'plugin.multiple',
            viewer: viewer({ id: 'markdown', mimeTypes: ['text/markdown'] }),
            instancePolicy: 'multiple',
        });
        const unavailablePlacement = {
            ...unavailable.placement,
            availability: { state: 'disabled', reason: 'disabled', diagnostics: [] },
        } satisfies PluginUiSurfacePlacementProjection;
        const mismatchedEntry = {
            ...mismatched.entry,
            destination: { pluginId: 'plugin.mismatched', localId: 'missing' },
        } satisfies PluginUiOpenableContentViewerProjection;
        const splitOriginEntry = {
            ...splitOrigin.entry,
            hostOrigin: {
                machineId: 'machine-a',
                serverId: 'server-1',
                phase: 'current',
                interactionEnabled: true,
                executionOrigin: {
                    serverIdentityId: 'srv_test',
                    materializationRef: {
                        pluginId: 'plugin.split-origin',
                        machineId: 'machine-a',
                        materializationId: 'install-a',
                    },
                },
            },
        } satisfies PluginUiOpenableContentViewerProjection;
        const splitOriginPlacement = {
            ...splitOrigin.placement,
            hostOrigin: {
                machineId: 'machine-b',
                serverId: 'server-1',
                phase: 'current',
                interactionEnabled: true,
                executionOrigin: {
                    serverIdentityId: 'srv_test',
                    materializationRef: {
                        pluginId: 'plugin.split-origin',
                        machineId: 'machine-b',
                        materializationId: 'install-b',
                    },
                },
            },
        } satisfies PluginUiSurfacePlacementProjection;
        const incompleteOriginEntry = {
            ...incompleteOrigin.entry,
            hostOrigin: {
                machineId: 'machine-a',
                serverId: 'server-1',
                phase: 'current',
                interactionEnabled: true,
            },
        } satisfies PluginUiOpenableContentViewerProjection;
        const incompleteOriginPlacement = {
            ...incompleteOrigin.placement,
            hostOrigin: {
                machineId: 'machine-a',
                serverId: 'server-1',
                phase: 'current',
                interactionEnabled: true,
            },
        } satisfies PluginUiSurfacePlacementProjection;
        const projection = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            openableContentViewersById: {
                [current.entry.id]: current.entry,
                [unavailable.entry.id]: unavailable.entry,
                [mismatchedEntry.id]: mismatchedEntry,
                [splitOriginEntry.id]: splitOriginEntry,
                [incompleteOriginEntry.id]: incompleteOriginEntry,
                [viewerRoleBinding.entry.id]: viewerRoleBinding.entry,
                [multipleInstances.entry.id]: multipleInstances.entry,
            },
            surfacePlacementsById: {
                [current.placement.id]: current.placement,
                [unavailablePlacement.id]: unavailablePlacement,
                [mismatched.placement.id]: mismatched.placement,
                [splitOriginPlacement.id]: splitOriginPlacement,
                [incompleteOriginPlacement.id]: incompleteOriginPlacement,
                [viewerRoleBinding.placement.id]: viewerRoleBinding.placement,
                [multipleInstances.placement.id]: multipleInstances.placement,
            },
        };

        expect(resolveWorkspaceFileViewerCandidates({
            projection,
            targetKind: 'session',
            platform: 'web',
            formFactor: 'tablet',
        })).toEqual([current, viewerRoleBinding]);
        const phoneRuntime = {
            projection,
            targetKind: 'session' as const,
            platform: 'ios' as const,
            formFactor: 'phone' as const,
        };
        const tabletRuntime = {
            ...phoneRuntime,
            formFactor: 'tablet' as const,
        };
        expect(resolveWorkspaceFileViewerCandidates(phoneRuntime)).toEqual([current, viewerRoleBinding]);
        expect(resolveWorkspaceFileViewerCandidates(tabletRuntime)).toEqual([current, viewerRoleBinding]);
    });
});
