import { z } from 'zod/v4';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { DesignPreferencesSchema, readOpenedDesignBreakpoints } from './designWorkBreakpoints.js';
import { designId } from '../artifacts/designMarkup.js';
import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1, type DesignPackageReadOptionsV1 } from '../artifacts/designPackageV1.js';
import { findDesignLayers } from '../artifacts/designCode.js';
import { exportDesignCode, type DesignCodeExportFormat } from '../artifacts/designExport.js';
import { decodeDesignSystemContent } from '../artifacts/projectDesignPrompt.js';
import {
    DesignFrameV1Schema, DesignLayerEditBatchV1Schema, DesignPageNodeV1Schema, DesignViewportV1Schema,
    DesignWorkV1Schema, advanceDesignFrameRevisions, collectDesignLayerSubtree, designLayerEditUsesMode, editDesignWorkLayers, restoreDesignWork,
    setDesignWorkModeTokens, type DesignFrameV1, type DesignLayerEditV1, type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import {
    DesignBreakpointsV1Schema, DesignSystemV1Schema, DesignTokenModesV1Schema, DesignTokensV1Schema,
    projectDesignMarkdown, projectDesignTokensCss,
} from '../artifacts/designSystemV1.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';

const positive = z.number().int().positive();
export const designArtifactRef = z.strictObject({ serverId: designId, artifactId: designId });
export const designArtifactRevision = z.strictObject({ headerVersion: positive, bodyVersion: positive });
const ref = designArtifactRef;
const revision = designArtifactRevision;
const mutation = { ref, expectedRevision: revision };
const frameAddress = { ref, frameId: designId };
export const designCodeFrameAddress = { ...frameAddress, revision: z.optional(revision),
    viewportId: z.optional(designId), modeId: z.optional(designId), nodeId: z.optional(designId) };
const frameMutation = { ...mutation, frameId: designId, expectedFrameRevision: positive };
const settingsKey = 'design-preferences';
const accountStorageId = 'design-account-storage';
export const emptyWork = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [], nodes: {}, frames: {}, viewports: [], themeModes: [], assets: [],
} satisfies DesignWorkV1;

