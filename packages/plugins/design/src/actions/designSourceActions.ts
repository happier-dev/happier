import { z } from 'zod/v4';
import { computeSha256HexDigest, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type ActionApprovalRequestCreatedResult, type PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { BrowserContextItemV1Schema, BrowserContextRouteFailureV1Schema } from '@happier-dev/plugin-sdk/browser';
import type { BrowserEventV1 } from '@happier-dev/plugin-sdk/browser';
import { SessionImageReadReferenceV1Schema, type SessionImageReadReferenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { ProjectDesignSystemAttachmentV1Schema } from '@happier-dev/plugin-sdk/actions';
import { WorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/actions';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/actions';
import { designId } from '../artifacts/designMarkup.js';
import { DesignBreakpointsV1Schema } from '../artifacts/designSystemV1.js';
import { blendDesignSystem } from '../sources/blendDesignSystem.js';
import { DesignAspectV1Schema, DesignEvidenceV1Schema } from '../sources/designEvidenceV1.js';
import { extractDesignEvidence, sampleDesignPalette } from '../sources/extractDesignEvidence.js';
import { defineDesignAccountAction, userAndAgentSurfaces } from './designActions.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';

const checkoutAccessId = 'design-checkout';
export const designCheckoutAccess = {
    id: checkoutAccessId, capability: 'filesystem', reason: 'Read and save Design files in the admitted checkout.',
    scope: { locations: [{ root: 'workspace' }], access: ['read', 'write'] },
} as const;
export const designSessionImageAccess = {
    id: 'design-session-image', capability: 'sessions', reason: 'Read pixels from an admitted Session image.',
    scope: { access: ['read'] },
} as const;

const sessionOperand = { sessionId: z.optional(designId) };
const repoExtractInput = z.strictObject({
    ...sessionOperand, kind: z.literal('repo'), themeCssPath: z.string().min(1).optional(),
    file: z.literal('DESIGN.md').optional(),
    checkout: z.strictObject({ projectKey: designId, workspace: WorkspaceAddressV1Schema }),
});
const extractInput = z.union([
    repoExtractInput,
    z.strictObject({ ...sessionOperand, kind: z.literal('registry'), sourceId: designId, itemId: z.string(), version: z.string().regex(/^[a-f0-9]{40}$/i) }),
    z.strictObject({ ...sessionOperand, kind: z.literal('website'), url: z.url(), browserSessionId: z.optional(designId), viewId: designId }),
    z.strictObject({ ...sessionOperand, kind: z.literal('window'), machineId: designId, displayId: designId, pid: z.number().int().positive(),
        windowId: z.union([z.number().int().positive(), designId]) }),
    z.strictObject({ ...sessionOperand, kind: z.literal('screenshot'), media: SessionImageReadReferenceV1Schema }),
    z.strictObject({ ...sessionOperand, kind: z.literal('screenshot'), imageDataUrl: z.string() }),
]);
const blendInput = z.strictObject({ evidence: z.array(DesignEvidenceV1Schema).min(1), choices: z.partialRecord(DesignAspectV1Schema, designId).optional() });
const attachInput = z.strictObject({
    serverId: designId, sourceId: designId, artifactId: designId, expectedRevision: z.number().int().positive(),
    revision: z.strictObject({ kind: z.enum(['pinned', 'published']), bodyVersion: z.number().int().positive() }),
    breakpoints: z.optional(DesignBreakpointsV1Schema),
});

function unavailable(code: string, message: string): never {
    throw new PluginError({ code, message });
}

function completed<T>(result: T): Exclude<T, ActionApprovalRequestCreatedResult> {
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'design_source_approval_required', message: 'Approve the requested source operation to continue.', details: result });
    }
    return result as Exclude<T, ActionApprovalRequestCreatedResult>;
}

function bindImageReader(context: PluginInvocationContext) {
    const media = context.services.sessions.current?.media;
    const read = media?.readImagePixels?.bind(media);
    if (!read) unavailable('design_source_unavailable', 'Select a Session that can read the captured image.');
    return async (reference: SessionImageReadReferenceV1) => {
        const revision = 'message' in reference ? reference.message.observedRevision : reference.file?.sha256;
        if (!revision) unavailable('design_evidence_unavailable', 'The capture has no Session image.');
        return { palette: sampleDesignPalette(await read(reference, { signal: context.signal })), revision };
    };
}

function readReadyNavigation(events: readonly BrowserEventV1[], browserSessionId: string, viewId: string) {
    const state = events.filter(event => event.kind === 'navigationStateChanged'
        && event.browserSessionId === browserSessionId && event.viewId === viewId).at(-1);
    if (state?.kind === 'navigationStateChanged' && state.loadingState === 'ready'
        && state.navigationGeneration !== undefined && state.currentUrl) {
        return { generation: state.navigationGeneration, url: state.currentUrl };
    }
}

