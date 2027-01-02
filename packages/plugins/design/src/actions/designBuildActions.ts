import { z } from 'zod';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { DesignBuildChangeV1Schema, DesignBuildDecisionsV1Schema, DesignBuildRepairV1Schema, type DesignBuildFailedLookV1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/plugin-sdk/resources';
import { decodeBase64, encodeBase64, pluginJsonValuesEqual, projectNativeJsonValueForTransport, readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction } from './designActions.js';
import { designSessionImageAccess } from './designSourceActions.js';
import { DESIGN_BUILD_SAVE_REQUIRES_PERSON, invalidDesignBuildInput, invalidDesignBuildSchema } from '../artifacts/designBuildInputFailure.js';
import { isRasterImage } from '../artifacts/designMediaImport.js';
import { designId } from '../artifacts/designMarkup.js';
import { readBuildObservationDispositions, readBuildRepairs, readBuildRightSince, retryDesignBuildDecisionConflict, savedDesignBuildOrigin, setBuildFollowup, setBuildObservationDecision,
    type BuildDecisionBasis, type DesignBuildDisposition, type LaterBuildDecisionBasis } from '../artifacts/designBuildDecisionsV1.js';
import { DesignBuildAddressV1Schema, DesignBuildManifestV1Schema, DesignBuildNumberAddressV1Schema,
    DesignBuildPickedSaveInputV1Schema, DesignBuildSaveInputV1Schema, DesignBuildSaveResultV1Schema, hasDesignBuildPicturePair, type DesignBuildManifestV1 } from '../artifacts/designBuildManifestV1.js';

const inlineScreenshot = z.object({ pngBase64: z.string(), width: z.int().positive(), height: z.int().positive() });

const sourceInputSchema = z.strictObject({ sourceSessionId: z.string().min(1), sourceInputId: z.string().min(1) });
export type DesignBuildChangeSource = z.output<typeof sourceInputSchema>;

const listInput = DesignBuildAddressV1Schema.extend({ projection: z.literal('newest').optional() });

const readInput = DesignBuildNumberAddressV1Schema.extend({
    projection: z.enum(['manifest', 'failedLook']).optional(),
    sourceInput: sourceInputSchema.optional(),
    picture: z.strictObject({
        viewId: designId,
        kind: z.enum(['reference', 'built']),
        // Older open pages send a reference. Accept it for compatibility and discard it before lookup.
        reference: z.object(ArtifactBlobReferenceV1Schema.shape).optional(),
    }).transform(({ viewId, kind }) => ({ viewId, kind })).optional(),
});

const acceptInput = z.union([
    DesignBuildNumberAddressV1Schema.extend({ observationId: designId, accepted: z.boolean().default(true) }),
    DesignBuildNumberAddressV1Schema.extend({ update: DesignBuildRepairV1Schema, remove: z.boolean().default(false) }),
    DesignBuildNumberAddressV1Schema.extend({
        update: z.strictObject({ ...DesignBuildChangeV1Schema.shape, at: z.optional(DesignBuildChangeV1Schema.shape.at) }),
    }),
]);

function fail(code: string, message?: string): never { throw new PluginError({ code, ...(message === undefined ? {} : { message }) }); }

type BuildHost = NonNullable<PluginAccountActionContext['services']['designBuilds']>;

function buildHost(context: PluginAccountActionContext): BuildHost {
    if (!context.services.designBuilds) fail('artifact_content_unavailable');
    return context.services.designBuilds;
}

async function readNewestBuildNumber(host: BuildHost, design: Parameters<BuildHost['list']>[0]) {
    if (host.newestNumber) return host.newestNumber(design);
    return (await host.list(design))[0]?.number;
}

function readManifest(value: unknown) {
    const manifest = DesignBuildManifestV1Schema.safeParse(value);
    return manifest.success ? manifest.data : fail('artifact_content_unavailable');
}

type PickedSave = z.infer<typeof DesignBuildPickedSaveInputV1Schema>;

function openPickedImage({ data, ...image }: PickedSave['pickedPicture'], failure: string) {
    if (readPaddedBase64DecodedLength(data) === null) return fail(failure);
    const bytes = decodeBase64(data);
    if (!isRasterImage(image.mime, bytes)) return fail(failure);
    return { ...image, bytes };
}

type PickedImage = ReturnType<typeof openPickedImage>;
type SavedBuildView = DesignBuildManifestV1['views'][number];
type PickedBuildView = Omit<SavedBuildView, 'reference'> & { reference?: SavedBuildView['reference'] | PickedImage };

async function openPickedReference(host: BuildHost, input: PickedSave): Promise<{
    selection: DesignBuildManifestV1['selection'];
    views: readonly PickedBuildView[];
    observations?: DesignBuildManifestV1['observations'];
    sessionId?: string;
}> {
    const { reference } = input;
    if (reference.kind === 'rendered') {
        return {
            selection: reference.selection,
            views: reference.views.map(({ reference: picture, ...view }) => ({
                ...view, reference: openPickedImage(picture, 'artifact_design_build_reference_unavailable'),
            })),
        };
    }
    const opened = await host.read(input.designArtifactRef, reference.number);
    const manifest = readManifest(opened.manifest);
    return {
        selection: manifest.selection, views: manifest.views, observations: manifest.observations,
        sessionId: savedDesignBuildOrigin(manifest),
    };
}

async function savePickedBuild(input: PickedSave, context: PluginAccountActionContext) {
    const host = buildHost(context);
    const save = host.savePicked;
    if (!save) return fail('artifact_content_unavailable');
    const picture = openPickedImage(input.pickedPicture, 'artifact_design_build_picture_unusable');
    const { viewId } = input.reference;
    const exact = await openPickedReference(host, input);
    const chosen = exact.views.find(view => view.id === viewId);
    if (!chosen?.reference || new Set(exact.views.map(view => view.id)).size !== exact.views.length) {
        return fail('artifact_design_build_reference_unavailable');
    }
    const measuredViewport = chosen.built?.measuredViewport ?? {
        width: chosen.reference.width, height: chosen.reference.height,
    };
    const { observations, sessionId } = exact;
    const images = exact.views.flatMap(({ id, reference, built }) => [
        ...(reference ? [reference] : []),
        ...(id === viewId ? [picture] : built ? [built] : []),
    ]);
    return save({
        design: input.designArtifactRef,
        requestId: input.requestId,
        images,
        manifest(author, pictures) {
            let at = 0;
            return DesignBuildManifestV1Schema.parse({
                v: 1, design: input.designArtifactRef, author, pictureBy: 'person', selection: exact.selection,
                ...(observations?.length ? { observations } : {}),
                ...(sessionId === undefined ? {} : { sessionId }),
                views: exact.views.map(({ id, missing, reference, built, ...view }) => {
                    const keptReference = reference ? pictures[at++] : undefined;
                    if (id !== viewId) return {
                        id, ...view, reference: keptReference, ...(missing ? { missing } : {}),
                        ...(built ? { built: { ...built, ...pictures[at++] } } : {}),
                    };
                    return { id, ...view, reference: keptReference, built: { ...pictures[at++], measuredViewport } };
                }),
            });
        },
    });
}

async function saveDesignBuild(input: z.infer<typeof DesignBuildSaveInputV1Schema>, context: PluginAccountActionContext): Promise<z.output<typeof DesignBuildSaveResultV1Schema>> {
    const { requestId, designArtifactRef, sessionId, views, failedLook, selection, ...facts } = input;
    const viewIds = new Set<string>();
    views.forEach((view, index) => {
        const path = `views[${index}]`;
        if (viewIds.has(view.id)) invalidDesignBuildInput(`${path}.id`, 'Each view must have a unique ID');
        viewIds.add(view.id);
        if (!view.reference && !view.missing?.reference) {
            invalidDesignBuildInput(`${path}.reference`, 'Provide a reference picture or declare it missing');
        }
        if (!view.built && !view.missing?.built) {
            invalidDesignBuildInput(`${path}.built`, 'Provide a built picture or declare it missing');
        }
    });
    const observationIds = new Set<string>();
    const observationNumbers = new Set<number>();
    facts.observations?.forEach(({ id, number, viewId, also }, index) => {
        const path = `observations[${index}]`;
        if (!viewIds.has(viewId)) invalidDesignBuildInput(`${path}.viewId`, 'Identify a view in views');
        also?.forEach((other, related) => {
            if (!viewIds.has(other.viewId)) invalidDesignBuildInput(`${path}.also[${related}].viewId`, 'Identify a view in views');
        });
        if (observationIds.has(id)) invalidDesignBuildInput(`${path}.id`, 'Each observation must have a unique ID');
        if (observationNumbers.has(number)) invalidDesignBuildInput(`${path}.number`, 'Each observation must have a unique number');
        observationIds.add(id);
        observationNumbers.add(number);
    });
    const canRender = context.services.designBuilds?.renderMissingReferences;
    const recoverReferences = canRender?.(selection.kind === 'repo' ? selection.ref.machineId : undefined) === true;
    const needsRender = (view: typeof views[number]) => recoverReferences && !view.reference && !!view.built;
    const unknownView = failedLook?.viewIds.findIndex(id => !viewIds.has(id)) ?? -1;
    if (unknownView !== -1) invalidDesignBuildInput(`failedLook.viewIds[${unknownView}]`, 'Identify a view in views');
    const recordFailedLook = async (number: number, failed: NonNullable<typeof failedLook>, candidates: typeof views) => {
        const failedIds = new Set(failed.viewIds);
        const targets = {
            selection: projectNativeJsonValueForTransport(selection),
            views: candidates.filter(({ id }) => !failedIds.size || failedIds.has(id))
                .map(({ id, frameId, viewportId, modeId, state }) => ({
                    id, frameId, viewportId, modeId, ...(state === undefined ? {} : { state }),
                })),
        };
        await writeDesignBuildDecision({
            designArtifactRef, number,
            update: { ...failed, kind: 'failedLook', sessionId, at: Date.now(), ...(targets.views.length ? { targets } : {}) },
        }, context);
    };
    const hasCompletePair = hasDesignBuildPicturePair(views);
    if (!hasCompletePair && !views.some(needsRender)) {
        if (failedLook) {
            const number = await readNewestBuildNumber(buildHost(context), designArtifactRef);
            if (number !== undefined) await recordFailedLook(number, failedLook, views);
            return { ...(number === undefined ? {} : { number }), failedLook };
        }
        const renderedViews = views.filter(view => view.built);
        if (renderedViews.length && canRender) fail('artifact_design_build_reference_elsewhere');
        if (renderedViews.length && selection.kind === 'repo') {
            if (renderedViews.some(({ frameId }) => !Object.hasOwn(selection.frameRevisions ?? {}, frameId))) {
                invalidDesignBuildInput('selection.frameRevisions', 'Pin each frame whose reference picture is missing');
            }
            throw new PluginError({ code: DESIGN_BUILD_SAVE_REQUIRES_PERSON, effectAttempted: false, retryable: false,
                message: 'A person must press Save in the Session. Do not retry this Action.' });
        }
        invalidDesignBuildInput('views', 'Provide a reference and built picture for the same view');
    }
    const { frameRevisions, ...originalSelection } = selection;
    const savedSelection = originalSelection.kind === 'mix'
        ? { kind: 'mix' as const, work: originalSelection.work } : originalSelection;
    const host = buildHost(context);
    const save = host.save;
    if (!save) return fail('artifact_content_unavailable');
    const picturesToSave = views.flatMap(view => [
        ...(view.reference ? [{ image: view.reference, referenceView: view }] : []),
        ...(view.built ? [{ image: view.built, referenceView: undefined }] : []),
    ]);
    type RenderReference = NonNullable<Parameters<typeof save>[0]['renderReferences']>[number];
    const renderReferences: RenderReference[] = [];
    const referenceSlots = new Map<string, number>();
    let index = 0;
    for (const view of views) {
        if (needsRender(view)) {
            const { frameId, viewportId, modeId } = view;
            referenceSlots.set(view.id, index);
            renderReferences.push({
                index,
                screenshotInput(): JsonValue {
                    const frameRevision = selection.kind === 'mix' ? selection.work.frames[frameId]?.frameRevision
                        : Object.hasOwn(frameRevisions ?? {}, frameId) ? frameRevisions?.[frameId] : undefined;
                    if (!frameRevision) return fail('stale_renderer');
                    const target = { frameId, frameRevision, viewportId, modeId };
                    if (selection.kind === 'repo') return { ...target, ref: selection.ref, repoSaveBasis: selection.revision };
                    if (!selection.revision) return fail('stale_renderer');
                    const { serverId, artifactId } = designArtifactRef;
                    return { ...target, ref: { serverId, artifactId }, revision: selection.revision,
                        ...(selection.kind === 'mix' ? { draftScene: selection.work } : {}) };
                },
                openScreenshot(result) {
                    const parsed = inlineScreenshot.safeParse(result);
                    if (!parsed.success) return fail('invalid_render_response');
                    const { pngBase64, width, height } = parsed.data;
                    return openPickedImage({ data: pngBase64, width, height, mime: 'image/png' }, 'invalid_render_response');
                },
            });
            index++;
        }
        index += Number(!!view.reference) + Number(!!view.built);
    }
    type ReferenceFailures = Awaited<ReturnType<typeof save>>['referenceFailures'];
    const indexFailures = (failures: ReferenceFailures) => new Map(failures?.map(failure => [failure.index, failure]));
    const { referenceFailures, alreadySaved, ...saved } = await save({
        design: designArtifactRef, requestId, sessionId, images: picturesToSave.map(({ image }) => image),
        ...(renderReferences.length ? { renderReferences, ...(hasCompletePair ? { hasCompletePair: true } : {}) } : {}),
        ...(canRender ? { sizeNames: [...new Set(views.flatMap(({ label }) => label === undefined ? [] : [label]))] } : {}),
        reusableReferences(value) {
            const prior = DesignBuildManifestV1Schema.safeParse(value);
            if (!prior.success || !pluginJsonValuesEqual(prior.data.selection, savedSelection)) return [];
            const priorById = new Map(prior.data.views.map(view => [view.id, view]));
            return picturesToSave.map(({ referenceView }) => {
                if (!referenceView) return undefined;
                const view = priorById.get(referenceView.id);
                return view && view.frameId === referenceView.frameId && view.viewportId === referenceView.viewportId
                    && view.modeId === referenceView.modeId && view.state === referenceView.state ? view.reference : undefined;
            });
        },
        manifest(author, pictures, referenceFailures) {
            const failedBySlot = indexFailures(referenceFailures);
            let at = 0;
            return DesignBuildManifestV1Schema.parse({
                v: 1, design: designArtifactRef, author, sessionId, selection: savedSelection, ...facts,
                views: views.map(({ reference, built, capture, wholePage, seen, measuredViewport, ...view }) => {
                    const slot = referenceSlots.get(view.id);
                    const failure = slot === undefined ? undefined : failedBySlot.get(slot);
                    const hasReference = reference || (slot !== undefined && !failure);
                    return {
                        ...view,
                        ...(hasReference ? { reference: pictures[at++] } : {}),
                        ...(built ? { built: {
                            ...pictures[at++],
                            ...(capture === undefined ? {} : { capture }),
                            ...(wholePage === undefined ? {} : { wholePage }),
                            ...(seen === undefined ? {} : { seen }),
                            ...(measuredViewport === undefined ? {} : { measuredViewport }),
                        } } : {}),
                        ...(failure ? { missing: { ...view.missing, reference: failure.reason } } : {}),
                    };
                }),
            });
        },
    });
    if (alreadySaved) {
        const { failedLook } = await readDesignBuild({ designArtifactRef, number: saved.number, projection: 'failedLook' }, context);
        return failedLook ? { ...saved, failedLook: { title: failedLook.title, reason: failedLook.reason, viewIds: failedLook.viewIds } } : saved;
    }
    if (!failedLook && !referenceFailures?.length) return saved;
    const failedBySlot = indexFailures(referenceFailures);
    const failedIds = new Set(failedLook?.viewIds);
    const reasons = new Set<string>();
    const failedViews = views.filter(view => {
        const slot = referenceSlots.get(view.id);
        const failure = slot === undefined ? undefined : failedBySlot.get(slot);
        if (failure) {
            reasons.add(failure.reason);
            return true;
        }
        if (!failedLook || (failedIds.size && !failedIds.has(view.id)) || (view.built && (view.reference || slot !== undefined))) return false;
        reasons.add(failedLook.reason);
        return true;
    });
    const title = referenceFailures?.[0]?.title ?? failedLook?.title;
    if (!failedViews.length || title === undefined) return saved;
    const failure = { title, reason: [...reasons].join(' '), viewIds: failedViews.map(({ id }) => id) };
    try {
        await recordFailedLook(saved.number, failure, failedViews);
        return { ...saved, failedLook: failure };
    } catch {
        // Built is already saved. Return only the result that was kept.
        return saved;
    }
}

async function listDesignBuilds(
    { designArtifactRef, projection }: z.output<typeof listInput>, context: PluginAccountActionContext,
): Promise<JsonValue> {
    const host = buildHost(context);
    if (projection === 'newest') return { builds: [], newestBuildNumber: await readNewestBuildNumber(host, designArtifactRef) ?? null };
    const builds = await host.list(designArtifactRef);
    return { builds: builds.map(({ number, createdAt, bytes, manifest }) => {
        const { title, author, pictureBy } = readManifest(manifest);
        return { number, createdAt, bytes, author, ...(title === undefined ? {} : { title }),
            ...(pictureBy === undefined ? {} : { pictureBy }) };
    }) };
}

export function selectDesignBuildPicture(manifest: z.output<typeof DesignBuildManifestV1Schema>,
    picture: NonNullable<z.output<typeof readInput>['picture']>) {
    return manifest.views.find(view => view.id === picture.viewId)?.[picture.kind]
        ?? fail('artifact_design_build_picture_not_found', 'This Build has no picture for that view and side.');
}

type OpenedBuild = Awaited<ReturnType<BuildHost['read']>>;

function openCurrentDecisionBasis(opened: OpenedBuild, manifest: DesignBuildManifestV1) {
    const snapshot = opened.decisionSnapshot;
    if (!snapshot) return undefined;
    const parsed = snapshot.decisions === undefined ? undefined : DesignBuildDecisionsV1Schema.safeParse(snapshot.decisions);
    if (parsed && !parsed.success) return undefined;
    return {
        version: snapshot.version,
        current: { number: opened.number, manifest, decisions: parsed?.data } satisfies BuildDecisionBasis,
    };
}

function openEarlierDecisionBases(history: OpenedBuild['decisionHistory']): BuildDecisionBasis[] | undefined {
    if (!history || history.incomplete) return undefined;
    const earlier: BuildDecisionBasis[] = [];
    for (const entry of history.earlier) {
        const manifest = DesignBuildManifestV1Schema.safeParse(entry.manifest);
        const decisions = DesignBuildDecisionsV1Schema.safeParse(entry.decisions);
        if (!manifest.success || !decisions.success) return undefined;
        earlier.push({ number: entry.number, manifest: manifest.data, decisions: decisions.data });
    }
    return earlier;
}

function findDesignChange(source: DesignBuildChangeSource, bases: readonly BuildDecisionBasis[]) {
    for (const { number, decisions } of bases) {
        const change = decisions?.repairs?.find(entry => entry.kind === 'change'
            && entry.sessionId === source.sourceSessionId && entry.inputId === source.sourceInputId);
        if (change?.kind === 'change') return { number, observationId: change.observationId };
    }
}

function projectBuildDecisions(current: BuildDecisionBasis, history: OpenedBuild['decisionHistory'], sourceInput?: DesignBuildChangeSource) {
    const earlier = openEarlierDecisionBases(history);
    const repairs = readBuildRepairs(current.decisions);
    const change = sourceInput && findDesignChange(sourceInput, [current, ...(earlier ?? [])]);
    return {
        decisions: readBuildObservationDispositions(current, earlier ?? []),
        ...(repairs ? { repairs } : {}),
        ...(change ? { change } : {}),
        ...(current.decisions?.failedLook ? { failedLook: current.decisions.failedLook } : {}),
        ...(earlier === undefined ? { decisionsIncomplete: true as const } : {}),
    };
}

function projectRightSince(current: BuildDecisionBasis, history: OpenedBuild['laterBuilds']):
    Partial<ReturnType<typeof readBuildRightSince>> & { rightSinceIncomplete?: true } {
    if (!history) return {};
    if (history.incomplete) return { rightSinceIncomplete: true as const };
    const later: LaterBuildDecisionBasis[] = [];
    for (const entry of history.entries) {
        const manifest = DesignBuildManifestV1Schema.safeParse(entry.manifest);
        if (!manifest.success) return { rightSinceIncomplete: true as const };
        later.push({ ...entry, manifest: manifest.data });
    }
    return readBuildRightSince(current, later);
}

type DesignBuildReadResult = {
    number: number;
    manifest: DesignBuildManifestV1;
    picture?: { data: string; mime: 'image/png' };
    decisions?: Record<string, DesignBuildDisposition>;
    decisionsIncomplete?: true;
} & Partial<Pick<NonNullable<BuildDecisionBasis['decisions']>, 'failedLook'>>
    & Partial<ReturnType<typeof readBuildRightSince>>
    & { rightSinceIncomplete?: true; change?: NonNullable<ReturnType<typeof findDesignChange>> };

export async function readDesignBuild({ designArtifactRef, number, picture, sourceInput, projection }: z.infer<typeof readInput>,
    context: PluginAccountActionContext, includeDecisions = false): Promise<DesignBuildReadResult> {
    const host = buildHost(context);
    if (picture) {
        let manifest: DesignBuildManifestV1 | undefined;
        const opened = await host.read(designArtifactRef, number, value => {
            manifest = readManifest(value);
            const { blobId, sha256, sizeBytes, mime } = selectDesignBuildPicture(manifest, picture);
            return { blobId, sha256, sizeBytes, mime };
        });
        if (!opened.picture) return fail('artifact_content_unavailable');
        return { number, manifest: manifest ?? readManifest(opened.manifest),
            picture: { data: encodeBase64(opened.picture), mime: 'image/png' } };
    }
    const readsDecisions = includeDecisions || projection === 'failedLook';
    const opened = readsDecisions
        ? await host.read(designArtifactRef, number, undefined, { includeDecisions: true, includeLaterBuilds: includeDecisions })
        : await host.read(designArtifactRef, number);
    const manifest = readManifest(opened.manifest);
    if (!readsDecisions) return { number, manifest };
    const snapshot = openCurrentDecisionBasis(opened, manifest);
    if (projection === 'failedLook') {
        const failedLook = snapshot?.current.decisions?.failedLook;
        return { number, manifest, ...(failedLook ? { failedLook } : {}) };
    }
    return {
        number, manifest,
        ...(snapshot ? projectBuildDecisions(snapshot.current, opened.decisionHistory, sourceInput) : { decisions: {}, decisionsIncomplete: true as const }),
        ...projectRightSince(snapshot?.current ?? { number, manifest }, opened.laterBuilds),
    };
}

type WriteDesignBuildDecision = z.output<typeof acceptInput>
    | (z.output<typeof DesignBuildNumberAddressV1Schema> & { update: DesignBuildFailedLookV1 });

export async function settleDesignBuildChange(designArtifactRef: z.output<typeof DesignBuildAddressV1Schema>['designArtifactRef'],
    sources: AsyncIterable<DesignBuildChangeSource>, context: PluginAccountActionContext) {
    // Read Built only when the committed proposal provides a Session input to match.
    const host = context.services.designBuilds;
    let bases: BuildDecisionBasis[] | undefined;
    let incomplete = false;
    for await (const source of sources) {
        if (!bases) {
            if (!host) return fail('artifact_content_unavailable');
            const number = await readNewestBuildNumber(host, designArtifactRef);
            if (number === undefined) return;
            const opened = await host.read(designArtifactRef, number, undefined, { includeDecisions: true });
            const snapshot = openCurrentDecisionBasis(opened, readManifest(opened.manifest));
            if (!snapshot) return { state: 'failed' as const, code: 'artifact_content_unavailable', historyIncomplete: true as const };
            const earlier = openEarlierDecisionBases(opened.decisionHistory);
            incomplete = earlier === undefined;
            bases = [snapshot.current, ...(earlier ?? [])];
        }
        const change = findDesignChange(source, bases);
        if (change) {
            const saved = await retryDesignBuildDecisionConflict(() =>
                writeDesignBuildDecision({ designArtifactRef, ...change, accepted: true }, context, source));
            return saved ? { state: 'settled' as const } : undefined;
        }
        if (incomplete) return { state: 'failed' as const, code: 'artifact_content_unavailable', historyIncomplete: true as const };
    }
}

export async function writeDesignBuildDecision(input: WriteDesignBuildDecision, context: PluginAccountActionContext): Promise<ReturnType<typeof projectBuildDecisions> & { number: number }>;
export async function writeDesignBuildDecision(input: WriteDesignBuildDecision, context: PluginAccountActionContext, source: DesignBuildChangeSource):
    Promise<(ReturnType<typeof projectBuildDecisions> & { number: number }) | undefined>;
export async function writeDesignBuildDecision(input: WriteDesignBuildDecision, context: PluginAccountActionContext, source?: DesignBuildChangeSource) {
    const { designArtifactRef, number } = input;
    const host = buildHost(context);
    const opened = await host.read(designArtifactRef, number, undefined, { includeDecisions: true });
    const { version, current } = openCurrentDecisionBasis(opened, readManifest(opened.manifest))
        ?? fail('artifact_content_unavailable');
    if (source && !('update' in input) && (current.decisions?.decisions[input.observationId] === 'accepted'
        || findDesignChange(source, [current])?.observationId !== input.observationId)) return;
    const decisions = ('update' in input
        ? setBuildFollowup(current, input.update.kind === 'change' ? { ...input.update, at: input.update.at ?? Date.now() } : input.update,
            'remove' in input && input.remove)
        : setBuildObservationDecision(current, input.observationId, input.accepted))
        ?? fail('artifact_design_build_observation_not_found');
    if (!pluginJsonValuesEqual(current.decisions, decisions)) {
        await host.putDecisions({ design: designArtifactRef, number, expectedVersion: version, decisions });
    }
    return { number, ...projectBuildDecisions({ ...current, decisions }, opened.decisionHistory) };
}

export async function isOlderDesignBuild({ designArtifactRef, number }: z.output<typeof DesignBuildNumberAddressV1Schema>,
    context: PluginAccountActionContext): Promise<boolean> {
    const newest = await readNewestBuildNumber(buildHost(context), designArtifactRef);
    return newest !== undefined && newest > number;
}

export const designBuildActions = {
    [ids.builtSave]: defineDesignAccountAction(ids.builtSave, 'Save Build', DesignBuildSaveInputV1Schema, true, saveDesignBuild,
        { invalidInput: invalidDesignBuildSchema, changesAccount: true, editsRefArtifact: 'designArtifactRef', scopes: ['global', 'session'], invokingUi: true,
            surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
            sessionTarget: { field: 'sessionId', cardinality: 'one' }, hostAccess: [designSessionImageAccess.id] }),
    [ids.builtAddPicture]: {
        ...defineDesignAccountAction(ids.builtAddPicture, 'Add a picture', DesignBuildPickedSaveInputV1Schema, true, savePickedBuild,
            { invalidInput: invalidDesignBuildSchema, changesAccount: true, editsRefArtifact: 'designArtifactRef', personOnly: true, surfaces: ['ui', 'plugin'] }),
        confirmationWhen: { presentUserUi: false },
    },
    [ids.builtList]: defineDesignAccountAction(ids.builtList, 'List Builds', listInput, false, listDesignBuilds,
        { invalidInput: invalidDesignBuildSchema, returnsContent: 'files' }),
    [ids.builtRead]: defineDesignAccountAction(ids.builtRead, 'Open Build', readInput, false,
        (input, context) => readDesignBuild(input, context, input.projection === undefined),
        { invalidInput: invalidDesignBuildSchema, returnsContent: 'files' }),
    [ids.builtAccept]: defineDesignAccountAction(ids.builtAccept, 'Save this answer about what was built', acceptInput, true, (input, context) => writeDesignBuildDecision(input, context),
        { invalidInput: invalidDesignBuildSchema, changesAccount: true, editsRefArtifact: 'designArtifactRef' }),
    [ids.builtDelete]: defineDesignAccountAction(ids.builtDelete, 'Delete Build', DesignBuildNumberAddressV1Schema, true,
        ({ designArtifactRef, number }, context) => buildHost(context).delete(designArtifactRef, number),
        {
            changesAccount: true,
            invalidInput: invalidDesignBuildSchema,
            destructive: true,
            confirmation: {
                title: 'Delete Built',
                numberedTitle: { path: 'number', text: { key: 'plugins.design.actions.deleteBuiltNumber', fallback: 'Delete Built {number}' } },
                confirmLabel: 'Delete',
                inputFields: [{ path: 'designArtifactRef', title: 'Design' }],
            },
        }),
};