function fail(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

export function completed<T>(result: T) {
    if (isPluginActionApprovalRequestCreated(result)) {
        fail('design_artifact_approval_required', 'The Artifact operation needs approval.', result);
    }
    return result as Exclude<T, import('@happier-dev/plugin-sdk/actions').ActionApprovalRequestCreatedResult>;
}

function decode<T>(schema: z.ZodType<T>, body: unknown): T {
    if (typeof body !== 'string') fail('design_content_unavailable', 'The inline Design snapshot could not be opened.');
    let value: unknown;
    try { value = JSON.parse(body); }
    catch { fail('design_invalid_snapshot', 'The Design snapshot is not valid JSON.'); }
    const result = schema.safeParse(value);
    if (!result.success) fail('design_invalid_snapshot', 'The Design snapshot has an invalid scene or references.');
    return result.data;
}

export async function openWork(context: PluginAccountActionContext, target: z.infer<typeof ref>, options?: DesignPackageReadOptionsV1) {
    if (target.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
    return openDesignWorkContent(context, target.artifactId, options);
}

type WorkActionContext = Pick<PluginInvocationContext, 'signal'> & {
    services: { actions: Pick<PluginInvocationContext['services']['actions'], 'execute'> };
};

/** The Artifact owner opens the selected body and passes its decoded Blob to the local caller. */
export async function openDesignWorkContent(context: WorkActionContext, artifactId: string, options?: DesignPackageReadOptionsV1) {
    const { artifact, bytes } = await openDesignArtifact(context, artifactId);
    return decodeDesignWorkContent(artifact, bytes, options);
}

async function openDesignArtifact(context: WorkActionContext, artifactId: string,
    selected?: { bodyVersion: number; headerVersion?: number }) {
    let bytes: Uint8Array | undefined;
    const { artifact } = completed(await context.services.actions.execute('artifact.get', {
        artifactId, ...(selected ? { revision: selected } : {}),
    }, {
        signal: context.signal,
        artifactBinaryTransfer: { opened: (id, value) => { if (id === artifactId) bytes = value; } },
    }));
    if (!artifact) fail('design_content_unavailable', 'The Design Artifact could not be opened.');
    return { artifact, bytes };
}

export async function openDesignWorkRevision(context: PluginAccountActionContext, target: z.infer<typeof ref>,
    selected: z.infer<typeof revision>, options?: DesignPackageReadOptionsV1) {
    if (target.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
    const { artifact, bytes } = await openDesignArtifact(context, target.artifactId, selected);
    return decodeDesignWorkContent(artifact, bytes, options);
}

export async function openDesignExportSource(context: PluginAccountActionContext, target: z.infer<typeof ref>) {
    if (target.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
    const { artifact, bytes } = await openDesignArtifact(context, target.artifactId);
    if (artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
        return { kind: 'system' as const, artifact, system: decodeDesignSystemContent(artifact.body, bytes) };
    }
    return { kind: 'work' as const, ...decodeDesignWorkContent(artifact, bytes, { includeAssets: false }) };
}

export function decodeDesignWorkContent<T extends Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: unknown;
}>>(artifact: T, bytes?: Uint8Array, options?: DesignPackageReadOptionsV1 & Readonly<{
    /** A frozen preview carries a Work snapshot too; only a viewer admits it, so no writer ever opens one as a Work. */
    admit?: 'work' | 'work-or-preview';
}>) {
    const kind = artifact.header.kind;
    if (kind !== DESIGN_WORK_ARTIFACT_KIND_V1 && !(options?.admit === 'work-or-preview' && kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1)) {
        fail('design_invalid_snapshot', 'The selected Artifact is not a Design work.');
    }
    if (typeof artifact.body === 'string') {
        return { artifact, work: decode(DesignWorkV1Schema, artifact.body), media: undefined, snapshot: artifact.body };
    }
    if (!artifact.body || typeof artifact.body !== 'object' || !('mime' in artifact.body)
        || artifact.body.mime !== DESIGN_PACKAGE_MIME_V1 || !bytes) {
        fail('design_content_unavailable', 'The Design package could not be opened.');
    }
    const packageContent = decodeDesignPackageV1(bytes, options);
    const work = decode(DesignWorkV1Schema, packageContent.snapshot);
    if (work.assets.some(id => !packageContent.mimeByAssetId.has(id))) {
        fail('design_invalid_snapshot', 'The Design package is missing a referenced asset.');
    }
    return { artifact, work, media: options?.includeAssets === false && !packageContent.rewriteSnapshot ? undefined : packageContent,
        snapshot: packageContent.snapshot };
}

function frameOf(work: DesignWorkV1, id: string): DesignFrameV1 {
    const frame = Object.hasOwn(work.frames, id) ? work.frames[id] : undefined;
    if (!frame) fail('design_invalid_edit', 'The selected frame is missing.');
    return frame;
}

export function conflict(expected: z.infer<typeof revision>, actual: z.infer<typeof revision>, frameRevision?: number): never {
    fail('version_mismatch', 'The Design work changed. Open the latest version to continue.', {
        expectedRevision: expected, actualRevision: actual, ...(frameRevision === undefined ? {} : { frameRevision }),
    });
}

type OpenWork = Awaited<ReturnType<typeof openWork>>;
export async function save(context: PluginAccountActionContext, basis: OpenWork, work: DesignWorkV1, title?: string) {
    const parsed = DesignWorkV1Schema.safeParse(work);
    if (!parsed.success) fail('design_invalid_edit', 'The updated work has invalid scene references.');
    if (basis.media) {
        const snapshot = JSON.stringify(parsed.data);
        const bytes = basis.media.rewriteSnapshot?.(snapshot) ?? encodeDesignPackageV1({
            snapshot, assets: [...basis.media.assets.values()], fontFaces: basis.media.fontFaces,
        });
        return saveDesignPackageContent(context, basis.artifact, bytes, title);
    }
    return saveSnapshot(context, basis.artifact, parsed.data, title);
}

function designPackageUpload(context: WorkActionContext, artifactId: string, bytes: Uint8Array,
    expectedRevision?: OpenWork['artifact']['revision']) {
    const uploadHandle = globalThis.crypto.randomUUID();
    const artifactBinaryTransfer: NonNullable<import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> = {
        consume(input) {
            if (context.signal.aborted || input.artifactId !== artifactId || input.uploadHandle !== uploadHandle
                || (input.expectedRevision !== expectedRevision
                    && !pluginJsonValuesEqual(input.expectedRevision, expectedRevision))) return undefined;
            const binary = pending;
            pending = undefined;
            return binary;
        },
    };
    let pending: ReturnType<NonNullable<typeof artifactBinaryTransfer.consume>> = { bytes, mime: DESIGN_PACKAGE_MIME_V1 };
    return { uploadHandle, options: { signal: context.signal, artifactBinaryTransfer } };
}

export async function saveDesignPackageContent(context: WorkActionContext, artifact: OpenWork['artifact'], bytes: Uint8Array, title?: string) {
    const { uploadHandle, options } = designPackageUpload(context, artifact.artifactId, bytes, artifact.revision);
    return completed(await context.services.actions.execute('artifact.update', {
        artifactId: artifact.artifactId, expectedRevision: artifact.revision, uploadHandle,
        header: { ...artifact.header, ...(title === undefined ? {} : { title }) },
    }, options));
}

async function saveSnapshot(context: PluginAccountActionContext, artifact: OpenWork['artifact'], body: JsonValue, title?: string) {
    return completed(await context.services.actions.execute('artifact.update', {
        artifactId: artifact.artifactId,
        expectedRevision: artifact.revision,
        header: { ...artifact.header, ...(title === undefined ? {} : { title }) },
        body: JSON.stringify(body),
    }, { signal: context.signal }));
}

export async function readMutation(context: PluginAccountActionContext, input: z.infer<z.ZodObject<typeof mutation>>) {
    const basis = await openWork(context, input.ref);
    if (!pluginJsonValuesEqual(basis.artifact.revision, input.expectedRevision)) conflict(input.expectedRevision, basis.artifact.revision);
    return basis;
}

async function mutateFrame(context: PluginAccountActionContext, input: z.infer<z.ZodObject<typeof frameMutation>>,
    operations: readonly DesignLayerEditV1[]) {
    const touchesMode = operations.some(designLayerEditUsesMode);
    function apply(basis: OpenWork) {
        const { artifact, work } = basis;
        const frame = work.frames[input.frameId];
        if ((touchesMode && !pluginJsonValuesEqual(input.expectedRevision, artifact.revision))
            || input.expectedRevision.bodyVersion > artifact.revision.bodyVersion
            || input.expectedRevision.headerVersion > artifact.revision.headerVersion
            || frame?.frameRevision !== input.expectedFrameRevision) {
            conflict(input.expectedRevision, artifact.revision, frame?.frameRevision);
        }
        return editDesignWorkLayers(work, input.frameId, operations, artifact.revision.bodyVersion + 1);
    }

    const packageRead = { prepareSnapshotRewrite: true } as const;
    let basis = await openWork(context, input.ref, packageRead);
    let next = apply(basis);
    let saved;
    try { saved = await save(context, basis, next.work); }
    catch (error) {
        if (!isPluginError(error) || error.code !== 'version_mismatch') throw error;
        const latest = await openWork(context, input.ref, packageRead);
        if (pluginJsonValuesEqual(latest.artifact.revision, basis.artifact.revision)) throw error;
        basis = latest;
        next = apply(basis);
        saved = await save(context, basis, next.work);
    }
    return { ...saved, frameRevision: next.work.frames[input.frameId]!.frameRevision, result: { inverse: next.inverse },
        rebased: !pluginJsonValuesEqual(input.expectedRevision, basis.artifact.revision) };
}

const storage = (context: PluginAccountActionContext) => requireAccountStorage(context, {
    code: 'design_settings_unavailable', message: 'Design preferences need Account storage.',
}).kv;

async function readSettings(context: PluginAccountActionContext) {
    const entry = await storage(context).get(settingsKey, { signal: context.signal });
    return DesignPreferencesSchema.parse(entry && !('deleted' in entry) ? entry.value : {});
}

function readWorkBreakpoints(context: PluginAccountActionContext, serverId: string, basis: OpenWork) {
    return readOpenedDesignBreakpoints(basis, {
        readPreferences: () => readSettings(context),
        async readProjectBreakpoints(sourceId) {
            const result = completed(await context.services.actions.execute(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, { signal: context.signal }));
            if (!result.ok) fail(result.error, 'The Project Source could not be opened.');
            return result.source.designBreakpoints;
        },
    });
}

export async function readDesignFrameCode(input: z.output<z.ZodObject<typeof designCodeFrameAddress>> & { format: DesignCodeExportFormat },
    context: PluginAccountActionContext) {
    const basis = input.revision ? await openDesignWorkRevision(context, input.ref, input.revision) : await openWork(context, input.ref);
    const { work, media } = basis;
    const frame = frameOf(work, input.frameId);
    const projection = frame.viewportId === undefined ? await readWorkBreakpoints(context, input.ref.serverId, basis) : undefined;
    const scene = resolveDesignRenderScene(work, { ...input, frameRevision: frame.frameRevision }, projection);
    if (!scene.ok) fail(scene.code, 'The selected Design viewport or mode is unavailable.');
    const selected = input.nodeId === undefined ? scene.frame : {
        ...scene.frame, layerTree: collectDesignLayerSubtree(scene.frame.layerTree, input.nodeId),
    };
    return exportDesignCode(input.format, { frame: selected, viewport: scene.viewport, tokens: scene.tokens ?? {}, ...media });
}

const accountExecution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;

type DesignAccountAction = Extract<PluginActionDeclaration, { execution: { target: 'account' } }> & {
    run(value: JsonValue, context: PluginAccountActionContext): JsonValue | Promise<JsonValue>;
};

export function designActionJsonSchema(input: z.core.$ZodType): PluginJsonSchema {
    return JSON.parse(JSON.stringify(z.toJSONSchema(input, { target: 'draft-07', io: 'input' }),
        (_, value: unknown) => {
            if (typeof value !== 'object' || value === null || !('type' in value) || !Array.isArray(value.type)) return value;
            const { type: variants, ...schema } = value;
            return { ...schema, anyOf: variants.map(type => ({ type })) };
        }));
}

export function defineDesignAccountAction<Schema extends z.core.$ZodType>(localId: string, title: string, input: Schema, write: boolean,
    run: (input: z.output<Schema>, context: PluginAccountActionContext) => JsonValue | Promise<JsonValue>,
    options: { settings?: boolean; personOnly?: boolean; surfaces?: DesignAccountAction['surfaces'] } = {}): DesignAccountAction {
    const surfaces: DesignAccountAction['surfaces'] = options.surfaces
        ?? (options.personOnly ? ['ui', 'cli', 'mcp'] : ['ui', 'cli', 'mcp', 'agent', 'plugin']);
    return {
        title, execution: accountExecution, scopes: ['global'], readOnly: !write,
        dangerLevel: write ? 'writesRemote' : 'safe',
        ...(surfaces.includes('cli') ? { cli: { path: ['design', ...localId.split('/')] } } : {}),
        surfaces,
        ...(write ? { confirmation: {
            title: `${title}?`,
            body: options.personOnly ? 'Restore the selected snapshot as the current version.' : 'Save these changes to your Home.',
            confirmLabel: options.personOnly ? 'Restore' : 'Save',
        } } : {}),
        ...(options.personOnly ? { personOnly: true as const, confirmVerb: 'Restore' }
            : write ? { confirmationWhen: { presentUserUi: false } } : {}),
        ...(options.settings ? { hostAccess: [accountStorageId] } : {}),
        inputSchema: designActionJsonSchema(input),
        run(value: JsonValue, context: PluginAccountActionContext) {
            const parsed = z.safeParse(input, value);
            if (!parsed.success) fail('design_invalid_edit', 'The Design Action input is invalid.');
            return run(parsed.data, context);
        },
    };
}

const action = defineDesignAccountAction;

export const designAccountStorageAccess = {
    id: accountStorageId, capability: 'storage.account', reason: 'Read and save your Design preferences.',
    scope: { enabled: true },
} as const;

export function createDesignWork(context: PluginAccountActionContext, input: {
    title: string; projectKey?: string; projectSourceId?: string; work?: DesignWorkV1;
    media?: OpenWork['media'];
}) {
    const { title, projectKey, projectSourceId, work = emptyWork, media } = input;
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title, ...(projectKey ? { projectKey } : {}),
        ...(projectSourceId ? { projectSourceId } : {}) };
    return createDesignSnapshotArtifact(context, header, JSON.stringify(restoreDesignWork(emptyWork, work, 1)), media);
}

export function createDesignSnapshotArtifact(context: PluginAccountActionContext, header: Record<string, unknown>,
    snapshot: string, media?: OpenWork['media']) {
    if (media) {
        const artifactId = globalThis.crypto.randomUUID();
        const bytes = encodeDesignPackageV1({ snapshot, assets: [...media.assets.values()], fontFaces: media.fontFaces });
        const { uploadHandle, options } = designPackageUpload(context, artifactId, bytes);
        return context.services.actions.execute('artifact.create', { artifactId, header, uploadHandle }, options).then(completed);
    }
    return context.services.actions.execute('artifact.create', { header, body: snapshot }, { signal: context.signal }).then(completed);
}

export const designActions = {
    [ids.list]: action(ids.list, 'List Design work', z.strictObject({
        projectKey: z.optional(designId), cursor: z.optional(designId),
    }), false, async ({ projectKey, cursor }, context) => completed(await context.services.actions.execute('artifact.list', {
        kind: DESIGN_WORK_ARTIFACT_KIND_V1, ...(projectKey ? { projectKey } : {}), ...(cursor ? { cursor } : {}),
    }, { signal: context.signal }))),
    [ids.systemList]: action(ids.systemList, 'List Design systems', z.strictObject({
        cursor: z.optional(designId),
    }), false, async ({ cursor }, context) => completed(await context.services.actions.execute('artifact.list', {
        kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, ...(cursor ? { cursor } : {}),
    }, { signal: context.signal }))),
    [ids.create]: action(ids.create, 'Create Design work', z.strictObject({
        title: z.string().min(1), projectKey: z.optional(designId), projectSourceId: z.optional(designId),
        work: DesignWorkV1Schema.optional(),
    }), true, (input, context) => createDesignWork(context, input)),
    [ids.read]: {
        ...action(ids.read, 'Read Design work', z.strictObject({ ref, revision: revision.optional() }), false, async (input, context) => {
            const options = { includeAssets: false };
            const basis = input.revision ? await openDesignWorkRevision(context, input.ref, input.revision, options) : await openWork(context, input.ref, options);
            const { artifact, work } = basis;
            const { breakpoints, personalBreakpoints } = await readWorkBreakpoints(context, input.ref.serverId, basis);
            return { artifactId: artifact.artifactId, revision: input.revision ?? artifact.revision, header: artifact.header, work,
                breakpoints: [...new Set([...breakpoints, ...personalBreakpoints])] };
        }, { settings: true }),
        resultSchema: { type: 'object', properties: { work: { type: 'object' } }, required: ['work'] } satisfies PluginJsonSchema,
    },
    [ids.update]: action(ids.update, 'Update Design work', z.strictObject({
        ...mutation, title: z.string().min(1).optional(), breakpoints: z.optional(z.nullable(DesignBreakpointsV1Schema)),
        // The Work's Project, written the way `work/create` writes it; null unlinks the Work from its Project.
        projectKey: z.optional(z.nullable(designId)), projectSourceId: z.optional(designId),
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const { breakpoints: previous, ...rest } = basis.work;
        const breakpoints = input.breakpoints === undefined ? previous : input.breakpoints;
        const { projectKey: _key, projectSourceId: _source, ...unplaced } = basis.artifact.header;
        const placed = input.projectKey === undefined ? basis : { ...basis, artifact: { ...basis.artifact, header: {
            ...unplaced, ...(input.projectKey ? { projectKey: input.projectKey,
                ...(input.projectSourceId ? { projectSourceId: input.projectSourceId } : {}) } : {}),
        } } };
        return save(context, placed, { ...rest, ...(breakpoints ? { breakpoints } : {}) }, input.title);
    }),
    [ids.duplicate]: action(ids.duplicate, 'Duplicate Design work', z.strictObject({
        ref, title: z.string().min(1),
    }), true, async (input, context) => {
        const { artifact, work, media } = await openWork(context, input.ref);
        const { projectKey, projectSourceId } = artifact.header;
        return createDesignWork(context, { title: input.title, work, media,
            ...(typeof projectKey === 'string' ? { projectKey } : {}),
            ...(typeof projectSourceId === 'string' ? { projectSourceId } : {}) });
    }),
    [ids.pages]: action(ids.pages, 'Update Design pages', z.strictObject({
        ...mutation, roots: z.array(designId), nodes: z.record(designId, DesignPageNodeV1Schema),
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const frames = Object.fromEntries(Object.entries(basis.work.frames).filter(([id]) => input.nodes[id]?.kind === 'frame'));
        return save(context, basis, { ...basis.work, roots: input.roots, nodes: input.nodes, frames });
    }),
    [ids.frame]: action(ids.frame, 'Put Design frame', z.strictObject({
        ...mutation, frame: DesignFrameV1Schema.omit({ frameRevision: true }), title: z.string(),
        parentId: z.union([designId, z.null()]).optional(),
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const work = structuredClone(basis.work);
        const id = input.frame.frameId;
        const previous = work.nodes[id];
        if (previous && previous.kind !== 'frame') fail('design_invalid_edit', 'The Design node is already used by another page.');
        if (!previous) {
            const parent = input.parentId == null ? null : work.nodes[input.parentId];
            if (parent === undefined) fail('design_invalid_edit', 'The parent Design page is missing.');
            (parent?.children ?? work.roots).push(id);
        }
        work.nodes[id] = { kind: 'frame', title: input.title, children: previous?.children ?? [] };
        work.frames[id] = { ...input.frame, frameRevision: Math.max(basis.artifact.revision.bodyVersion + 1,
            (work.frames[id]?.frameRevision ?? 0) + 1) };
        return save(context, basis, work);
    }),
    [ids.layout]: action(ids.layout, 'Update frame layout', z.strictObject({
        ...frameMutation, styles: z.record(z.string(), z.union([z.string(), z.null()])),
    }), true, (input, context) => mutateFrame(context, input, [{ op: 'set_frame_styles', styles: input.styles }])),
    [ids.viewports]: action(ids.viewports, 'Update Design viewports', z.strictObject({
        ...mutation, viewports: z.array(DesignViewportV1Schema),
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const previous = new Map(basis.work.viewports.map(viewport => [viewport.id, viewport]));
        const changed = new Set(input.viewports.filter(viewport => !pluginJsonValuesEqual(viewport, previous.get(viewport.id)))
            .map(viewport => viewport.id));
        return save(context, basis, { ...advanceDesignFrameRevisions(basis.work, basis.artifact.revision.bodyVersion + 1,
            frame => frame.viewportId !== undefined && changed.has(frame.viewportId)),
            viewports: input.viewports });
    }),
    [ids.modes]: action(ids.modes, 'Update Design modes', z.strictObject({
        ...mutation, themeModes: DesignTokenModesV1Schema,
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const previous = new Map(basis.work.themeModes.map(mode => [mode.id, mode]));
        const changed = new Set(input.themeModes.filter(mode => !pluginJsonValuesEqual(mode, previous.get(mode.id))).map(mode => mode.id));
        return save(context, basis, { ...advanceDesignFrameRevisions(basis.work, basis.artifact.revision.bodyVersion + 1,
            frame => frame.modeId !== undefined && changed.has(frame.modeId)),
            themeModes: input.themeModes });
    }),
    [ids.layers]: action(ids.layers, 'Read frame layers', z.strictObject(frameAddress), false, async (input, context) => {
        const { artifact, work } = await openWork(context, input.ref, { includeAssets: false });
        return { revision: artifact.revision, frame: frameOf(work, input.frameId) };
    }),
    [ids.find]: action(ids.find, 'Find frame layers', z.strictObject({
        ...frameAddress, selector: z.string().min(1),
    }), false, async (input, context) => {
        const { artifact, work } = await openWork(context, input.ref, { includeAssets: false });
        const frame = frameOf(work, input.frameId);
        let layerIds: string[];
        try { layerIds = findDesignLayers(frame.layerTree, input.selector); }
        catch { fail('design_invalid_edit', 'The layer selector is invalid or unsupported.'); }
        return { layerIds, revision: artifact.revision, frameRevision: frame.frameRevision };
    }),
    [ids.edit]: action(ids.edit, 'Edit frame layers', z.strictObject({
        ...frameMutation, mutationId: designId, operations: DesignLayerEditBatchV1Schema,
    }), true, async (input, context) => ({
        ...await mutateFrame(context, input, input.operations),
        mutationId: input.mutationId, verdict: 'committed',
    })),
    [ids.selection]: action(ids.selection, 'Read selected layers', z.strictObject({
        ...frameAddress, layerIds: z.array(designId),
    }), false, async (input, context) => {
        const { artifact, work } = await openWork(context, input.ref, { includeAssets: false });
        const frame = frameOf(work, input.frameId);
        return { revision: artifact.revision, frameRevision: frame.frameRevision,
            layers: input.layerIds.flatMap(id => frame.layerTree.nodes[id] ? [{ id, layer: frame.layerTree.nodes[id]! }] : []) };
    }),
    [ids.tokens]: action(ids.tokens, 'Read Design tokens', z.strictObject({ ref }), false, async (input, context) => {
        const source = await openDesignExportSource(context, input.ref);
        const modes = source.kind === 'system' ? source.system.tokenModes : source.work.themeModes;
        return { modes, css: projectDesignTokensCss(modes) };
    }),
    [ids.setTokens]: action(ids.setTokens, 'Set Design tokens', z.strictObject({
        ...mutation, modeId: designId, tokens: DesignTokensV1Schema,
    }), true, async (input, context) => {
        if (input.ref.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
        const { artifact, bytes } = await openDesignArtifact(context, input.ref.artifactId);
        if (!pluginJsonValuesEqual(artifact.revision, input.expectedRevision)) conflict(input.expectedRevision, artifact.revision);
        if (artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
            const system = decode(DesignSystemV1Schema, artifact.body);
            if (!system.tokenModes.some(mode => mode.id === input.modeId)) fail('design_invalid_edit', 'The selected Design mode is missing.');
            const tokenModes = system.tokenModes.map(mode => mode.id === input.modeId ? { ...mode, tokens: input.tokens } : mode);
            return saveSnapshot(context, artifact, { ...system, tokenModes });
        }
        const basis = decodeDesignWorkContent(artifact, bytes);
        return save(context, basis, setDesignWorkModeTokens(basis.work, input.modeId, input.tokens, artifact.revision.bodyVersion + 1));
    }),
    [ids.code]: action(ids.code, 'Read Design code', z.union([
        z.strictObject({ ref, format: z.literal('design-md') }),
        z.strictObject({ ...designCodeFrameAddress, format: z.enum(['react-inline', 'react-tailwind']) }),
    ]), false, async (input, context) => {
        if (input.format === 'design-md') {
            const source = await openDesignExportSource(context, input.ref);
            if (source.kind !== 'system') fail('design_invalid_snapshot', 'The selected Artifact is not a Design System.');
            return { format: input.format, code: projectDesignMarkdown(source.system) };
        }
        const { format, code } = await readDesignFrameCode(input, context);
        return { format, code };
    }, { settings: true }),
    [ids.settings]: action(ids.settings, 'Read Design preferences', z.strictObject({}), false,
        async (_, context) => ({ preferences: await readSettings(context) }), { settings: true }),
    [ids.updateSettings]: action(ids.updateSettings, 'Save Design preferences', z.strictObject({
        breakpoints: z.optional(z.nullable(DesignBreakpointsV1Schema)), alwaysIncludePersonalBreakpoints: z.boolean().optional(),
    }), true, async (input, context) => storage(context).transaction(async tx => {
        const entry = await tx.get(settingsKey, { signal: context.signal });
        const current = DesignPreferencesSchema.parse(entry && !('deleted' in entry) ? entry.value : {});
        const breakpoints = input.breakpoints === undefined ? current.breakpoints : input.breakpoints;
        const include = input.alwaysIncludePersonalBreakpoints ?? current.alwaysIncludePersonalBreakpoints;
        const preferences = { ...(breakpoints ? { breakpoints } : {}),
            ...(include === undefined ? {} : { alwaysIncludePersonalBreakpoints: include }) };
        if (!pluginJsonValuesEqual(current, preferences)) {
            await tx.set(settingsKey, preferences, { expectedVersion: entry?.version ?? 'absent', signal: context.signal });
        }
        return { preferences };
    }, { signal: context.signal }), { settings: true }),
    [ids.restore]: action(ids.restore, 'Restore Design version', z.strictObject({
        ...mutation, bodyVersion: positive,
    }), true, async (input, context) => {
        const basis = await readMutation(context, input);
        const previous = await openDesignArtifact(context, input.ref.artifactId, {
            bodyVersion: input.bodyVersion, headerVersion: basis.artifact.revision.headerVersion,
        });
        const historical = decodeDesignWorkContent(previous.artifact, previous.bytes);
        const restored = restoreDesignWork(basis.work, historical.work, basis.artifact.revision.bodyVersion + 1);
        return save(context, { ...basis, media: historical.media }, restored);
    }, { personOnly: true }),
};
