import type { DesignBuildDecisionsV1, DesignBuildFailedLookV1, DesignBuildRepairV1 } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { designBuiltScreen } from '../ui/built/designBuiltView.js';
import type { DesignBuildManifestV1 } from './designBuildManifestV1.js';

type View = DesignBuildManifestV1['views'][number];
type Observation = NonNullable<DesignBuildManifestV1['observations']>[number];

export type BuildDecisionBasis = Readonly<{
    number: number;
    manifest: Pick<DesignBuildManifestV1, 'views' | 'observations' | 'sessionId' | 'pictureBy'>;
    decisions?: DesignBuildDecisionsV1;
}>;

export type DesignBuildDisposition = Readonly<{
    state: 'accepted' | 'to_confirm';
    fromBuild: number;
    note: string;
}>;

/** A competing answer may have updated the Built. The second attempt reads its decisions again. */
export async function retryDesignBuildDecisionConflict<T>(answer: () => Promise<T>): Promise<T> {
    try {
        return await answer();
    } catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'artifact_design_build_decisions_conflict') throw error;
        return answer();
    }
}

export function setBuildObservationDecision(current: BuildDecisionBasis, id: string, accepted: boolean): DesignBuildDecisionsV1 | null {
    if (!current.manifest.observations?.some(observation => observation.id === id)) return null;
    const repairs = current.decisions?.repairs;
    return {
        ...current.decisions, v: 1,
        decisions: { ...current.decisions?.decisions, [id]: accepted ? 'accepted' : 'reopened' },
        ...(!accepted && repairs ? { repairs: repairs.filter(entry => entry.kind !== 'change' || entry.observationId !== id) } : {}),
    };
}

export function setBuildFollowup(current: BuildDecisionBasis, update: NonNullable<DesignBuildDecisionsV1['repairs']>[number] | DesignBuildFailedLookV1,
    remove: boolean): DesignBuildDecisionsV1 | null {
    const record = current.decisions ?? { v: 1 as const, decisions: {} };
    if (update.kind === 'failedLook') {
        const previous = record.failedLook;
        if (previous && pluginJsonValuesEqual(previous, { ...update, at: previous.at })) return record;
        return { ...record, failedLook: update };
    }
    if ('observationId' in update && !current.manifest.observations?.some(observation => observation.id === update.observationId)) return null;
    const repairs = record.repairs ?? [];
    if (update.kind === 'change' && repairs.some(entry =>
        entry.kind === 'change' && entry.sessionId === update.sessionId && entry.inputId === update.inputId)) return record;
    const others = repairs.filter(repair => !pluginJsonValuesEqual(repair, update));
    return { ...record, repairs: remove ? others : [...others, update] };
}

export function readBuildRepairs(decisions: DesignBuildDecisionsV1 | undefined) {
    return decisions?.repairs?.filter(entry => entry.kind === 'repair');
}

function viewIdentity(view: View) {
    return [view.frameId, view.viewportId, view.modeId];
}

type SelectedObservation = Readonly<{ observation: Observation; view: View }>;

function buildObservationContinuityKey(view: View, observation: Observation): string | null {
    const { continuity, place } = observation;
    const condition = continuity ? ['named', continuity.placeId, continuity.conditionId]
        : place ? ['drawn', place.x, place.y, place.width, place.height, observation.text.normalize('NFC').trim()] : null;
    return condition ? JSON.stringify([...viewIdentity(view), ...condition]) : null;
}

function observationsByPlaceAndCondition(manifest: BuildDecisionBasis['manifest']) {
    const views = new Map(manifest.views.map(view => [view.id, view]));
    const results = new Map<string, SelectedObservation | null>();
    for (const observation of manifest.observations ?? []) {
        const view = views.get(observation.viewId);
        if (!view) continue;
        const key = buildObservationContinuityKey(view, observation);
        if (key !== null) results.set(key, results.has(key) ? null : { observation, view });
    }
    return results;
}

function comparisonViewKey(view: View): string {
    return JSON.stringify([...viewIdentity(view), view.state]);
}

type Mark = Pick<Observation, 'continuity' | 'place'>;