async function extract(input: z.infer<typeof extractInput>, context: PluginInvocationContext) {
    const options = { signal: context.signal };
    if (input.kind === 'repo') {
        const { checkout, file } = input;
        const themeCssPath = file ? undefined : input.themeCssPath;
        const paths = file ? [file] : ['DESIGN.md', 'tokens.css', 'tailwind.config.json'];
        if (themeCssPath && !paths.includes(themeCssPath)) paths.push(themeCssPath);
        const files = await context.services.worktreeEnvironment?.readFiles?.({ ...checkout, paths });
        if (!files) unavailable('design_source_unavailable', 'Open this Project on a Machine with the selected checkout.');
        const decoder = new TextDecoder('utf-8', { fatal: true });
        const contents = files.map(file => file === undefined ? undefined : decoder.decode(file));
        const [designMarkdown, tokensCss, tailwindConfig] = contents;
        if (file && designMarkdown === undefined) {
            unavailable('design_evidence_unavailable', 'The selected checkout has no DESIGN.md.');
        }
        const tailwindTheme = themeCssPath === undefined ? undefined : contents[paths.indexOf(themeCssPath)];
        if (designMarkdown === undefined && tokensCss === undefined && tailwindTheme === undefined && tailwindConfig === undefined) {
            unavailable('design_evidence_unavailable', 'The checkout contains no selected Design or theme files.');
        }
        const { serverId, workspaceId } = checkout.workspace;
        return extractDesignEvidence({ source: 'repo', locator: `workspace:${serverId}/${workspaceId}`,
            revision: computeSha256HexDigest(JSON.stringify([designMarkdown, tokensCss, tailwindTheme, tailwindConfig])),
            designMarkdown, tailwindConfig, tokensCss: [themeCssPath === 'tokens.css' ? undefined : tailwindTheme, tokensCss]
                .filter(value => value !== undefined).join('\n') });
    }
    if (input.kind === 'screenshot') {
        if ('imageDataUrl' in input) {
            const image = /^data:([^;,]+);base64,(.+)$/u.exec(input.imageDataUrl);
            if (!image) unavailable('design_invalid_source', 'Select a screenshot encoded as an image data URL.');
            const { sessions } = context.services;
            if (!sessions.decodeImagePixels) unavailable('design_source_unavailable', 'This host cannot read uploaded screenshots.');
            const [, mimeType = '', base64 = ''] = image;
            const palette = sampleDesignPalette(await sessions.decodeImagePixels({ mimeType, base64 }, options));
            const revision = computeSha256HexDigest(base64);
            return extractDesignEvidence({ source: 'screenshot', locator: `uploaded-screenshot:${revision}`, revision, palette });
        }
        const locator = 'message' in input.media ? `${input.media.message.messageId}/${input.media.attachmentId}` : input.media.mediaId;
        return extractDesignEvidence({ source: 'screenshot', locator: `session-media:${locator}`,
            ...await bindImageReader(context)(input.media) });
    }
    if (input.kind === 'window') {
        const read = bindImageReader(context);
        const target = { kind: 'window' as const, displayId: input.displayId, pid: input.pid, windowId: input.windowId };
        const selection = completed(await context.services.actions.execute('computer.target.select', {
            machineId: input.machineId, target, access: 'see',
        }, options));
        if (!selection.sourceId || selection.access !== 'see') {
            unavailable('computer_target_selection_required', 'Select the window for read-only observation.');
        }
        const request = { machineId: input.machineId, target, sourceId: selection.sourceId,
            ...(selection.provider ? { provider: selection.provider } : {}) };
        const capture = completed(await context.services.actions.execute('computer.capture', request, options));
        if (capture.status === 'failed') unavailable(capture.code, 'Computer Use could not capture the selected window.');
        if (capture.status !== 'captured' || !('media' in capture)) {
            unavailable('design_evidence_unavailable', 'The selected window has no Session image.');
        }
        const [response, image] = await Promise.all([
            context.services.actions.execute('computer.query', request, options),
            read(capture.media),
        ]);
        const query = completed(response);
        if (query.status === 'failed') unavailable(query.code, 'Computer Use could not observe the selected window.');
        return extractDesignEvidence({ source: 'window', locator: `computer:${selection.sourceId}`,
            ...image, observedRoles: query.status === 'queried' ? query.accessibility.nodes.map(node => node.role) : [] });
    }
    if (input.kind === 'website') {
        const read = bindImageReader(context);
        const url = new URL(input.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
            unavailable('design_invalid_source', 'Select an HTTP or HTTPS website.');
        }
        const browserSessionId = context.session?.id;
        if (!browserSessionId) unavailable('design_source_unavailable', 'Choose a Session in this Project to open the website.');
        if (input.browserSessionId !== undefined && input.browserSessionId !== browserSessionId) {
            unavailable('session_access_denied', 'Open the website in the admitted Session.');
        }
        const { viewId } = input;
        const commandId = computeSha256HexDigest(JSON.stringify([browserSessionId, viewId, url.href]));
        const lifetime = new AbortController();
        const captureOptions = { signal: AbortSignal.any([context.signal, lifetime.signal]) };
        try {
            const opened = completed(await context.services.actions.execute('browser.view.open', {
                kind: 'openView', commandId, browserSessionId, viewId, platform: 'web', focus: false, engineOverride: 'managed',
                target: { kind: 'externalUrl', targetId: viewId, url: url.href }, retireOnAbort: true,
            }, captureOptions));
            if (opened.status !== 'dispatched') {
                if ('error' in opened) unavailable(opened.error.code, 'Managed Browser could not open the website.');
                unavailable('design_website_loading', 'Wait for Managed Browser provisioning to finish, then retry.');
            }
            let navigation = readReadyNavigation(opened.events, browserSessionId, viewId);
            if (!navigation) {
                const listed = completed(await context.services.actions.execute('browser.view.list', { browserSessionId }, captureOptions));
                const view = listed.views.find(entry => entry.viewId === viewId);
                navigation = readReadyNavigation(view?.events ?? [], browserSessionId, viewId);
            }
            if (!navigation) unavailable('design_website_loading', 'Wait for the Browser to finish opening the website, then retry.');
            const response = completed(await context.services.actions.execute('browser.context.captureScreenshot', {
                browserSessionId, viewId, navigationGeneration: navigation.generation, includeDesignStyles: true,
            }, captureOptions));
            const failure = BrowserContextRouteFailureV1Schema.safeParse(response);
            if (failure.success) throw new PluginError({ code: failure.data.errorCode, message: failure.data.error });
            const capture = BrowserContextItemV1Schema.safeParse(response);
            if (!capture.success || capture.data.kind !== 'browserScreenshot' || capture.data.lifecycleState !== 'available') {
                unavailable('design_evidence_unavailable', 'The admitted Browser screenshot is unavailable.');
            }
            return extractDesignEvidence({ source: 'website', locator: new URL(navigation.url).origin,
                ...await read(capture.data.media), observedTokens: capture.data.designStyles });
        } finally {
            lifetime.abort();
        }
    }
    const result = completed(await context.services.actions.execute('registries.items.read', {
        kind: 'designSystem', sourceId: input.sourceId, itemId: input.itemId, version: input.version,
    }, { signal: context.signal }));
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(result);
    if (item.payload.kind !== 'designSystem' || item.payload.state !== 'ready') {
        unavailable('design_evidence_unavailable', 'The pinned registry Design System is unavailable.');
    }
    const { ref, designMarkdown, tokensCss } = item.payload;
    return extractDesignEvidence({ source: 'registry', locator: `${ref.repo}#${ref.path}`, revision: ref.commit,
        designMarkdown, tokensCss, license: item.summary.license });
}

