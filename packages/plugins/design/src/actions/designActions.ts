import { z } from 'zod';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginError, PluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { PROJECT_SOURCE_READ_ACTION_ID_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/plugin-sdk/resources';
import { ArtifactActionInputSchemasV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, RegistryCopyLineageV1Schema, RegistryItemPointerV1Schema } from '@happier-dev/plugin-sdk/resources';
import { decodeBase64, FileUploadSourceV1ProtocolSchema, pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { designActionJsonSchema } from './designActionJsonSchema.js';
import { DESIGN_ACTION_IDS as ids, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { settleDesignBulkWriteFailure } from './designBulkApplyResult.js';
import { applyDesignFrameOperations, checksAfterEdit } from './designFrameEditing.js';
import {
    decodeDesignRepoActionMedia, encodeDesignRepoActionMedia, resolveDesignRepoActionMedia,
    DesignRepoActionMediaSchema, DesignRepoAddImageResultSchema, DesignRepoAssetChunkRequestSchema, DesignRepoAssetChunkResultSchema,
    DesignRepoAssetDemandSchema, DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema,
    DesignRepoFrameEditResultSchema, DesignRepoPagesResultSchema, designWorkPages,
    DesignRepoMarkupConfirmationSchema, DesignRepoReadResultSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, DesignRepoSaveResultSchema,
    DesignReadRenderTargetSchema, DesignRepoBulkCreatedSchema, DesignRepoWorkReadResultSchema, type DesignBulkOutputRow,
    type DesignRepoMarkupConfirmation, type DesignRepoRef, type DesignRepoSaveBasis,
} from './designRepoContracts.js';
import { DesignPreferencesSchema, readOpenedDesignBaseWidths, readOpenedDesignBreakpoints, type OpenedDesignBreakpointBasis } from './designWorkBreakpoints.js';
import { designId } from '../artifacts/designMarkup.js';
import { createDesignMediaSourceAsset, decodeDesignImageAsset, DESIGN_RASTER_MIME_TYPES, DesignPickedImageV1Schema, DesignUploadedImageV1Schema, type DesignPickedImageV1 } from '../artifacts/designMediaImport.js';
import { designProjectFiling, designWorkDocument, prepareDesignImageWork, prepareDesignRepoDraftCopy, type DesignWorkCreation } from '../artifacts/designWorkCreation.js';
import { collectDesignFontFaces, designFrameFontTokens } from '../artifacts/designFontClosure.js';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1, fontFaceIdentityKey, includeDesignWorkAssetIds, mergeDesignWorkMedia,
    type DesignPackageAssetV1, type DesignPackageReadOptionsV1 } from '../artifacts/designPackageV1.js';
import { designRepoBuildArtifactId, readDesignRepoBuildSource, requireEditableDesignArtifact, withoutRepoBuildHistory } from '../artifacts/designRepoBuildSource.js';
import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { openPinnedStoreDesign } from '../artifacts/publishedDesignContentV1.js';
import { applyDesignParameters, designParameterBatchUpdatesWork, DesignParameterBatchInputSchema, fillDesignFrames,
    type DesignParameterBatchInput, type DesignParameterMedia } from '../artifacts/designParameters.js';
import { findDesignLayers } from '../artifacts/designCode.js';
import { exportDesignCode, type DesignCodeExportFormat } from '../artifacts/designExport.js';
import { prepareDesignFrameCopy } from '../artifacts/designFrameCopy.js';
import { decodeDesignSystemContent, openDesignSystemSnapshot } from '../artifacts/projectDesignPrompt.js';
import { collectDesignFrameAssetIds, deepestIssue,
    DesignFrameV1Schema, DesignLayerEditBatchV1Schema, DesignViewportV1Schema,
    DesignParametersV1Schema, DesignWorkV1Schema, advanceDesignFrameRevisions, assertDesignFrameWritePreservesLocks, deriveObservedDesignLayerUndoSteps, designLayerEditRemovesToken, designLayerEditRequiresWorkRevision, designLayerEditUsesMode, readDesignFrame, restoreDesignWork,
    setDesignWorkModeTokens, setDesignWorkPages, setDesignWorkViewports, type DesignLayerEditV1, type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import {
    DesignBreakpointProjectionSchema, DesignBreakpointsV1Schema, DesignTokenModesV1Schema, DesignTokensV1Schema,
    projectDesignMarkdown, projectDesignTokensCss, replaceDesignSystem,
} from '../artifacts/designSystemV1.js';
import { designWorkWithEffectiveTokens, editDesignWithLinkedTokens, editLinkedDesignLayers, projectDesignSceneTokenModes, resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { designViewports, designViewportSize, designWorkWithEffectiveViewports, designWithFrameViewport, designWithFrameViewports, readDesignReviewAlbum } from '../ui/editor/designWorkProjection.js';

const positive = z.number().int().positive();
// The SDK schema type permits draft extensions that this closed source descriptor does not use.
export const DesignPickedFileSourceV1Schema = z.fromJSONSchema(
    FileUploadSourceV1ProtocolSchema.jsonSchema as Parameters<typeof z.fromJSONSchema>[0],
).transform(value => FileUploadSourceV1ProtocolSchema.parse(value));
export const designArtifactRef = z.strictObject({ kind: z.literal('artifact').optional(), serverId: designId, artifactId: designId });
export const designArtifactRevision = z.strictObject({ headerVersion: positive, bodyVersion: positive });
export const designRepoWorkRef = DesignRepoRefSchema;
export const designRepoSaveBasis = DesignRepoSaveBasisSchema;
export const designWorkRef = z.union([designArtifactRef, designRepoWorkRef]);
type ArtifactRef = z.infer<typeof designArtifactRef>;
export type DesignWorkRefV1 = z.infer<typeof designWorkRef>;
const ref = designWorkRef;
const revision = designArtifactRevision;
const artifactMutation = { ref: designArtifactRef, expectedRevision: revision };
const artifactOwner = ArtifactActionInputSchemasV1['artifact.create'].def.options[0].shape.owner;
type ArtifactOwner = z.output<typeof artifactOwner>;
const storeDesign = { kind: z.enum(['designTemplate', 'designSystem']), source: RegistryItemPointerV1Schema };
export const designWorkMutation = { ref, expectedRevision: revision.optional(), repoSaveBasis: designRepoSaveBasis.optional(),
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional() };
const mutation = designWorkMutation;
const frameAddress = { ref, frameId: designId };
export const designCodeFrameAddress = { ...frameAddress, revision: z.optional(revision), repoSaveBasis: designRepoSaveBasis.optional(),
    viewportId: z.optional(designId), modeId: z.optional(designId), nodeId: z.optional(designId) };
const frameMutation = { ...mutation, frameId: designId, expectedFrameRevision: positive };
const layerEditGroup = { mutationId: designId, edits: z.array(z.strictObject({
    frameId: designId, operations: DesignLayerEditBatchV1Schema, allowLocked: z.boolean().optional(),
})).min(1) };
const settingsKey = 'design-preferences';
const accountStorageId = 'design-account-storage';
export { emptyWork } from '../artifacts/designWorkCreation.js';
export { designActionJsonSchema } from './designActionJsonSchema.js';

function fail(code: string, message: string, details?: JsonValue): never {
    throw new PluginError({ code, message, ...(details === undefined ? {} : { details }) });
}

export function completed<T>(result: T, approvalMessage = 'This needs approval, so nothing was done. Allow the Action named in the details in the approval settings, then try again.') {
    if (isPluginActionApprovalRequestCreated(result)) {
        fail('design_artifact_approval_required', approvalMessage, result);
    }
    return result as Exclude<T, import('@happier-dev/plugin-sdk/actions').ActionApprovalRequestCreatedResult>;
}

export { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';

type ArtifactOpenPurpose = 'read' | 'edit';
type ArtifactWorkReadOptions = DesignPackageReadOptionsV1 & Readonly<{ purpose?: ArtifactOpenPurpose }>;

type WorkReadOptions = ArtifactWorkReadOptions & Readonly<{
    repoAssetDemand?: 'scene';
    includeAssetMimes?: true;
    linkedTokens?: true;
    repoSaveBasis?: DesignRepoSaveBasis;
    verifyAllObserved?: boolean;
    requireSceneBasis?: true;
}>;
export type OpenArtifactWork = Awaited<ReturnType<typeof openDesignWorkContent>>;
type OpenRepoWork = Awaited<ReturnType<typeof openRepoWork>>;
type OpenWork = OpenArtifactWork | OpenRepoWork;

async function executeRepoAction(context: WorkActionContext, localId: typeof ids.repoRead | typeof ids.repoSave
    | typeof ids.repoList | typeof ids.repoCreate, machineId: string, input: JsonValue) {
    try {
        return completed(await context.services.actions.execute({ pluginId: DESIGN_PLUGIN_ID, localId }, input,
            { signal: context.signal, machineId, machineAvailability: 'current' }));
    } catch (error) {
        if (isPluginError(error) && (error.code === 'machine_offline' || error.code === 'machine_unreachable')) {
            throw new PluginError({ ...error.data, code: 'source_unavailable',
                message: 'Open this Project on the Machine with this checkout.',
                // The App can refuse an offline Machine by its code alone.
                failureCause: projectActionFailureCauseV1(error, 'machine.rpc') });
        }
        throw error;
    }
}

async function openRepoWorkEnvelope(context: PluginAccountActionContext, target: DesignRepoRef, options?: WorkReadOptions) {
    const repo = DesignRepoReadResultSchema.parse(await executeRepoAction(context, ids.repoRead, target.machineId, {
        ref: target, includeAssets: options?.repoAssetDemand ?? (options?.includeAssets !== false),
        ...(options?.includeAssetMimes ? { includeAssetMimes: true } : {}),
        ...(options?.linkedTokens ? { linkedTokens: true } : {}),
        ...(options?.repoSaveBasis ? { repoSaveBasis: options.repoSaveBasis } : {}),
        ...(options?.requireSceneBasis ? { requireSceneBasis: true } : {}),
        ...(options?.verifyAllObserved === undefined ? {} : { verifyAllObserved: options.verifyAllObserved }),
    }));
    return { ...repo, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: repo.title } };
}

function readRepoAssetChunk(context: PluginAccountActionContext, ref: DesignRepoRef, assetChunk: z.output<typeof DesignRepoAssetChunkRequestSchema>) {
    return executeRepoAction(context, ids.repoRead, ref.machineId, { ref, assetChunk }).then(DesignRepoAssetChunkResultSchema.parse);
}

async function closeRepoAssetTransfer(context: PluginAccountActionContext, ref: DesignRepoRef, assetTransferClose: string) {
    await executeRepoAction(context, ids.repoRead, ref.machineId, { ref, assetTransferClose });
}

async function openRepoWork(context: PluginAccountActionContext, target: DesignRepoRef, options?: WorkReadOptions) {
    const { media, ...repo } = await openRepoWorkEnvelope(context, target, options);
    return { ...repo, media: media && await resolveDesignRepoActionMedia(media, chunk => readRepoAssetChunk(context, target, chunk),
        id => closeRepoAssetTransfer(context, target, id)) };
}

export async function openRepoWorkOnDaemon(context: PluginInvocationContext, target: DesignRepoRef, repoSaveBasis: DesignRepoSaveBasis) {
    const { admitDesignRepoCheckout, openDesignRepoWork } = await import('./designRepoWork.js');
    const checkout = await admitDesignRepoCheckout(context, target, 'read');
    const repo = await openDesignRepoWork(checkout, target, { includeAssets: 'scene', repoSaveBasis, requireSceneBasis: true });
    return { ...repo, header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: repo.title } };
}

export function openWork(context: PluginAccountActionContext, target: ArtifactRef, options?: WorkReadOptions): Promise<OpenArtifactWork>;
export function openWork(context: PluginAccountActionContext, target: DesignRepoRef, options?: WorkReadOptions): Promise<OpenRepoWork>;
export function openWork(context: PluginAccountActionContext, target: DesignWorkRefV1, options?: WorkReadOptions): Promise<OpenWork>;
export async function openWork(context: PluginAccountActionContext, target: DesignWorkRefV1, options?: WorkReadOptions) {
    if (target.kind === 'repo') return openRepoWork(context, target, options);
    return openDesignWorkRevision(context, target, undefined, options);
}

type WorkActionContext = Pick<PluginInvocationContext, 'signal'> & {
    services: { actions: Pick<PluginInvocationContext['services']['actions'], 'execute'> };
};

/** The Artifact owner opens the selected body and passes its decoded Blob to the local caller. */
export async function openDesignWorkContent(context: WorkActionContext, artifactId: string, options?: ArtifactWorkReadOptions,
    expectedHomeServerId?: string, selected?: z.infer<typeof revision>) {
    const { artifact, bytes } = await openDesignArtifact(context, artifactId, selected, { expectedHomeServerId, purpose: options?.purpose });
    return decodeDesignWorkContent(artifact, bytes, options);
}

async function getDesignArtifact(context: WorkActionContext, artifactId: string, {
    selected, artifactBinaryTransfer, purpose,
}: {
    selected?: { bodyVersion: number; headerVersion?: number };
    artifactBinaryTransfer?: import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer'];
    purpose?: ArtifactOpenPurpose;
} = {}) {
    const { artifact } = completed(await context.services.actions.execute('artifact.get', {
        artifactId, ...(selected ? { revision: selected } : {}),
    }, { signal: context.signal, ...(artifactBinaryTransfer ? { artifactBinaryTransfer } : {}) }));
    if (artifact && purpose === 'edit') requireEditableDesignArtifact(artifact.header);
    return artifact;
}

export async function openDesignArtifact(context: WorkActionContext, artifactId: string,
    selected?: { bodyVersion: number; headerVersion?: number },
    { expectedHomeServerId, purpose }: { expectedHomeServerId?: string; purpose?: ArtifactOpenPurpose } = {}) {
    let bytes: Uint8Array | undefined;
    const artifact = await getDesignArtifact(context, artifactId, { selected, purpose, artifactBinaryTransfer: {
        expectedHomeServerId, opened: (id, value) => { if (id === artifactId) bytes = value; },
    } });
    if (!artifact) fail('design_content_unavailable', 'The Design Artifact could not be opened.');
    return { artifact, bytes };
}

function requireDesignArtifactHome(context: PluginAccountActionContext, target: ArtifactRef) {
    if (target.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
}

export function openDesignArtifactRef(context: PluginAccountActionContext, target: ArtifactRef,
    selected?: z.infer<typeof revision>, purpose?: ArtifactOpenPurpose) {
    requireDesignArtifactHome(context, target);
    return openDesignArtifact(context, target.artifactId, selected, { purpose });
}

export async function openDesignWorkRevision(context: PluginAccountActionContext, target: ArtifactRef,
    selected: z.infer<typeof revision> | undefined, options?: ArtifactWorkReadOptions) {
    const { artifact, bytes } = await openDesignArtifactRef(context, target, selected, options?.purpose);
    return decodeDesignWorkContent(artifact, bytes, options);
}

function openSelectedWork(context: PluginAccountActionContext, target: ArtifactRef, selected?: z.infer<typeof revision>, options?: WorkReadOptions): Promise<OpenArtifactWork>;
function openSelectedWork(context: PluginAccountActionContext, target: DesignWorkRefV1, selected?: z.infer<typeof revision>, options?: WorkReadOptions): Promise<OpenWork>;
function openSelectedWork(context: PluginAccountActionContext, target: DesignWorkRefV1, selected?: z.infer<typeof revision>, options?: WorkReadOptions) {
    if (!selected) return openWork(context, target, options);
    if (target.kind === 'repo') fail('design_invalid_edit', 'Repository Work history is available in Git.');
    return openDesignWorkRevision(context, target, selected, options);
}

export async function openDesignExportSource(context: PluginAccountActionContext, target: DesignWorkRefV1,
    selected?: z.infer<typeof revision>, repoSaveBasis?: DesignRepoSaveBasis) {
    if (target.kind === 'repo') {
        const opened = await openSelectedWork(context, target, selected, { includeAssets: false, repoSaveBasis });
        return { kind: 'work' as const, tokenModes: projectDesignSceneTokenModes(opened.work,
            'repoSaveBasis' in opened ? opened.repoTokenModes : undefined) };
    }
    const { artifact, bytes } = await openDesignArtifactRef(context, target, selected);
    if (artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
        return { kind: 'system' as const, artifact, system: decodeDesignSystemContent(artifact.body, bytes) };
    }
    return { kind: 'work' as const, tokenModes: decodeDesignWorkContent(artifact, bytes, { includeAssets: false }).work.themeModes };
}

function readSourceBasis(basis: OpenWork): Record<string, JsonValue> {
    return 'repoSaveBasis' in basis ? { repoSaveBasis: basis.repoSaveBasis } : { revision: basis.artifact.revision };
}

export function conflict(expected: z.infer<typeof revision>, actual: z.infer<typeof revision>, frameRevision?: number): never {
    fail('version_mismatch', 'The Design work changed. Open the latest version to continue.', {
        expectedRevision: expected, actualRevision: actual, ...(frameRevision === undefined ? {} : { frameRevision }),
    });
}

type RepoMutationBasis = OpenRepoWork & Readonly<{
    expectedRepoSaveBasis: DesignRepoSaveBasis; confirmUnsupportedMarkup?: DesignRepoMarkupConfirmation; preserveTokenBindings?: true;
}>;
type ArtifactMutationBasis = OpenArtifactWork & Readonly<{ restoredFromBodyVersion?: number }>;
type WorkMutationBasis = ArtifactMutationBasis | RepoMutationBasis;

function encodeRepoMedia(media: DesignParameterMedia) {
    return encodeDesignRepoActionMedia({ assets: media.assets.values(), fontFaces: media.fontFaces });
}

export async function addRepoImage(context: PluginAccountActionContext, ref: DesignRepoRef,
    repoSaveBasis: DesignRepoSaveBasis, image: ReturnType<typeof decodeDesignImageAsset>) {
    return DesignRepoAddImageResultSchema.parse(await executeRepoAction(context, ids.repoSave, ref.machineId, {
        ref, repoSaveBasis, image: encodeDesignRepoActionMedia({ assets: [image], fontFaces: [] }),
    }));
}

// Include the observed pre-write scene only if a peer write may have changed what the editor opened.
function checkoutHistoryBefore(basis: RepoMutationBasis) {
    return pluginJsonValuesEqual(basis.repoSaveBasis, basis.expectedRepoSaveBasis) ? null : basis.work;
}

type PickedImageUpload = Readonly<{
    source: z.infer<typeof DesignPickedFileSourceV1Schema>; pickedImage: DesignPickedImageV1;
}>;

async function saveRepo(context: PluginAccountActionContext, basis: RepoMutationBasis, work: DesignWorkV1,
    title?: string, media?: DesignParameterMedia) {
    const changesThemeModes = !pluginJsonValuesEqual(basis.work.themeModes, work.themeModes);
    const result = DesignRepoSaveResultSchema.parse(await executeRepoAction(context, ids.repoSave, basis.ref.machineId, {
        ref: basis.ref, repoSaveBasis: basis.expectedRepoSaveBasis, before: basis.work, work,
        ...(basis.repoTokenModes || changesThemeModes ? { linkedTokens: true } : {}),
        ...(changesThemeModes && basis.repoTokenModes ? { repoTokenModes: basis.repoTokenModes } : {}),
        ...(changesThemeModes && basis.preserveTokenBindings ? { preserveTokenBindings: true } : {}),
        ...(title === undefined ? {} : { title }),
        ...(basis.confirmUnsupportedMarkup ? { confirmUnsupportedMarkup: basis.confirmUnsupportedMarkup } : {}),
        ...(media ? { media: encodeRepoMedia(media) } : {}),
    }));
    const frames = Object.fromEntries(Object.entries(work.frames).map(([id, frame]) =>
        [id, { ...frame, frameRevision: result.frameRevisions[id] ?? frame.frameRevision }]));
    // The full Work includes the untouched members from the read. Keep actual writes from the
    // save receipt, and pair the other retained members with the hashes from the same read as the Work.
    const files = Object.fromEntries(Object.entries(result.repoSaveBasis.files).map(([file, hash]) => [
        file, hash === basis.expectedRepoSaveBasis.files[file] ? basis.repoSaveBasis.files[file] ?? hash : hash,
    ]));
    const diagnostics = basis.diagnostics.filter(({ file }) =>
        files[file] !== undefined && files[file] === basis.repoSaveBasis.files[file]);
    return { ...result, repoSaveBasis: { ...result.repoSaveBasis, files }, work: { ...work, frames }, diagnostics };
}

type WorkFiling = ReturnType<typeof designProjectFiling>;
type ArtifactWorkWrite = Awaited<ReturnType<typeof saveDesignPackageContent>> | Awaited<ReturnType<typeof saveDesignSnapshotContent>>;
type SavedArtifactWork = ReturnType<typeof completed<ArtifactWorkWrite>>;
function persistWork(context: PluginAccountActionContext, basis: ArtifactMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling): Promise<ArtifactWorkWrite>;
function persistWork(context: PluginAccountActionContext, basis: RepoMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia): ReturnType<typeof saveRepo>;
function persistWork(context: PluginAccountActionContext, basis: WorkMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling): Promise<ArtifactWorkWrite | Awaited<ReturnType<typeof saveRepo>>>;
async function persistWork(context: PluginAccountActionContext, basis: WorkMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling) {
    if ('repoSaveBasis' in basis) return saveRepo(context, basis, work, title, media);
    const { restoredFromBodyVersion } = basis;
    if (media) {
        const { bytes } = mergeDesignWorkMedia(work, basis.media, { assets: [...media.assets.values()], faces: media.fontFaces });
        return saveDesignPackageContent(context, basis.artifact, bytes, title, undefined, restoredFromBodyVersion, filing);
    }
    if (basis.media) {
        const snapshot = JSON.stringify(work);
        const bytes = basis.media.rewriteSnapshot?.(snapshot) ?? encodeDesignPackageV1({
            snapshot, assets: [...basis.media.assets.values()], fontFaces: basis.media.fontFaces,
        });
        return saveDesignPackageContent(context, basis.artifact, bytes, title, undefined, restoredFromBodyVersion, filing);
    }
    return saveDesignSnapshotContent(context, basis.artifact, JSON.stringify(work), title, restoredFromBodyVersion, filing);
}

export function save(context: PluginAccountActionContext, basis: ArtifactMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling): Promise<SavedArtifactWork>;
export function save(context: PluginAccountActionContext, basis: RepoMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia): ReturnType<typeof saveRepo>;
export function save(context: PluginAccountActionContext, basis: WorkMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling): Promise<SavedArtifactWork | Awaited<ReturnType<typeof saveRepo>>>;
export async function save(context: PluginAccountActionContext, basis: WorkMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling) {
    return completed(await saveWork(context, basis, work, title, media, filing));
}

function saveWork(context: PluginAccountActionContext, basis: WorkMutationBasis, work: DesignWorkV1, title?: string, media?: DesignParameterMedia, filing?: WorkFiling) {
    const parsed = DesignWorkV1Schema.safeParse(work);
    if (!parsed.success) fail('design_invalid_edit', 'The updated work has invalid scene references.');
    return persistWork(context, basis, parsed.data, title, media, filing);
}

function designPackageUpload(context: WorkActionContext, artifactId: string, bytes: Uint8Array,
    expectedRevision?: OpenArtifactWork['artifact']['revision'], expectedHomeServerId?: string) {
    const uploadHandle = globalThis.crypto.randomUUID();
    const artifactBinaryTransfer: NonNullable<import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']> = {
        expectedHomeServerId,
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

export async function saveDesignPackageContent(context: WorkActionContext, artifact: OpenArtifactWork['artifact'], bytes: Uint8Array, title?: string, expectedHomeServerId?: string, restoredFromBodyVersion?: number, filing?: WorkFiling) {
    const { uploadHandle, options } = designPackageUpload(context, artifact.artifactId, bytes, artifact.revision, expectedHomeServerId);
    return completed(await context.services.actions.execute('artifact.update', {
        artifactId: artifact.artifactId, expectedRevision: artifact.revision, uploadHandle,
        ...(restoredFromBodyVersion === undefined ? {} : { restoredFromBodyVersion }),
        ...(filing === undefined ? {} : { filing }),
        header: { ...artifact.header, ...(title === undefined ? {} : { title }) },
    }, options), 'Your Design Work was unchanged. Review the Artifact update approval setting, then try again.');
}

export function saveDesignSnapshotContent(context: PluginAccountActionContext, artifact: OpenArtifactWork['artifact'], body: string, title?: string, restoredFromBodyVersion?: number, filing?: WorkFiling) {
    return context.services.actions.execute('artifact.update', {
        artifactId: artifact.artifactId,
        expectedRevision: artifact.revision,
        header: { ...artifact.header, ...(title === undefined ? {} : { title }) },
        ...(restoredFromBodyVersion === undefined ? {} : { restoredFromBodyVersion }),
        ...(filing === undefined ? {} : { filing }),
        body,
    }, { signal: context.signal });
}

type WorkMutation = z.infer<z.ZodObject<typeof mutation>>;
type ArtifactMutation = z.infer<z.ZodObject<typeof artifactMutation>>;
type RepoMutation = Omit<WorkMutation, 'ref'> & { ref: DesignRepoRef };
function requireRepoMutationBasis(input: WorkMutation) {
    if (!input.repoSaveBasis || input.expectedRevision) fail('design_invalid_edit', 'Read the repository Work to get its save basis.');
    return input.repoSaveBasis;
}

function requireArtifactMutationRevision(input: WorkMutation) {
    if (!input.expectedRevision || input.repoSaveBasis || input.confirmUnsupportedMarkup) {
        fail('design_invalid_edit', 'Read the Artifact Work to get its revision.');
    }
    return input.expectedRevision;
}

function withDesignWorkReviewQuestion(header: OpenArtifactWork['artifact']['header'], reviewQuestion?: string) {
    if (reviewQuestion === undefined) return header;
    const { reviewQuestion: _previous, ...rest } = header;
    return reviewQuestion.trim() ? { ...rest, reviewQuestion } : rest;
}

function linkedTokenModes(opened: OpenArtifactWork | OpenRepoWork) {
    return 'repoSaveBasis' in opened ? opened.repoTokenModes : undefined;
}

export function readMutation(context: PluginAccountActionContext, input: ArtifactMutation, options?: WorkReadOptions): Promise<OpenArtifactWork>;
export function readMutation(context: PluginAccountActionContext, input: RepoMutation, options?: WorkReadOptions): Promise<RepoMutationBasis>;
export function readMutation(context: PluginAccountActionContext, input: WorkMutation, options?: WorkReadOptions): Promise<WorkMutationBasis>;
export async function readMutation(context: PluginAccountActionContext, input: WorkMutation, options?: WorkReadOptions): Promise<WorkMutationBasis> {
    if (input.ref.kind === 'repo') {
        const expected = requireRepoMutationBasis(input);
        const basis = await openWork(context, input.ref, { includeAssets: false, ...options,
            repoSaveBasis: expected, verifyAllObserved: options?.verifyAllObserved === true });
        return { ...basis, expectedRepoSaveBasis: expected, confirmUnsupportedMarkup: input.confirmUnsupportedMarkup };
    }
    const expected = requireArtifactMutationRevision(input);
    const basis = await openWork(context, input.ref, { purpose: 'edit', ...options });
    if (!pluginJsonValuesEqual(basis.artifact.revision, expected)) conflict(expected, basis.artifact.revision);
    return basis;
}

async function mutateFrame(context: PluginAccountActionContext, input: z.infer<z.ZodObject<typeof frameMutation>>,
    operations: readonly DesignLayerEditV1[], allowLocked?: boolean, image?: z.infer<typeof DesignUploadedImageV1Schema>,
    upload?: PickedImageUpload): Promise<Record<string, JsonValue>> {
    const target = input.ref;
    const expected = input.expectedRevision;
    if (target.kind === 'repo') {
        const repoSaveBasis = requireRepoMutationBasis(input);
        const { frameId, expectedFrameRevision, confirmUnsupportedMarkup } = input;
        const saved = DesignRepoFrameEditResultSchema.parse(await executeRepoAction(context, ids.repoSave, target.machineId, {
            ref: target, repoSaveBasis, edit: { frameId, expectedFrameRevision, operations: [...operations],
                ...(allowLocked === undefined ? {} : { allowLocked }) },
            ...(confirmUnsupportedMarkup === undefined ? {} : { confirmUnsupportedMarkup }),
            ...(upload ? upload : image ? { image } : {}),
        }));
        return { ...saved, rebased: false };
    }
    const asset = image && decodeDesignImageAsset(image);
    const addedMedia = asset ? { assets: new Map([[asset.assetId, asset]]), fontFaces: [] } : undefined;
    if (!expected || input.repoSaveBasis || input.confirmUnsupportedMarkup) {
        fail('design_invalid_edit', 'Read the Artifact Work to get its revision.');
    }
    const requiresWorkRevision = operations.some(designLayerEditRequiresWorkRevision);
    function apply(basis: OpenArtifactWork, expectedRevision: z.infer<typeof revision>) {
        const { artifact, work } = basis;
        const frameRevision = work.frames[input.frameId]?.frameRevision;
        if (frameRevision !== input.expectedFrameRevision) {
            conflict(expectedRevision, artifact.revision, frameRevision);
        }
        if ((requiresWorkRevision && !pluginJsonValuesEqual(expectedRevision, artifact.revision))
            || expectedRevision.bodyVersion > artifact.revision.bodyVersion
            || expectedRevision.headerVersion > artifact.revision.headerVersion) {
            conflict(expectedRevision, artifact.revision);
        }
        return applyDesignFrameOperations(work, input.frameId, operations, artifact.revision.bodyVersion + 1, allowLocked, asset?.assetId);
    }

    const packageRead: WorkReadOptions = { purpose: 'edit', ...(!asset && { prepareSnapshotRewrite: true as const }) };
    let basis = await openWork(context, target, packageRead);
    let next = apply(basis, expected);
    let saved;
    try { saved = await persistWork(context, basis, next.work, undefined, addedMedia); }
    catch (error) {
        if (!isPluginError(error) || error.code !== 'version_mismatch') throw error;
        const latest = await openWork(context, target, packageRead);
        if (pluginJsonValuesEqual(latest.artifact.revision, basis.artifact.revision)) throw error;
        basis = latest;
        next = apply(basis, expected);
        saved = await persistWork(context, basis, next.work, undefined, addedMedia);
    }
    if (isPluginActionApprovalRequestCreated(saved)) return saved;
    const [designCheck] = await checksAfterEdit({ ref: target, revision: saved.revision }, next.work, [input.frameId],
        () => readWorkBreakpoints(context, target.serverId, { artifact: basis.artifact, work: next.work }));
    return { ...saved, frameRevision: next.work.frames[input.frameId]!.frameRevision, result: { inverse: next.inverse },
        ...(designCheck ? { designCheck } : {}), rebased: !pluginJsonValuesEqual(expected, basis.artifact.revision) };
}

type BreakpointContext = WorkActionContext & Parameters<typeof requireAccountStorage>[0];

const storage = (context: Parameters<typeof requireAccountStorage>[0]) => requireAccountStorage(context, {
    code: 'design_settings_unavailable', message: 'Design preferences need Account storage.',
}).kv;

export async function readDesignSettings(context: Pick<BreakpointContext, 'signal' | 'services'>) {
    const entry = await storage(context).get(settingsKey, { signal: context.signal });
    return DesignPreferencesSchema.parse(entry && !('deleted' in entry) ? entry.value : {});
}

function projectBreakpointReader(context: WorkActionContext, serverId: string) {
    return async (sourceId: string) => {
        const result = completed(await context.services.actions.execute(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, { signal: context.signal }));
        if (!result.ok) {
            if (result.error === 'source_unavailable') return undefined;
            fail(result.error, 'The Project Source could not be opened.');
        }
        return result.source.designBreakpoints;
    };
}

/** Where a copy is filed: the original's Project, if this person can open it now. Otherwise the copy names none. */
export async function readDesignCopyProject(context: WorkActionContext, serverId: string,
    { access, provenance }: Readonly<{ access: string; provenance?: ArtifactRevisionProvenanceV1 }>) {
    const { projectKey, projectSourceId } = provenance ?? {};
    if (access === 'view') return {};
    // Without a Project Source, only the owner's own computers know the Project.
    if (!projectSourceId) return access === 'owner' ? { projectKey } : {};
    const project = completed(await context.services.actions.execute(PROJECT_SOURCE_READ_ACTION_ID_V1,
        { serverId, sourceId: projectSourceId }, { signal: context.signal }));
    return project.ok ? { projectKey, projectSourceId } : {};
}

export function readWorkBaseWidths(context: WorkActionContext, serverId: string, opened: OpenedDesignBreakpointBasis) {
    return readOpenedDesignBaseWidths(opened, projectBreakpointReader(context, serverId));
}

export function readWorkBreakpoints(
    context: BreakpointContext,
    serverId: string,
    basis: Pick<OpenRepoWork, 'repoSaveBasis' | 'work'> | Parameters<typeof readOpenedDesignBreakpoints>[0],
    prefetchedPreferences?: Promise<z.output<typeof DesignPreferencesSchema>>,
) {
    const opened = 'repoSaveBasis' in basis ? { artifact: {}, work: basis.work } : basis;
    return readOpenedDesignBreakpoints(opened, {
        readPreferences: () => prefetchedPreferences ?? readDesignSettings(context),
        readProjectBreakpoints: projectBreakpointReader(context, serverId),
    });
}

export async function readDesignFrameCode(input: z.output<z.ZodObject<typeof designCodeFrameAddress>>
    & { format: DesignCodeExportFormat; filledValues?: DesignParameterBatchInput['rows'][number]['values'] },
    context: PluginAccountActionContext) {
    const basis = await openSelectedWork(context, input.ref, input.revision, {
        repoAssetDemand: 'scene', repoSaveBasis: input.repoSaveBasis,
        ...(input.repoSaveBasis ? { requireSceneBasis: true } : {}),
    });
    const repoTokenModes = 'repoSaveBasis' in basis ? basis.repoTokenModes : undefined;
    const { work, media } = input.filledValues
        ? fillDesignFrames(designWorkWithEffectiveTokens(basis.work, repoTokenModes), basis.media, input.filledValues, [input.frameId])
        : basis;
    const frame = readDesignFrame(work, input.frameId);
    const projection = frame.viewportId === undefined ? await readWorkBreakpoints(context, context.accountScope?.serverId ?? '', basis) : undefined;
    const scene = resolveDesignRenderScene(work, { ...input, frameRevision: frame.frameRevision,
        modeId: input.filledValues ? frame.modeId ?? input.modeId : input.modeId }, projection, repoTokenModes);
    if (!scene.ok) fail(scene.code, 'The selected Design viewport or mode is unavailable.');
    return exportDesignCode(input.format, {
        frame: scene.frame, viewport: scene.viewport, tokens: scene.tokens ?? {}, ...media, nodeId: input.nodeId,
    });
}

const repoApprovalPath = { key: 'plugins.design.ui.pathRelativeToTheCheckout', fallback: 'Path relative to the checkout' } as const;

export const accountExecution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;
export const designAccountActionSurfaces = ['ui', 'cli', 'mcp', 'agent', 'plugin'] as const;

type DesignAccountAction = Extract<PluginActionDeclaration, { execution: { target: 'account' } }> & {
    run(value: JsonValue, context: PluginAccountActionContext): JsonValue | Promise<JsonValue>;
};

/** A repository Design is saved as files in the checkout; every other one lives in the Account the Action runs as. */
export const designChangesAccount: NonNullable<DesignAccountAction['changesAccount']> = { op: 'not', predicate: { op: 'eq', path: 'ref.kind', value: 'repo' } };

export function defineDesignAccountAction<Schema extends z.core.$ZodType>(localId: string, title: PluginActionDeclaration['title'], input: Schema, write: boolean,
    run: (input: z.output<Schema>, context: PluginAccountActionContext) => JsonValue | Promise<JsonValue>,
    options: {
        /** What an Agent reads when it looks for the Action to use. */
        description?: string;
        invokingUi?: true;
        invalidInput?: (error: z.core.$ZodError, schema: PluginJsonSchema) => never;
        settings?: boolean;
        hostAccess?: DesignAccountAction['hostAccess'];
        scopes?: DesignAccountAction['scopes'];
        sessionTarget?: DesignAccountAction['sessionTarget'];
        returnsContent?: DesignAccountAction['returnsContent'];
        personOnly?: boolean;
        destructive?: true;
        surfaces?: DesignAccountAction['surfaces'];
        confirmation?: DesignAccountAction['confirmation'];
        checkoutDestination?: 'ref' | 'target';
        editsRefArtifact?: true | 'designArtifactRef';
        /** When a write changes the Account. By default, always except for a repository Design in `ref`. */
        changesAccount?: DesignAccountAction['changesAccount'];
        /** The facts the usual question shows; the rest of the input stays in its details. */
        confirmationFields?: NonNullable<DesignAccountAction['confirmation']>['inputFields'];
        confirmVerb?: DesignAccountAction['confirmVerb'];
    } = {}): DesignAccountAction {
    const surfaces: DesignAccountAction['surfaces'] = options.surfaces ?? [...designAccountActionSurfaces];
    const confirmationTitle = typeof title === 'string' ? `${title}?` : { key: `${title.key}.confirm`, fallback: `${title.fallback}?` };
    const confirmLabel = { key: 'bundledPlugins.shared.save', fallback: 'Save' };
    const checkoutConfirmation = options.checkoutDestination && {
        title: confirmationTitle,
        confirmLabel,
        inputFields: [{ path: `${options.checkoutDestination}.path`, title: repoApprovalPath }],
    };
    const inputSchema = designActionJsonSchema(input);
    return {
        title,
        ...(options.description ? { description: options.description } : {}),
        execution: options.invokingUi ? { ...accountExecution, invokingUi: true } : accountExecution,
        scopes: options.scopes ?? ['global'], readOnly: !write,
        ...(options.sessionTarget ? { sessionTarget: options.sessionTarget } : {}),
        ...(options.destructive ? { dangerLevel: 'destructive', irreversible: true }
            : { dangerLevel: write ? 'writesRemote' : 'safe' }),
        ...(write ? { changesAccount: options.changesAccount ?? designChangesAccount } : {}),
        ...(!write ? { returnsContent: options.returnsContent ?? 'none' } : {}),
        ...(surfaces.includes('cli') ? { cli: { path: ['design', ...localId.split('/')] } } : {}),
        surfaces,
        ...(write ? { confirmation: options.confirmation ?? (options.checkoutDestination === 'target' && checkoutConfirmation
            ? checkoutConfirmation : {
                title: confirmationTitle,
                body: { key: 'plugins.design.text.saveTheseChangesToYourHome', fallback: 'Save these changes to your Home.' },
                confirmLabel,
                ...(options.confirmationFields ? { inputFields: options.confirmationFields } : {}),
                ...(checkoutConfirmation ? { variant: { ...checkoutConfirmation, when: { op: 'eq', path: 'ref.kind', value: 'repo' } } } : {}),
            }) } : {}),
        ...(options.editsRefArtifact ? { approvalScope: { kind: 'artifact' as const, field: options.editsRefArtifact === true ? 'ref' : options.editsRefArtifact } } : {}),
        ...(options.confirmVerb ? { confirmVerb: options.confirmVerb } : {}),
        ...(options.personOnly ? { personOnly: true as const } : {}),
        ...(write && !options.personOnly && !options.destructive
            ? { confirmationWhen: { presentUserUi: false } } : {}),
        ...(options.hostAccess || options.settings
            ? { hostAccess: [...(options.hostAccess ?? []), ...(options.settings ? [accountStorageId] : [])] } : {}),
        inputSchema,
        run(value: JsonValue, context: PluginAccountActionContext) {
            const parsed = z.safeParse(input, value);
            if (!parsed.success) {
                if (options.invalidInput) options.invalidInput(parsed.error, inputSchema);
                const issue = deepestIssue(parsed.error.issues);
                fail('design_invalid_edit', issue?.path.length
                    ? `The Design Action input is invalid at ${issue.path.map(String).join('.')}: ${issue.message}`
                    : 'The Design Action input is invalid.');
            }
            return run(parsed.data, context);
        },
    };
}

const action = defineDesignAccountAction;

function nextWorkRevision(basis: OpenWork): number {
    return 'artifact' in basis ? basis.artifact.revision.bodyVersion + 1 : 1;
}

type BulkPin = Omit<Extract<DesignBulkOutputRow, { status: 'created'; revision: unknown }>, 'rowIndex' | 'title' | 'status'>
    | Omit<Extract<DesignBulkOutputRow, { status: 'created'; repoSaveBasis: unknown }>, 'rowIndex' | 'title' | 'status'>;

export async function createDesignBulkRows<Row extends { title?: string }, Frames>(
    rows: readonly Row[], title: string, create: (row: Row, title: string) => Promise<{ pin: BulkPin; frames: Frames }>,
) {
    const settled = await Promise.all(rows.map(async (row, rowIndex) => {
        const workTitle = row.title ?? (rows.length === 1 ? title : `${title} — Item ${rowIndex + 1}`);
        try {
            const { pin, frames } = await create(row, workTitle);
            return { work: { ...pin, title: workTitle, frames }, outcome: { ...pin, rowIndex, title: workTitle, status: 'created' as const } };
        } catch (error) {
            return { outcome: settleDesignBulkWriteFailure(rowIndex, workTitle, error) };
        }
    }));
    return { works: settled.flatMap(row => row.work ? [row.work] : []), outcomes: settled.map(row => row.outcome) };
}

export const designAccountStorageAccess = {
    id: accountStorageId, capability: 'storage.account', reason: 'Read and save your Design preferences.',
    scope: { enabled: true },
} as const;


export function createDesignWork(context: PluginAccountActionContext, input: DesignWorkCreation & { media?: DesignParameterMedia; owner?: ArtifactOwner }) {
    const { header, filing, snapshot } = designWorkDocument(input);
    return createDesignSnapshotArtifact(context, header, snapshot, input.media, undefined, input.owner, filing);
}


export function createDesignSnapshotArtifact(context: PluginAccountActionContext, header: Record<string, unknown>,
    snapshot: string, media?: DesignParameterMedia, id?: string, owner?: ArtifactOwner, filing?: WorkFiling) {
    return createDesignArtifactBody(context, header, designSnapshotBody(snapshot, media), id, owner, filing);
}

function designSnapshotBody(snapshot: string, media?: DesignParameterMedia) {
    return media ? encodeDesignPackageV1({ snapshot, assets: [...media.assets.values()], fontFaces: media.fontFaces }) : snapshot;
}

function createDesignArtifactBody(context: PluginAccountActionContext, header: Record<string, unknown>,
    body: string | Uint8Array, id?: string, owner?: ArtifactOwner, filing?: WorkFiling) {
    const metadata = { header, ...(owner ? { owner } : {}), ...(filing === undefined ? {} : { filing }) };
    if (typeof body !== 'string') {
        const artifactId = id ?? globalThis.crypto.randomUUID();
        const { uploadHandle, options } = designPackageUpload(context, artifactId, body);
        return context.services.actions.execute('artifact.create', { artifactId, ...metadata, uploadHandle }, options).then(completed);
    }
    return context.services.actions.execute('artifact.create', { ...(id ? { artifactId: id } : {}), ...metadata, body },
        { signal: context.signal });
}

const prepareRepoBuildInput = z.strictObject({
    ref: designRepoWorkRef, repoSaveBasis: designRepoSaveBasis, breakpointProjection: DesignBreakpointProjectionSchema.optional(),
});

async function prepareRepoBuild(input: z.output<typeof prepareRepoBuildInput>, context: PluginAccountActionContext) {
    const { serverId, accountId } = context.accountScope ?? {};
    if (!serverId || !accountId) fail('design_content_unavailable', 'Open Happier Home to save a Design copy.');
    const { ref, repoSaveBasis, breakpointProjection } = input;
    const opened = await openWork(context, ref, {
        includeAssets: true, repoAssetDemand: 'scene', repoSaveBasis, verifyAllObserved: true, requireSceneBasis: true,
    });
    const viewports = breakpointProjection ?? await readWorkBreakpoints(context, serverId, opened);
    const { title, work, media } = prepareDesignRepoDraftCopy({
        title: opened.header.title, draft: designWorkWithEffectiveViewports(opened.work, viewports),
        repoTokenModes: opened.repoTokenModes, media: opened.media,
    });
    const snapshot = JSON.stringify(work);
    const snapshotHash = computeSha256HexDigest(JSON.stringify([opened.repoSaveBasis, snapshot]));
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title, repoBuildSource: { ref, snapshotHash } };
    const artifactId = designRepoBuildArtifactId(accountId, ref);
    const current = await getDesignArtifact(context, artifactId).catch(error => {
        if (isPluginError(error) && error.code === 'artifact_not_found') return null;
        throw error;
    });
    const home = { serverId, artifactId };
    const encodeBody = () => media ? encodeDesignPackageV1({
        snapshot, assets: [...media.assets.values()], fontFaces: media.fontFaces,
    }) : snapshot;
    if (!current) {
        const body = encodeBody();
        const created = completed(await createDesignArtifactBody(context, header, body, artifactId));
        // Create can acknowledge another writer's revision. The pinned read has the current header,
        // so only its actual body proves the acknowledgement corresponds to this snapshot.
        const pinned = await openDesignArtifact(context, artifactId, created.revision, { expectedHomeServerId: serverId });
        const source = readDesignRepoBuildSource(pinned.artifact.header);
        const sameBody = typeof body === 'string' ? body === pinned.artifact.body
            : pinned.bytes !== undefined && computeSha256HexDigest(body) === computeSha256HexDigest(pinned.bytes);
        if (!source || !pluginJsonValuesEqual(source.ref, ref) || !sameBody) {
            fail('version_mismatch', 'The repository Build copy changed. Try again.');
        }
        return { ref: home, revision: created.revision, work };
    }
    const source = readDesignRepoBuildSource(current.header);
    if (current.access !== 'owner' || !source || !pluginJsonValuesEqual(source.ref, ref)) {
        fail('artifact_access_forbidden', 'The repository Build copy could not be updated.');
    }
    if (source.snapshotHash === snapshotHash) return { ref: home, revision: current.revision, work };
    const target = { ...current, header: { ...current.header, ...header } };
    const body = encodeBody();
    const saved = typeof body === 'string' ? completed(await saveDesignSnapshotContent(context, target, body))
        : await saveDesignPackageContent(context, target, body, undefined, serverId);
    return { ref: home, revision: saved.revision, work };
}

const workCreation = { title: z.string().min(1), projectKey: z.optional(designId), projectSourceId: z.optional(designId), owner: artifactOwner };
const duplicateSource = { ref: designArtifactRef, title: z.string().min(1), revision: revision.optional() };
const imageUpload = DesignUploadedImageV1Schema.extend({ label: z.string().min(1) });

const putDesignFrameInput = z.strictObject({
    ...mutation, frame: DesignFrameV1Schema.omit({ frameRevision: true }), title: z.string(),
    viewport: DesignViewportV1Schema.optional(),
    parentId: z.union([designId, z.null()]).optional(),
});

const putDesignFrameWithFontSourceInput = putDesignFrameInput.extend({
    ...artifactMutation,
    fontSource: z.strictObject({ ref: designArtifactRef, revision }),
});

type PutDesignFrame = z.output<typeof putDesignFrameInput>;
type PutDesignFrameWithFontSource = z.output<typeof putDesignFrameWithFontSourceInput>;

async function missingDesignFrameMedia(context: PluginAccountActionContext, basis: OpenArtifactWork,
    frame: PutDesignFrame['frame'], source: PutDesignFrameWithFontSource['fontSource']): Promise<DesignParameterMedia | undefined> {
    const origin = await openDesignWorkRevision(context, source.ref, source.revision);
    if (!origin.media) return undefined;
    const installedFaces = new Set(basis.media?.fontFaces.map(fontFaceIdentityKey));
    const tokens = designFrameFontTokens(undefined, origin.work.themeModes);
    const fontFaces = collectDesignFontFaces(origin.media.fontFaces, [frame], tokens)
        .filter(face => !installedFaces.has(fontFaceIdentityKey(face)));
    const assets = new Map<string, DesignPackageAssetV1>();
    const assetIds = new Set([...collectDesignFrameAssetIds(frame), ...fontFaces.map(face => face.assetId)]);
    for (const assetId of assetIds) {
        const incoming = origin.media.assets.get(assetId);
        if (!incoming) continue;
        const installed = basis.media?.assets.get(assetId);
        if (installed && (installed.mime !== incoming.mime || installed.bytes.length !== incoming.bytes.length
            || installed.bytes.some((byte, index) => byte !== incoming.bytes[index]))) {
            conflict(source.revision, basis.artifact.revision);
        }
        if (!installed || !basis.work.assets.includes(assetId)) assets.set(assetId, installed ?? incoming);
    }
    return assets.size || fontFaces.length ? { assets, fontFaces } : undefined;
}

/** Preserve the existing linked frames' base widths before the first fixed size is stored. */
async function inheritedViewportsBeforeFixedFrame(context: PluginAccountActionContext, basis: WorkMutationBasis) {
    const { work } = basis;
    if (work.viewports.length || !Object.values(work.frames).some(frame => frame.viewportId === undefined)) return work.viewports;
    const { breakpoints } = await readWorkBreakpoints(context, context.accountScope?.serverId ?? '', basis);
    return [...designViewports(work, { breakpoints, personalBreakpoints: [] })];
}

export async function writeDesignFrame(input: PutDesignFrame | PutDesignFrameWithFontSource, context: PluginAccountActionContext,
    checkScene?: (work: DesignWorkV1, readBreakpoints: () => ReturnType<typeof readWorkBreakpoints>) => Promise<void>) {
    const fontSource = 'fontSource' in input && (
        input.fontSource.ref.serverId !== input.ref.serverId || input.fontSource.ref.artifactId !== input.ref.artifactId
        || input.fontSource.revision.bodyVersion !== input.expectedRevision.bodyVersion
    ) ? input.fontSource : undefined;
    const basis = await readMutation(context, input, fontSource ? undefined : { prepareSnapshotRewrite: true });
    const work = structuredClone(basis.work);
    if (input.viewport) {
        if (input.frame.viewportId !== input.viewport.id) fail('design_invalid_edit', 'Select the viewport for this frame.');
        work.viewports = await inheritedViewportsBeforeFixedFrame(context, basis);
        const previousViewport = work.viewports.find(viewport => viewport.id === input.viewport?.id);
        if (previousViewport && !pluginJsonValuesEqual(designViewportSize(previousViewport), designViewportSize(input.viewport))) {
            fail('design_invalid_edit', 'This viewport already has a different size or name.');
        }
        if (!previousViewport) work.viewports = designWithFrameViewport(work.viewports, input.viewport);
    }
    const frame = putDesignFrame(work, input, nextWorkRevision(basis));
    const { frameRevision } = frame;
    if (checkScene) {
        await checkScene(work, () => readWorkBreakpoints(context, context.accountScope?.serverId ?? '', { ...basis, work }));
    }
    if ('artifact' in basis) {
        const media = fontSource && await missingDesignFrameMedia(context, basis, frame, fontSource);
        const snapshot = media ? includeDesignWorkAssetIds(work, media.assets.keys()) : work;
        return { ...await save(context, basis, snapshot, undefined, media), frameRevision };
    }
    return save(context, basis, work);
}

function putDesignFrame(work: DesignWorkV1, input: Pick<PutDesignFrame, 'frame' | 'title' | 'parentId'>, revision: number) {
    const id = input.frame.frameId;
    const previous = work.nodes[id];
    if (previous && previous.kind !== 'frame') fail('design_invalid_edit', 'The Design node is already used by another page.');
    if (!previous) {
        const parent = input.parentId == null ? null : work.nodes[input.parentId];
        if (parent === undefined) fail('design_invalid_edit', 'The parent Design page is missing.');
        (parent?.children ?? work.roots).push(id);
    }
    work.nodes[id] = { kind: 'frame', title: input.title, children: previous?.children ?? [] };
    const previousFrame = work.frames[id];
    const frameRevision = Math.max(revision, (previousFrame?.frameRevision ?? 0) + 1);
    const frame = { ...input.frame, frameRevision };
    if (previousFrame) assertDesignFrameWritePreservesLocks(previousFrame, frame);
    work.frames[id] = frame;
    return frame;
}

const putDesignPictureFramesInput = z.strictObject({
    ...artifactMutation, parentId: designId,
    fromPictures: z.array(imageUpload.extend({ mime: z.enum(DESIGN_RASTER_MIME_TYPES), width: positive, height: positive })).min(1),
});

async function writeDesignPictureFrames(input: z.output<typeof putDesignPictureFramesInput>, context: PluginAccountActionContext) {
    const pictures = [];
    const failedLabels: string[] = [];
    for (const { mime, data, label, width, height } of input.fromPictures) {
        try {
            pictures.push({ ...createDesignMediaSourceAsset({ mime, label, bytes: decodeBase64(data) }), label, width, height });
        } catch (error) {
            if (!isPluginError(error) || error.code !== 'design_package_invalid') throw error;
            failedLabels.push(label);
        }
    }
    const frameIds: string[] = [];
    if (!pictures.length) return { frameIds, failedLabels };
    const basis = await readMutation(context, input);
    const work = structuredClone(basis.work);
    const viewports = await inheritedViewportsBeforeFixedFrame(context, basis);
    const assets = new Map<string, DesignPackageAssetV1>();
    const frameViewports = [];
    const revision = nextWorkRevision(basis);
    for (const { asset, layerTree, label, width, height } of pictures) {
        const frameId = globalThis.crypto.randomUUID();
        frameIds.push(frameId);
        frameViewports.push({ id: frameId, name: label, width, height });
        putDesignFrame(work, { frame: { frameId, viewportId: frameId, layerTree, styles: {}, stylesheet: '' },
            title: label, parentId: input.parentId }, revision);
        assets.set(asset.assetId, asset);
    }
    work.viewports = designWithFrameViewports(viewports, frameViewports);
    work.assets = [...new Set([...work.assets, ...assets.keys()])];
    return { ...await save(context, basis, work, undefined, { assets, fontFaces: [] }), frameIds, failedLabels };
}

/** A list row then says which Project its design is in. */
const WITH_FILING = { includeFiling: true } as const;

export const designActions = {
    [ids.list]: action(ids.list, { key: 'plugins.design.actions.work.list', fallback: 'List Design work' }, z.strictObject({
        projectKey: z.optional(designId), cursor: z.optional(designId),
    }), false, async ({ projectKey, cursor }, context) => withoutRepoBuildHistory(completed(await context.services.actions.execute('artifact.list', {
        kind: DESIGN_WORK_ARTIFACT_KIND_V1, ...WITH_FILING, ...(projectKey ? { projectKey } : {}), ...(cursor ? { cursor } : {}),
    }, { signal: context.signal }))), { invokingUi: true }),
    [ids.systemList]: action(ids.systemList, { key: 'plugins.design.actions.system.list', fallback: 'List Design systems' }, z.strictObject({
        cursor: z.optional(designId),
    }), false, async ({ cursor }, context) => completed(await context.services.actions.execute('artifact.list', {
        kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, ...WITH_FILING, ...(cursor ? { cursor } : {}),
    }, { signal: context.signal })), { invokingUi: true }),
    [ids.create]: action(ids.create, { key: 'plugins.design.actions.work.create', fallback: 'Create Design work' }, z.union([
        z.strictObject({ ...workCreation, work: DesignWorkV1Schema.optional() }),
        z.strictObject({ ...workCreation, images: z.array(imageUpload).min(1) }),
    ]), true, (input, context) => {
        if (!('images' in input)) return createDesignWork(context, input);
        const { images, ...placement } = input;
        return createDesignWork(context, { ...placement,
            ...prepareDesignImageWork(placement.title, images.map(({ data, ...item }) => ({ ...item, bytes: decodeBase64(data) }))),
        });
    }, { invokingUi: true,
        description: 'Create a Design on your Home. The request to create this design may wait for approval. Approving it saves the design, so do not send it again.' }),
    [ids.storeAdopt]: action(ids.storeAdopt, { key: 'plugins.design.actions.store.adopt', fallback: 'Use published Design' }, z.strictObject({ ...storeDesign, owner: artifactOwner }), true, async ({ kind, source, owner }, context) => {
        const result = completed(await context.services.actions.execute(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, ...source },
            { signal: context.signal }));
        const { content, snapshot, media, title } = openPinnedStoreDesign(result, kind, source);
        const body = designSnapshotBody(content.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1
            ? JSON.stringify(replaceDesignSystem(undefined, content, 1)) : snapshot, media);
        return createDesignArtifactBody(context, {
            kind: kind === 'designTemplate' ? DESIGN_WORK_ARTIFACT_KIND_V1 : DESIGN_SYSTEM_ARTIFACT_KIND_V1,
            title,
            storeLineage: { source, baseContentHash: computeSha256HexDigest(body) },
        }, body, undefined, owner);
    }, { invokingUi: true }),
    [ids.listRepo]: action(ids.listRepo, { key: 'plugins.design.actions.work.list-repo', fallback: 'List repository Designs' }, DesignRepoCheckoutAddressSchema, false, async (input, context) =>
        DesignRepoListResultSchema.parse(await executeRepoAction(context, ids.repoList, input.machineId, input)), { invokingUi: true }),
    [ids.copyToRepo]: action(ids.copyToRepo, { key: 'plugins.design.actions.work.copy-to-repo', fallback: 'Save Design copy to repository' }, z.strictObject({
        ref: designArtifactRef, target: designRepoWorkRef, revision: revision.optional(), title: z.string().min(1).optional(),
    }), true, async ({ ref, target, revision, title }, context) => {
        if (ref.serverId !== context.accountScope?.serverId) fail('design_content_unavailable', 'Select a Design Artifact on this Home.');
        const result = DesignRepoSaveResultSchema.parse(await executeRepoAction(context, ids.repoCreate, target.machineId, {
            ref: target, source: ref, ...(revision === undefined ? {} : { revision }), ...(title === undefined ? {} : { title }),
        }));
        return { ref: target, ...result };
    }, { invokingUi: true, checkoutDestination: 'target', changesAccount: false }),
    [ids.builtPrepareRepo]: action(ids.builtPrepareRepo,
        'Save a design to compare with what is built', prepareRepoBuildInput, true, prepareRepoBuild,
        { invokingUi: true, settings: true, changesAccount: true,
            description: 'Call before building a repository Design. Saves the design as it is now, so built/save can keep the pictures beside it. First call work/read with includeAssets: "scene", then pass the ref and repoSaveBasis it returns.' }),
    [ids.copyToAccount]: action(ids.copyToAccount, { key: 'plugins.design.actions.work.copy-to-account', fallback: 'Save Design copy to Happier Home' }, z.union([
        z.strictObject({ ref: designRepoWorkRef, title: z.string().min(1).optional() }),
        z.strictObject({
            ref: designRepoWorkRef, title: z.string().min(1), draft: DesignWorkV1Schema,
            media: DesignRepoActionMediaSchema.optional(), repoTokenModes: DesignTokenModesV1Schema.optional(),
        }),
    ]), true, async (input, context) => {
        const { serverId } = context.accountScope ?? {};
        if (!serverId) fail('design_content_unavailable', 'Open Happier Home to save a Design copy.');
        let contents: Parameters<typeof createDesignWork>[1];
        if ('draft' in input) {
            const media = input.media && await resolveDesignRepoActionMedia(input.media, chunk => readRepoAssetChunk(context, input.ref, chunk),
                id => closeRepoAssetTransfer(context, input.ref, id));
            contents = prepareDesignRepoDraftCopy({ ...input, media });
        } else {
            const { header, work, media, repoTokenModes } = await openWork(context, input.ref);
            contents = { title: input.title ?? header.title, work: designWorkWithEffectiveTokens(work, repoTokenModes), media };
        }
        const saved = await createDesignWork(context, contents);
        if (isPluginActionApprovalRequestCreated(saved)) return saved;
        return { ...saved, ref: { serverId, artifactId: saved.artifactId } };
    }, { invokingUi: true, changesAccount: true }),
    [ids.read]: {
        ...action(ids.read, { key: 'plugins.design.actions.work.read', fallback: 'Read Design work' }, z.strictObject({
            ref, revision: revision.optional(), repoSaveBasis: designRepoSaveBasis.optional(), includeAssets: DesignRepoAssetDemandSchema.optional(),
            assetChunk: DesignRepoAssetChunkRequestSchema.optional(),
            assetTransferClose: z.string().optional(),
            renderTarget: DesignReadRenderTargetSchema.optional(),
            reviewAlbum: z.literal(true).optional(),
        }), false, async (input, context): Promise<JsonValue> => {
            if (input.assetTransferClose) {
                if (input.ref.kind !== 'repo') fail('design_invalid_edit', 'Asset transfer is only supported for repository Works.');
                await closeRepoAssetTransfer(context, input.ref, input.assetTransferClose);
                return { closed: true };
            }
            if (input.assetChunk) {
                if (input.ref.kind !== 'repo') fail('design_invalid_edit', 'Asset chunk transfer is only supported for repository Works.');
                return readRepoAssetChunk(context, input.ref, input.assetChunk);
            }
            if (input.reviewAlbum && input.ref.kind !== 'repo') {
                const { artifact, work } = await openSelectedWork(context, input.ref, input.revision, { includeAssets: false });
                const photos = readDesignReviewAlbum(work);
                const question = artifact.header.reviewQuestion;
                return { artifactId: artifact.artifactId, revision: artifact.revision, album: photos ? {
                    photoCount: photos.length, ...(typeof question === 'string' ? { reviewQuestion: question } : {}),
                } : null };
            }
            const preferences = readDesignSettings(context);
            // The Work read may fail first. Keep its failure and let breakpoint resolution surface any preferences failure.
            void preferences.catch(() => undefined);
            if (input.ref.kind === 'repo') {
                if (input.revision) fail('design_invalid_edit', 'Repository Work history is available in Git.');
                const { breakpoints, alwaysIncludePersonalBreakpoints } = await preferences;
                const result = await executeRepoAction(context, ids.repoRead, input.ref.machineId, {
                    ref: input.ref, includeAssets: input.includeAssets ?? (input.repoSaveBasis ? 'scene' : false),
                    ...(input.repoSaveBasis ? { repoSaveBasis: input.repoSaveBasis, verifyAllObserved: true, requireSceneBasis: true } : {}),
                    ...(input.renderTarget ? { renderTarget: input.renderTarget } : {}),
                    workReadPreferences: {
                        ...(breakpoints ? { breakpoints } : {}),
                        ...(alwaysIncludePersonalBreakpoints ? { alwaysIncludePersonalBreakpoints } : {}),
                    },
                });
                return DesignRepoWorkReadResultSchema.parse(result);
            }
            if (input.repoSaveBasis) fail('design_invalid_edit', 'An exact repository revision needs a repository Design reference.');
            if (typeof input.includeAssets === 'object') fail('design_invalid_edit', 'Asset transfer is only supported for repository Works.');
            const basis = await openSelectedWork(context, input.ref, input.revision, { includeAssets: input.includeAssets === true });
            const { work } = basis;
            const { breakpoints, personalBreakpoints, sharedBreakpoints } = await readWorkBreakpoints(context, context.accountScope?.serverId ?? '', basis, preferences);
            const breakpointProjection = { breakpoints: [...breakpoints], personalBreakpoints: [...personalBreakpoints] };
            const mergedBreakpoints = [...new Set([...breakpoints, ...personalBreakpoints])];
            const { artifact } = basis;
            const details: ArtifactRevisionProvenanceV1 | undefined = artifact.provenance;
            const renderTarget = input.renderTarget && (() => {
                const frame = work.frames[input.renderTarget.frameId];
                if (!frame) fail('design_frame_not_found', 'The selected frame is unavailable.');
                const scene = resolveDesignRenderScene(work, { frameId: frame.frameId, frameRevision: frame.frameRevision }, breakpointProjection);
                if (!scene.ok) fail(scene.code, 'The selected frame cannot be rendered.');
                return { ref: input.ref, revision: input.revision ?? artifact.revision,
                    frameId: frame.frameId, frameRevision: frame.frameRevision, viewportId: scene.viewportId, modeId: scene.modeId };
            })();
            return { artifactId: artifact.artifactId, revision: input.revision ?? artifact.revision, header: artifact.header,
                ...(details?.projectKey ? { projectKey: details.projectKey } : {}), work,
                breakpoints: mergedBreakpoints, breakpointProjection, sharedBreakpoints, ...(renderTarget ? { renderTarget } : {}) };
        }, { invokingUi: true, settings: true, returnsContent: 'files',
            description: 'Start here to look at or change a Design. Pass ref { kind: "artifact", serverId, artifactId }. For an exact repository read, pass the repository ref and repoSaveBasis from the selected revision. Returns the revision and, in work.frames, each frame’s id, frameRevision and layers.' }),
        resultSchema: { type: 'object' } satisfies PluginJsonSchema,
    },
    [ids.update]: action(ids.update, { key: 'plugins.design.actions.work.update', fallback: 'Update Design work' }, z.strictObject({
        ...mutation, title: z.string().min(1).optional(), breakpoints: z.optional(z.nullable(DesignBreakpointsV1Schema)),
        parameters: DesignParametersV1Schema.optional(),
        // The Work's Project, written the way `work/create` writes it; null unlinks the Work from its Project.
        projectKey: z.optional(z.nullable(designId)), projectSourceId: z.optional(designId),
        reviewQuestion: z.string().optional(),
    }), true, async (input, context) => {
        const changesHeader = input.projectKey !== undefined || input.reviewQuestion !== undefined;
        if (input.ref.kind === 'repo' && input.reviewQuestion !== undefined) throw new PluginError({ code: 'design_invalid_edit' });
        if (input.ref.kind !== 'repo' && changesHeader
            && input.title === undefined && input.breakpoints === undefined && input.parameters === undefined) {
            const expected = requireArtifactMutationRevision(input);
            requireDesignArtifactHome(context, input.ref);
            const artifact = await getDesignArtifact(context, input.ref.artifactId, { purpose: 'edit' });
            if (!artifact) fail('design_content_unavailable', 'The Design Artifact could not be opened.');
            if (artifact.header.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) {
                fail('design_content_unavailable', 'The selected Artifact is not a Design Work.');
            }
            if (!pluginJsonValuesEqual(artifact.revision, expected)) conflict(expected, artifact.revision);
            const filing = designProjectFiling(input.projectKey, input.projectSourceId);
            const updated = context.services.actions.execute('artifact.update', {
                artifactId: artifact.artifactId, expectedRevision: expected,
                header: withDesignWorkReviewQuestion(artifact.header, input.reviewQuestion),
                ...(filing === undefined ? {} : { filing }),
            }, { signal: context.signal });
            return input.reviewQuestion === undefined ? updated : updated.then(completed);
        }
        const basis = await readMutation(context, input, { prepareSnapshotRewrite: true });
        const { breakpoints: previous, ...rest } = basis.work;
        const breakpoints = input.breakpoints === undefined ? previous : input.breakpoints;
        if ('repoSaveBasis' in basis && (input.projectKey !== undefined || input.projectSourceId !== undefined)) {
            fail('design_invalid_edit', 'Move the repository Design folder to change its Project.');
        }
        const placed = 'artifact' in basis && input.reviewQuestion !== undefined
            ? { ...basis, artifact: { ...basis.artifact, header: withDesignWorkReviewQuestion(basis.artifact.header, input.reviewQuestion) } }
            : basis;
        return saveWork(context, placed, { ...rest, ...(breakpoints ? { breakpoints } : {}),
            ...(input.parameters === undefined ? {} : { parameters: input.parameters }) }, input.title,
            undefined, designProjectFiling(input.projectKey, input.projectSourceId));
    }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref' }),
    [ids.templateApply]: action(ids.templateApply, { key: 'plugins.design.actions.template.apply', fallback: 'Apply Design template' }, DesignParameterBatchInputSchema.extend({
        ref, revision: revision.optional(), repoSaveBasis: designRepoSaveBasis.optional(), title: z.string().min(1).optional(),
        confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional(),
        projectKey: z.optional(designId), projectSourceId: z.optional(designId),
    }), true, async ({ ref, revision, repoSaveBasis, confirmUnsupportedMarkup, title, projectKey, projectSourceId, ...batch }, context): Promise<JsonValue> => {
        const inPlace = ref.kind === 'repo' && designParameterBatchUpdatesWork(batch);
        const copyTitle = inPlace ? undefined : title ?? fail('design_invalid_edit', 'The design could not be created.');
        if (ref.kind === 'repo' && copyTitle !== undefined) {
            const workReadPreferences = batch.viewportId === undefined ? undefined : await readDesignSettings(context);
            return DesignRepoBulkCreatedSchema.parse(await executeRepoAction(context, ids.repoCreate, ref.machineId, {
                ref, repoSaveBasis: requireRepoMutationBasis({ ref, repoSaveBasis, expectedRevision: revision }),
                bulk: batch, title: copyTitle,
                ...(workReadPreferences ? { workReadPreferences: {
                    ...(workReadPreferences.breakpoints ? { breakpoints: workReadPreferences.breakpoints } : {}),
                    ...(workReadPreferences.alwaysIncludePersonalBreakpoints ? { alwaysIncludePersonalBreakpoints: true } : {}),
                } } : {}),
            }));
        }
        const basis = ref.kind === 'repo' ? await readMutation(context, { ref, repoSaveBasis, confirmUnsupportedMarkup, expectedRevision: revision }, { includeAssetMimes: true, linkedTokens: true })
            : revision ? await openDesignWorkRevision(context, ref, revision) : await openWork(context, ref);
        const { work, media } = basis;
        // Existing checkout assets are validated by the manifest and saved against the caller's file hashes.
        const existingAssets = 'assetMimes' in basis && basis.assetMimes
            ? new Map(Object.entries(basis.assetMimes).map(([id, mime]) => [id, { mime }] as const)) : undefined;
        const viewports = batch.viewportId !== undefined && !work.viewports.some(viewport => viewport.id === batch.viewportId)
            ? designViewports(work, await readWorkBreakpoints(context, context.accountScope?.serverId ?? '', basis))
            : undefined;
        const fill = (source: DesignWorkV1) => applyDesignParameters(source, media, batch, existingAssets, viewports, { inPlace });
        if ('expectedRepoSaveBasis' in basis) {
            const result = editDesignWithLinkedTokens(work, basis.repoTokenModes, effective => fill(effective)[0]!);
            const saved = await save(context, basis, result.work, title, result.media);
            const history = deriveObservedDesignLayerUndoSteps({ ...work, parameters: saved.work.parameters }, saved.work);
            if (history && !pluginJsonValuesEqual(work.parameters, saved.work.parameters)) {
                const inverse: DesignLayerEditV1 = { op: 'set_parameters', parameters: work.parameters ?? [] };
                const first = history[0];
                if (first) first.inverse.push(inverse);
                else {
                    const { frameId } = result.frames[0]!;
                    history.push({ frameId, frameRevision: saved.work.frames[frameId]!.frameRevision,
                        inverse: [inverse], allowLocked: false });
                }
            }
            return { ...saved, ...(history?.length ? { history: { frames: history }, historyBefore: checkoutHistoryBefore(basis) } : {}), works: [{ ref: basis.ref, title: title ?? basis.title, frames: result.frames.map(frame => ({ ...frame,
                frameRevision: saved.frameRevisions[frame.frameId] ?? frame.frameRevision })) }] };
        }
        const results = fill(work);
        const workTitle = copyTitle!;
        const { serverId } = context.accountScope ?? {};
        if (!serverId) fail('design_content_unavailable', 'Open Happier Home to save a Design copy.');
        const source: ArtifactRevisionProvenanceV1 | undefined = basis.artifact.provenance;
        const project = !projectSourceId && source?.projectSourceId && projectKey === source.projectKey
            ? await readDesignCopyProject(context, serverId, basis.artifact) : { projectKey, projectSourceId };
        const create = (result: typeof results[number], title: string) =>
            createDesignWork(context, { title, ...project, work: result.work, media: result.media });
        const pin = (saved: ReturnType<typeof completed<Awaited<ReturnType<typeof createDesignWork>>>>) =>
            ({ ref: { serverId, artifactId: saved.artifactId }, revision: saved.revision });
        if (batch.output === 'per-row') return createDesignBulkRows(results, workTitle, async (result, title) => ({
            pin: pin(completed(await create(result, title))), frames: result.frames,
        }));
        const result = results[0]!;
        const saved = await create(result, workTitle);
        if (isPluginActionApprovalRequestCreated(saved)) return saved;
        return { works: [{ ...pin(saved), title: workTitle, frames: result.frames }] };
    }, { invokingUi: true }),
    [ids.duplicate]: action(ids.duplicate, { key: 'plugins.design.actions.work.duplicate', fallback: 'Duplicate Design work' }, z.union([
        z.strictObject({ ...duplicateSource, destination: z.literal('personal') }),
        z.strictObject({ ...duplicateSource, owner: artifactOwner }),
    ]), true, async (input, context) => {
        const { ref, title, revision } = input;
        const owner = 'owner' in input ? input.owner : undefined;
        const { artifact, bytes } = await openDesignArtifactRef(context, ref, revision);
        if (artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
            const { system, media } = openDesignSystemSnapshot(artifact.body, bytes);
            return createDesignSnapshotArtifact(context, { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title }, JSON.stringify(replaceDesignSystem(undefined, system, 1)), media, undefined, owner);
        }
        const { work, media } = decodeDesignWorkContent(artifact, bytes);
        if ('destination' in input || owner) return createDesignWork(context, { title, work, media, owner });
        return createDesignWork(context, { title, work, media, ...await readDesignCopyProject(context, ref.serverId, artifact) });
    }, { invokingUi: true }),
    [ids.pages]: action(ids.pages, { key: 'plugins.design.actions.pages.update', fallback: 'Update Design pages' }, z.strictObject({
        ...mutation, ...designWorkPages,
    }), true, async ({ roots, nodes, ...input }, context) => {
        const pages = { roots, nodes };
        if (input.ref.kind === 'repo') {
            const repoSaveBasis = requireRepoMutationBasis(input);
            return DesignRepoPagesResultSchema.parse(await executeRepoAction(context, ids.repoSave, input.ref.machineId, {
                ref: input.ref, repoSaveBasis, pages,
                ...(input.confirmUnsupportedMarkup ? { confirmUnsupportedMarkup: input.confirmUnsupportedMarkup } : {}),
            }));
        }
        const basis = await readMutation(context, input, { prepareSnapshotRewrite: true });
        return saveWork(context, basis, setDesignWorkPages(basis.work, pages));
    }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref' }),
    [ids.frame]: action(ids.frame, { key: 'plugins.design.actions.frame.put', fallback: 'Put Design frame' }, z.union([
        putDesignFrameInput,
        putDesignFrameWithFontSourceInput,
        putDesignPictureFramesInput,
        // Insert another Work as a template: its frames are copied with the media, tokens and fields they use.
        z.strictObject({
            ...mutation, fromWork: z.strictObject({ ref, revision: revision.optional(), frameIds: z.array(designId).min(1).optional() }),
            parentId: z.union([designId, z.null()]).optional(),
        }),
    ]), true, async (input, context) => {
        if ('fromPictures' in input) return writeDesignPictureFrames(input, context);
        if (!('fromWork' in input)) return writeDesignFrame(input, context);
        const basis = await readMutation(context, input, { verifyAllObserved: true });
        const source = await openSelectedWork(context, input.fromWork.ref, input.fromWork.revision);
        const insert = prepareDesignFrameCopy({
            ...source, work: designWorkWithEffectiveTokens(source.work, linkedTokenModes(source)),
        }, { frameIds: input.fromWork.frameIds, parentId: input.parentId, frameRevision: nextWorkRevision(basis) });
        const viewports = insert.hasFixedViewport ? await inheritedViewportsBeforeFixedFrame(context, basis) : basis.work.viewports;
        const copied = editDesignWithLinkedTokens({ ...basis.work, viewports }, linkedTokenModes(basis), insert.copyTo);
        return { ...await save(context, basis, copied.work, undefined, copied.media), frameIds: copied.frameIds,
            ...('repoSaveBasis' in basis && copied.media ? { includesCopiedMedia: true } : {}) };
    }, { invokingUi: true, editsRefArtifact: true, settings: true, checkoutDestination: 'ref' }),
    [ids.layout]: action(ids.layout, { key: 'plugins.design.actions.layout.update', fallback: 'Update frame layout' }, z.strictObject({
        ...frameMutation, styles: z.record(z.string(), z.union([z.string(), z.null()])),
    }), true, (input, context) => mutateFrame(context, input, [{ op: 'set_frame_styles', styles: input.styles }]),
        { invokingUi: true, editsRefArtifact: true, settings: true, checkoutDestination: 'ref' }),
    [ids.viewports]: action(ids.viewports, { key: 'plugins.design.actions.viewports.update', fallback: 'Update Design viewports' }, z.strictObject({
        ...mutation, viewports: z.array(DesignViewportV1Schema),
    }), true, async (input, context) => {
        const basis = await readMutation(context, input, { prepareSnapshotRewrite: true });
        return saveWork(context, basis, setDesignWorkViewports(basis.work, input.viewports, nextWorkRevision(basis)));
    }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref' }),
    [ids.modes]: action(ids.modes, { key: 'plugins.design.actions.modes.update', fallback: 'Update Design modes' }, z.strictObject({
        ...mutation, themeModes: DesignTokenModesV1Schema,
    }), true, async (input, context) => {
        const basis = await readMutation(context, input, { prepareSnapshotRewrite: true, verifyAllObserved: true });
        return saveWork(context, basis, editDesignWithLinkedTokens(basis.work, linkedTokenModes(basis), work => {
            const previous = new Map(work.themeModes.map(mode => [mode.id, mode]));
            const changed = new Set(input.themeModes.filter(mode => !pluginJsonValuesEqual(mode, previous.get(mode.id))).map(mode => mode.id));
            return { work: { ...advanceDesignFrameRevisions(work, nextWorkRevision(basis),
                frame => frame.modeId !== undefined && changed.has(frame.modeId)), themeModes: input.themeModes } };
        }).work);
    }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref' }),
    [ids.layers]: action(ids.layers, { key: 'plugins.design.actions.layers.read', fallback: 'Read frame layers' }, z.strictObject(frameAddress), false, async (input, context) => {
        const basis = await openWork(context, input.ref, { includeAssets: false });
        return { ...readSourceBasis(basis), frame: readDesignFrame(basis.work, input.frameId) };
    }, { invokingUi: true, returnsContent: 'files' }),
    [ids.find]: action(ids.find, { key: 'plugins.design.actions.layers.find', fallback: 'Find frame layers' }, z.strictObject({
        ...frameAddress, selector: z.string().min(1),
    }), false, async (input, context) => {
        const basis = await openWork(context, input.ref, { includeAssets: false });
        const frame = readDesignFrame(basis.work, input.frameId);
        let layerIds: string[];
        try { layerIds = findDesignLayers(frame.layerTree, input.selector); }
        catch { fail('design_invalid_edit', 'The layer selector is invalid or unsupported.'); }
        return { layerIds, ...readSourceBasis(basis), frameRevision: frame.frameRevision };
    }, { invokingUi: true }),
    [ids.edit]: action(ids.edit, { key: 'plugins.design.actions.layers.edit', fallback: 'Edit frame layers' }, z.union([
        z.strictObject({
            ...frameMutation, mutationId: designId, operations: DesignLayerEditBatchV1Schema, allowLocked: z.boolean().optional(),
            image: DesignUploadedImageV1Schema.optional(),
        }),
        z.strictObject({
            ...frameMutation, ref: DesignRepoRefSchema, mutationId: designId, operations: DesignLayerEditBatchV1Schema,
            allowLocked: z.boolean().optional(), source: DesignPickedFileSourceV1Schema, pickedImage: DesignPickedImageV1Schema,
        }),
        z.strictObject({ ...artifactMutation, ...layerEditGroup }),
        z.strictObject({ ...mutation, ref: DesignRepoRefSchema, ...layerEditGroup }),
    ]), true, async (input, context) => {
        if ('edits' in input) {
            const linkedTokens = input.edits.some(({ operations }) => operations.some(designLayerEditUsesMode));
            const basis = await readMutation(context, input, {
                prepareSnapshotRewrite: true, ...(linkedTokens ? { linkedTokens: true } : {}),
            });
            let work = basis.work;
            const writeRevision = nextWorkRevision(basis);
            const inverses: { frameId: string; inverse: DesignLayerEditV1[] }[] = [];
            for (const { frameId, operations, allowLocked } of input.edits) {
                const next = editLinkedDesignLayers(work, linkedTokenModes(basis), frameId, operations, writeRevision, { allowLocked });
                work = next.work;
                inverses.push({ frameId, inverse: next.inverse });
            }
            context.signal.throwIfAborted();
            const steps = inverses.reverse();
            const receipt = (savedWork: DesignWorkV1) => ({
                mutationId: input.mutationId, verdict: 'committed' as const,
                frames: steps.map(step => ({ ...step, frameRevision: readDesignFrame(savedWork, step.frameId).frameRevision })),
            });
            if ('expectedRepoSaveBasis' in basis) {
                const saveBasis = input.edits.some(({ operations }) => operations.some(designLayerEditRemovesToken))
                    ? { ...basis, preserveTokenBindings: true as const } : basis;
                const saved = await save(context, saveBasis, work);
                return { ...saved, ...receipt(saved.work), historyBefore: checkoutHistoryBefore(basis) };
            }
            const saved = await save(context, basis, work);
            const distinctFrames = new Set(input.edits.map(edit => edit.frameId));
            const designChecks = await checksAfterEdit({ ref: input.ref, revision: saved.revision }, work, [...distinctFrames],
                () => readWorkBreakpoints(context, context.accountScope?.serverId ?? '', { artifact: basis.artifact, work }));
            return { ...saved, ...receipt(work), designChecks };
        }
        const saved = await mutateFrame(context, input, input.operations, input.allowLocked, 'image' in input ? input.image : undefined,
            'source' in input ? { source: input.source, pickedImage: input.pickedImage } : undefined);
        if (isPluginActionApprovalRequestCreated(saved)) return saved;
        return { ...saved, mutationId: input.mutationId, verdict: 'committed' };
    }, { invokingUi: true, editsRefArtifact: true, settings: true, checkoutDestination: 'ref',
        description: 'Add to or change what a frame shows. Read the Design work first for its revision and frame ids. '
            + 'To add elements: { ref, expectedRevision, mutationId, edits: [{ frameId, operations: [{ op: "insert_html", parentId: null, html: "<h1 style=\\"font-size: 48px\\">Title</h1>" }] }] }. '
            + 'A null parentId is the top level of the frame, and mutationId is any new id. '
            + 'To change an element that is already there, use its layer id instead of adding another: { op: "set_text", nodeId, text } on its text node, '
            + '{ op: "set_styles", nodeId, styles: { color: "#8b0000" } } or { op: "delete", nodeId }. '
            + 'Before changing a picture binding in a repository Work, get its repoSaveBasis with work/read and includeAssets: "scene". '
            + 'To undo a saved edit, use turn/restore with the bodyVersion from before it.',
        confirmationFields: [{ path: 'ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }] }),
    [ids.selection]: action(ids.selection, { key: 'plugins.design.actions.selection.read', fallback: 'Read selected layers' }, z.strictObject({
        ...frameAddress, layerIds: z.array(designId),
    }), false, async (input, context) => {
        const basis = await openWork(context, input.ref, { includeAssets: false });
        const frame = readDesignFrame(basis.work, input.frameId);
        return { ...readSourceBasis(basis), frameRevision: frame.frameRevision,
            layers: input.layerIds.flatMap(id => frame.layerTree.nodes[id] ? [{ id, layer: frame.layerTree.nodes[id]! }] : []) };
    }, { invokingUi: true, returnsContent: 'files' }),
    [ids.tokens]: action(ids.tokens, { key: 'plugins.design.actions.tokens.read', fallback: 'Read Design tokens' }, z.strictObject({ ref }), false, async (input, context) => {
        const source = await openDesignExportSource(context, input.ref);
        const modes = source.kind === 'system' ? source.system.tokenModes : source.tokenModes;
        return { modes, css: projectDesignTokensCss(modes) };
    }, { invokingUi: true, returnsContent: 'files' }),
    [ids.setTokens]: action(ids.setTokens, { key: 'plugins.design.actions.tokens.set', fallback: 'Set Design tokens' }, z.strictObject({
        ...mutation, modeId: designId, tokens: DesignTokensV1Schema,
    }), true, async (input, context) => {
        if (input.ref.kind === 'repo') {
            const basis = await readMutation(context, { ...input, ref: input.ref }, { includeAssets: false, verifyAllObserved: true });
            return save(context, basis, editDesignWithLinkedTokens(basis.work, basis.repoTokenModes, work => ({
                work: setDesignWorkModeTokens(work, input.modeId, input.tokens, nextWorkRevision(basis)),
            })).work);
        }
        if (!input.expectedRevision || input.repoSaveBasis) fail('design_invalid_edit', 'Read the Artifact to get its revision.');
        const { artifact, bytes } = await openDesignArtifactRef(context, input.ref, undefined, 'edit');
        if (!pluginJsonValuesEqual(artifact.revision, input.expectedRevision)) conflict(input.expectedRevision, artifact.revision);
        if (artifact.header.kind === DESIGN_SYSTEM_ARTIFACT_KIND_V1) {
            const { system, media } = openDesignSystemSnapshot(artifact.body, bytes, { prepareSnapshotRewrite: true });
            if (!system.tokenModes.some(mode => mode.id === input.modeId)) fail('design_invalid_edit', 'The selected Design mode is missing.');
            const tokenModes = system.tokenModes.map(mode => mode.id === input.modeId ? { ...mode, tokens: input.tokens } : mode);
            const snapshot = JSON.stringify({ ...system, tokenModes });
            if (media?.rewriteSnapshot) return saveDesignPackageContent(context, artifact, media.rewriteSnapshot(snapshot));
            return saveDesignSnapshotContent(context, artifact, snapshot);
        }
        const basis = decodeDesignWorkContent(artifact, bytes, { prepareSnapshotRewrite: true });
        return saveWork(context, basis, setDesignWorkModeTokens(basis.work, input.modeId, input.tokens, artifact.revision.bodyVersion + 1));
    }, { invokingUi: true, editsRefArtifact: true, checkoutDestination: 'ref' }),
    [ids.code]: action(ids.code, { key: 'plugins.design.actions.code.read', fallback: 'Read Design code' }, z.union([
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
    }, { invokingUi: true, settings: true, returnsContent: 'files' }),
    [ids.settings]: action(ids.settings, { key: 'plugins.design.actions.settings.read', fallback: 'Read Design preferences' }, z.strictObject({}), false,
        async (_, context) => ({ preferences: await readDesignSettings(context) }), { invokingUi: true, settings: true }),
    [ids.updateSettings]: action(ids.updateSettings, { key: 'plugins.design.actions.settings.update', fallback: 'Save Design preferences' }, z.strictObject({
        breakpoints: z.optional(z.nullable(DesignBreakpointsV1Schema)), alwaysIncludePersonalBreakpoints: z.boolean().optional(),
        redesignSessionId: DesignPreferencesSchema.shape.redesignSessionId.unwrap().nullable().optional(),
    }), true, async (input, context) => storage(context).transaction(async tx => {
        const entry = await tx.get(settingsKey, { signal: context.signal });
        const current = DesignPreferencesSchema.parse(entry && !('deleted' in entry) ? entry.value : {});
        const breakpoints = input.breakpoints === undefined ? current.breakpoints : input.breakpoints;
        const include = input.alwaysIncludePersonalBreakpoints ?? current.alwaysIncludePersonalBreakpoints;
        const redesignSessionId = input.redesignSessionId === undefined ? current.redesignSessionId : input.redesignSessionId;
        const preferences = { ...(breakpoints ? { breakpoints } : {}),
            ...(include === undefined ? {} : { alwaysIncludePersonalBreakpoints: include }),
            ...(redesignSessionId ? { redesignSessionId } : {}) };
        if (!pluginJsonValuesEqual(current, preferences)) {
            await tx.set(settingsKey, preferences, { expectedVersion: entry?.version ?? 'absent', signal: context.signal });
        }
        return { preferences };
    }, { signal: context.signal }), { invokingUi: true, settings: true, changesAccount: true }),
    [ids.restore]: action(ids.restore, { key: 'plugins.design.actions.turn.restore', fallback: 'Restore Design version' }, z.union([
        z.strictObject({ ...artifactMutation, bodyVersion: positive }),
        z.strictObject({ ...artifactMutation, store: z.strictObject(storeDesign) }),
        z.strictObject({ ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema, draft: DesignWorkV1Schema,
            media: DesignRepoActionMediaSchema.optional(), confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional() }),
    ]), true, async (input, context) => {
        if ('draft' in input) {
            const basis = await readMutation(context, input);
            for (const [id, frame] of Object.entries(input.draft.frames)) {
                const current = basis.work.frames[id];
                if (current) assertDesignFrameWritePreservesLocks(current, frame);
            }
            const media = input.media && decodeDesignRepoActionMedia(input.media);
            return save(context, { ...basis, preserveTokenBindings: true }, input.draft, undefined, media);
        }
        if ('store' in input) {
            const { kind, source } = input.store;
            const { artifact, bytes: currentBytes } = await openDesignArtifactRef(context, input.ref, undefined, 'edit');
            if (!pluginJsonValuesEqual(artifact.revision, input.expectedRevision)) conflict(input.expectedRevision, artifact.revision);
            const lineage = RegistryCopyLineageV1Schema.safeParse(artifact.header.storeLineage);
            const artifactKind = kind === 'designTemplate' ? DESIGN_WORK_ARTIFACT_KIND_V1 : DESIGN_SYSTEM_ARTIFACT_KIND_V1;
            if (artifact.header.kind !== artifactKind || !lineage.success || lineage.data.source.sourceId !== source.sourceId
                || lineage.data.source.itemId !== source.itemId) fail('design_invalid_edit', 'Select a copy of this Store listing.');
            const result = completed(await context.services.actions.execute(REGISTRY_ITEMS_READ_ACTION_ID_V1, { kind, ...source }, { signal: context.signal }));
            const { media, content } = openPinnedStoreDesign(result, kind, source);
            const nextSnapshot = content.kind === DESIGN_WORK_ARTIFACT_KIND_V1
                ? JSON.stringify(restoreDesignWork(decodeDesignWorkContent(artifact, currentBytes, { includeAssets: false }).work,
                    content, artifact.revision.bodyVersion + 1))
                : JSON.stringify(replaceDesignSystem(decodeDesignSystemContent(artifact.body, currentBytes), content, artifact.revision.bodyVersion + 1));
            const body = designSnapshotBody(nextSnapshot, media);
            const saved = { ...artifact, header: { ...artifact.header,
                storeLineage: { source, baseContentHash: computeSha256HexDigest(body) },
            } };
            return typeof body === 'string' ? saveDesignSnapshotContent(context, saved, body) : saveDesignPackageContent(context, saved, body);
        }
        const previousPromise = openDesignArtifact(context, input.ref.artifactId, {
            bodyVersion: input.bodyVersion, headerVersion: input.expectedRevision.headerVersion,
        });
        void previousPromise.catch(() => undefined);
        const basis = await readMutation(context, input, { includeAssets: false });
        const previous = await previousPromise;
        const historical = decodeDesignWorkContent(previous.artifact, previous.bytes);
        const restored = restoreDesignWork(basis.work, historical.work, basis.artifact.revision.bodyVersion + 1);
        return saveWork(context, {
            ...basis, media: historical.media, restoredFromBodyVersion: previous.artifact.revision.bodyVersion,
        }, restored);
    }, {
        invokingUi: true, editsRefArtifact: true,
        description: 'Undo: puts a Design back exactly as it was in an earlier version. Pass { ref, expectedRevision, bodyVersion }: '
            + 'expectedRevision is the current revision, bodyVersion the version to go back to. '
            + 'An edit made on bodyVersion 9 is undone with bodyVersion 9.',
        confirmVerb: { key: 'plugins.design.text.restore', fallback: 'Restore' },
        confirmation: {
            title: { key: 'plugins.design.text.restoreDesignVersionQuestion', fallback: 'Restore Design version?' },
            body: { key: 'plugins.design.text.restoreTheSelectedSnapshotAsTheCurrent', fallback: 'Restore the selected snapshot as the current version.' },
            inputFields: [{ path: 'ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'bodyVersion', title: { key: 'plugins.design.text.revision', fallback: 'Version' } }],
            confirmLabel: { key: 'plugins.design.text.restore', fallback: 'Restore' },
            variant: {
                when: { op: 'eq', path: 'ref.kind', value: 'repo' },
                title: { key: 'plugins.design.text.restoreDesignVersionQuestion', fallback: 'Restore Design version?' },
                confirmLabel: { key: 'plugins.design.text.restore', fallback: 'Restore' },
                inputFields: [{ path: 'ref.path', title: repoApprovalPath }],
            },
        },
    }),
};