function placesOverlap(a: NonNullable<Mark['place']>, b: NonNullable<Mark['place']>) {
    return a.x <= b.x + b.width && b.x <= a.x + a.width
        && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

// Capture edges are rounded to CSS pixels, so allow up to half a pixel of rounding.
const captureEdgeTolerance = 0.5;

function placeInCrop(previous: View, place: NonNullable<Mark['place']>, crop: NonNullable<NonNullable<View['built']>['seen']>) {
    const { built } = previous;
    if (!built || (!built.seen && !built.wholePage)) return undefined;
    // `seen` uses CSS page pixels and `place` uses fractions of the picture it marks.
    const pictureWidth = designBuiltScreen(previous).width;
    const { width, height } = built.seen ?? { width: pictureWidth, height: built.height * pictureWidth / built.width };
    const origin = built.wholePage ? undefined : built.seen;
    const x = (origin?.x ?? 0) + place.x * width;
    const y = (origin?.y ?? 0) + place.y * height;
    const markWidth = place.width * width;
    const markHeight = place.height * height;
    return {
        covered: x >= crop.x - captureEdgeTolerance && y >= crop.y - captureEdgeTolerance
            && x + markWidth <= crop.x + crop.width + captureEdgeTolerance
            && y + markHeight <= crop.y + crop.height + captureEdgeTolerance,
        place: { x: (x - crop.x) / crop.width, y: (y - crop.y) / crop.height,
            width: markWidth / crop.width, height: markHeight / crop.height },
    };
}

function buildLook(manifest: BuildDecisionBasis['manifest']) {
    const views = new Map<string, View | null>();
    for (const view of manifest.views) {
        const key = comparisonViewKey(view);
        views.set(key, views.has(key) ? null : view);
    }
    const marks = new Map<string, Observation[]>();
    for (const observation of manifest.observations ?? []) {
        const inView = marks.get(observation.viewId);
        if (inView) inView.push(observation);
        else marks.set(observation.viewId, [observation]);
    }
    return (previous: View, { continuity, place }: Mark) => {
        const view = views.get(comparisonViewKey(previous)) ?? undefined;
        if (!view) return { settled: false };
        const inView = marks.get(view.id) ?? [];
        const crop = view.built?.wholePage ? undefined : view.built?.seen;
        const projected = crop && place ? placeInCrop(previous, place, crop) : undefined;
        const here = crop ? projected?.place : place;
        const covered = !crop || projected?.covered === true;
        const continued = continuity
            ? inView.find(mark => mark.continuity?.placeId === continuity.placeId
                && mark.continuity.conditionId === continuity.conditionId)
            : here && inView.find(mark => mark.place && placesOverlap(here, mark.place));
        const lookedAt = manifest.pictureBy !== 'person' && !!view.reference && !!view.built
            && view.missing?.reference === undefined && view.missing?.built === undefined;
        return {
            view, continued,
            settled: lookedAt && covered && !continued && (continuity !== undefined
                || (place !== undefined && inView.every(mark => mark.place !== undefined))),
        };
    };
}

export function compareBuildObservations(previous: BuildDecisionBasis['manifest'], current: BuildDecisionBasis['manifest']) {
    const previousViews = new Map(previous.views.map(view => [view.id, view]));
    const compare = buildLook(current);
    return (previous.observations ?? []).map(observation => {
        const previousView = previousViews.get(observation.viewId);
        if (!previousView) return { state: 'left' as const, observation };
        const { view: currentView, continued: continuedObservation, settled } = compare(previousView, observation);
        return {
            state: settled ? (observation.next === 'repair' ? 'repaired' as const : 'dropped' as const) : 'left' as const,
            observation, previousView, currentView, continuedObservation,
        };
    });
}

type BuildOrigin = Pick<DesignBuildManifestV1, 'author' | 'sessionId'>;

export function savedDesignBuildOrigin(manifest: BuildOrigin) {
    return manifest.sessionId ?? (manifest.author.kind === 'agent' ? manifest.author.sessionId : undefined);
}

type RepairAddress = Pick<DesignBuildRepairV1, 'sessionId' | 'at'>;

export function readBuildRepairState({
    rightSince, repairs, announcedBy, failedLook, working,
}: {
    rightSince?: number;
    repairs: readonly RepairAddress[];
    announcedBy?: string;
    failedLook?: DesignBuildFailedLookV1;
    working: (sessionId: string) => boolean | undefined;
}): 'open' | 'repairing' | 'repaired' {
    if (rightSince !== undefined) return 'open';
    const currentSession = repairs.at(-1)?.sessionId ?? announcedBy;
    if (currentSession !== undefined && working(currentSession)) return 'repairing';
    if (failedLook && working(failedLook.sessionId) === false
        && (announcedBy === failedLook.sessionId
            || repairs.some(({ sessionId, at }) => sessionId === failedLook.sessionId && at < failedLook.at))) {
        return 'repaired';
    }
    return 'open';
}

function storedDecision(basis: BuildDecisionBasis, id: string) {
    const entries = basis.decisions?.decisions;
    return entries && Object.hasOwn(entries, id) ? entries[id] : undefined;
}

function isSameReferenceAndState(earlier: View, current: View): boolean {
    return earlier.reference !== undefined && current.reference !== undefined
        && earlier.reference.sha256 === current.reference.sha256 && earlier.state === current.state;
}

export function readBuildObservationDispositions(current: BuildDecisionBasis, earlier: readonly BuildDecisionBasis[]): Record<string, DesignBuildDisposition> {
    const results = new Map<string, DesignBuildDisposition>();
    for (const observation of current.manifest.observations ?? []) {
        if (storedDecision(current, observation.id) === 'accepted') {
            results.set(observation.id, { state: 'accepted', fromBuild: current.number, note: observation.text });
        }
    }

    const pending = observationsByPlaceAndCondition(current.manifest);
    const history = new Map<string, SelectedObservation & {
        fromBuild: number;
        decision: DesignBuildDecisionsV1['decisions'][string];
    }>();
    for (const candidate of earlier) {
        if (candidate.number >= current.number || !candidate.decisions) continue;
        for (const [key, selected] of observationsByPlaceAndCondition(candidate.manifest)) {
            const target = pending.get(key);
            if (!selected || !target || storedDecision(current, target.observation.id)) continue;
            const decision = storedDecision(candidate, selected.observation.id);
            const existing = history.get(key);
            if (decision && (!existing || candidate.number > existing.fromBuild)) {
                history.set(key, { ...selected, fromBuild: candidate.number, decision });
            }
        }
    }
    for (const [key, prior] of history) {
        const target = pending.get(key);
        if (!target || prior.decision === 'reopened') continue;
        results.set(target.observation.id, {
            state: isSameReferenceAndState(prior.view, target.view) ? 'accepted' : 'to_confirm',
            fromBuild: prior.fromBuild,
            note: prior.observation.text,
        });
    }
    return Object.fromEntries(results);
}

export type LaterBuildDecisionBasis = Omit<BuildDecisionBasis, 'decisions'> & Readonly<{ createdAt: number }>;

export function readBuildRightSince(current: BuildDecisionBasis, later: readonly LaterBuildDecisionBasis[]) {
    const pending = new Map((current.manifest.observations ?? []).map(observation => [observation.id, observation]));
    const rightSinceByObservation = new Map<string, number>();
    const ordered = later.filter(build => build.number > current.number).sort((a, b) => a.number - b.number);
    const repairs = readBuildRepairs(current.decisions);
    const views = new Map(current.manifest.views.map(view => [view.id, view]));
    const pendingDrawings = new Map((repairs ?? []).flatMap((repair, index) => {
        if (!('drawing' in repair)) return [];
        const view = repair.drawing.viewId === undefined ? current.manifest.views[0] : views.get(repair.drawing.viewId);
        return view ? [[index, { repair, view }] as const] : [];
    }));
    const rightSinceByDrawing = new Map<number, number>();
    for (const build of ordered) {
        if (!pending.size && !pendingDrawings.size) break;
        const compare = buildLook(build.manifest);
        for (const [id, observation] of pending) {
            const view = views.get(observation.viewId);
            if (view && compare(view, observation).settled) {
                rightSinceByObservation.set(id, build.number);
                pending.delete(id);
            }
        }
        for (const [index, { repair, view }] of pendingDrawings) {
            if (build.manifest.sessionId === repair.sessionId && build.createdAt >= repair.at && compare(view, repair.drawing).settled) {
                rightSinceByDrawing.set(index, build.number);
                pendingDrawings.delete(index);
            }
        }
    }
    return {
        rightSinceByObservation: Object.fromEntries(rightSinceByObservation),
        ...(repairs ? { repairs: repairs.map((repair, index) => {
            const rightSinceBuild = rightSinceByDrawing.get(index);
            return rightSinceBuild === undefined ? repair : { ...repair, rightSinceBuild };
        }) } : {}),
    };
}