export const designSourceActions = {
    [DESIGN_ACTION_IDS.extractCheckout]: defineDesignAccountAction(DESIGN_ACTION_IDS.extractCheckout, { key: 'plugins.design.actions.sources.extract-checkout', fallback: 'Read Design from a Project checkout' },
        repoExtractInput.omit({ sessionId: true }), false, async (input, context) => {
            const result = completed(await context.services.actions.execute(
                { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.extract }, input,
                { signal: context.signal, machineId: input.checkout.workspace.machineId, machineAvailability: 'current' },
            ));
            return result ?? unavailable('design_evidence_unavailable', 'The selected checkout did not return Design evidence.');
        }, { surfaces: ['ui'], returnsContent: 'files' }),
    [DESIGN_ACTION_IDS.extract]: {
        title: { key: 'plugins.design.actions.sources.extract', fallback: 'Extract Design evidence' }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        cli: { path: ['design', 'sources', 'extract'] }, dangerLevel: 'safe', readOnly: true, returnsContent: 'files',
        sessionTarget: { field: 'sessionId', cardinality: 'one' },
        hostAccess: [checkoutAccessId, designSessionImageAccess.id],
        inputSchema: z.toJSONSchema(extractInput, { target: 'draft-07', io: 'input' }) as PluginActionDeclaration['inputSchema'],
        async run(value: JsonValue, context: PluginInvocationContext) {
            const parsed = extractInput.safeParse(value);
            if (!parsed.success) unavailable('design_invalid_source', 'Select a valid Design evidence source.');
            const evidence = await extract(parsed.data, context);
            return { evidenceRef: evidence.id, completeness: evidence.completeness, evidence };
        },
    },
    [DESIGN_ACTION_IDS.blend]: {
        title: { key: 'plugins.design.actions.system.blend', fallback: 'Propose a Design blend' }, execution: { target: 'daemon' },
        scopes: ['global', 'session'], surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        cli: { path: ['design', 'system', 'blend'] }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
        inputSchema: z.toJSONSchema(blendInput, { target: 'draft-07', io: 'input' }) as PluginActionDeclaration['inputSchema'],
        run(value: JsonValue) {
            const parsed = blendInput.safeParse(value);
            if (!parsed.success) unavailable('design_invalid_source', 'Select Design evidence to blend.');
            return blendDesignSystem(parsed.data);
        },
    },
    [DESIGN_ACTION_IDS.attach]: { ...defineDesignAccountAction(DESIGN_ACTION_IDS.attach, { key: 'plugins.design.actions.system.attach', fallback: 'Attach Design System' }, attachInput, true,
        async (input, context) => {
            const { serverId, sourceId, artifactId, expectedRevision, revision, breakpoints } = input;
            if (serverId !== context.accountScope?.serverId) unavailable('source_unavailable', 'Select a Project Source on this Home.');
            const options = { signal: context.signal };
            const project = completed(await context.services.actions.execute('projects.sources.read', { serverId, sourceId }, options));
            if (!project.ok) unavailable(project.error, 'The Project Source could not be opened.');
            if (project.source.revision !== expectedRevision) unavailable('source_conflict', 'The Project Source changed. Open the latest version to continue.');
            if (project.source.owner?.kind === 'team') {
                // Validate the selected System before preparing a Team grant. For an Account Source,
                // the Project Source update already admits the exact Artifact revision.
                const { artifact } = completed(await context.services.actions.execute('artifact.get', {
                    artifactId, revision: { bodyVersion: revision.bodyVersion },
                }, options));
                if (!artifact) unavailable('artifact_unavailable', 'The Design System could not be opened.');
                if (artifact.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) unavailable('artifact_wrong_kind', 'Select a Design System Artifact.');
                const principal = project.source.owner;
                // The Team's own System needs no grant.
                if (artifact.owner?.kind !== 'team' || artifact.owner.teamId !== principal.teamId) {
                    const grants = completed(await context.services.actions.execute('artifact.access.grants.list', {
                        artifactId, requestedAudience: [principal],
                    }, options));
                    if (grants.missingAudience?.length) {
                        const grant = completed(await context.services.actions.execute('artifact.access.grants.set', {
                            artifactId, principal, accessLevel: 'view', projectSourceId: sourceId,
                        }, options));
                        if (grant.preparation?.status === 'pending') {
                            unavailable('artifact_key_preparation_pending', 'The Team grant is saved. Retry after the Artifact keys are ready.');
                        }
                    }
                }
            }
            const attachment = ProjectDesignSystemAttachmentV1Schema.parse({
                purpose: 'design_system', ref: { kind: 'design_system', serverId, artifactId }, revision,
            });
            // An approved request may have attached it since; asking again would attach the same revision a second time.
            const current = project.source.attachments?.find(entry => entry.purpose === 'design_system');
            if (current && breakpoints === undefined && current.ref.artifactId === artifactId
                && current.revision.kind === revision.kind && current.revision.bodyVersion === revision.bodyVersion) {
                return { sourceId: project.source.id, revision: project.source.revision, source: project.source };
            }
            const result = completed(await context.services.actions.execute('projects.sources.update', {
                serverId, sourceId, expectedRevision,
                patch: { attachment: { kind: 'attach', attachment }, ...(breakpoints === undefined ? {} : { designBreakpoints: breakpoints }) },
            }, options));
            if (!result.ok) unavailable(result.error, 'The Design System could not be attached.');
            return { sourceId: result.source.id, revision: result.source.revision, source: result.source };
        }, { invokingUi: true, surfaces: [...userAndAgentSurfaces] }),
        confirmVerb: { key: 'plugins.design.text.attach', fallback: 'Attach' },
        confirmation: { title: { key: 'plugins.design.text.attachDesignSystemQuestion', fallback: 'Attach Design System?' }, body: { key: 'plugins.design.text.useTheSelectedRevisionForNewSessions', fallback: 'Use the selected revision for new Sessions in this Project.' }, confirmLabel: { key: 'plugins.design.text.attach', fallback: 'Attach' } },
    },
} as const;
