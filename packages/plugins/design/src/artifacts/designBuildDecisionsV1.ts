import type { DesignBuildDecisionsV1, DesignBuildFailedLookV1 } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { DesignBuildManifestV1 } from './designBuildManifestV1.js';

type View = DesignBuildManifestV1['views'][number];
type Observation = NonNullable<DesignBuildManifestV1['observations']>[number];

export type BuildDecisionBasis = Readonly<{
    number: number;
    manifest: Pick<DesignBuildManifestV1, 'views' | 'observations' | 'sessionId'>;
    decisions?: DesignBuildDecisionsV1;
}>;

export type DesignBuildDisposition = Readonly<{
    state: 'accepted' | 'to_confirm';
    fromBuild: number;
    note: string;
}>;

export function setBuildObservationDecision(current: BuildDecisionBasis, id: string, accepted: boolean): DesignBuildDecisionsV1 | null {
    if (!current.manifest.observations?.some(observation => observation.id === id)) return null;
    return { ...current.decisions, v: 1, decisions: { ...current.decisions?.decisions, [id]: accepted ? 'accepted' : 'reopened' } };
}

export function setBuildFollowup(current: BuildDecisionBasis, update: NonNullable<DesignBuildDecisionsV1['repairs']>[number] | DesignBuildFailedLookV1,
    remove: boolean): DesignBuildDecisionsV1 | null {
    const record = current.decisions ?? { v: 1 as const, decisions: {} };
    if (update.kind === 'failedLook') {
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

export function viewIdentity(view: View) {
    return [view.frameId, view.viewportId, view.modeId];
}

type SelectedObservation = Readonly<{ observation: Observation; view: View }>;

export function buildObservationContinuityKey(view: View, observation: Observation): string | null {
    const { continuity, place } = observation;
    const condition = continuity ? ['named', continuity.placeId, continuity.conditionId]
        : place ? ['drawn', place.x, place.y, place.width, place.height, observation.text.normalize('NFC').trim()] : null;
    return condition ? JSON.stringify([...viewIdentity(view), ...condition]) : null;
}

export function observationsByPlaceAndCondition(manifest: BuildDecisionBasis['manifest'], requireContinuity = false) {
    const views = new Map(manifest.views.map(view => [view.id, view]));
    const results = new Map<string, SelectedObservation | null>();
    for (const observation of manifest.observations ?? []) {
        const view = views.get(observation.viewId);
        if (!view || (requireContinuity && !observation.continuity)) continue;
        const key = buildObservationContinuityKey(view, observation);
        if (key !== null) results.set(key, results.has(key) ? null : { observation, view });
    }
    return results;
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
    const pending = observationsByPlaceAndCondition(current.manifest, true);
    const rightSinceByObservation = new Map<string, number>();
    const ordered = later.filter(build => build.number > current.number).sort((a, b) => a.number - b.number);
    for (const build of ordered) {
        const observed = observationsByPlaceAndCondition(build.manifest, true);
        const availableViews = new Set(build.manifest.views
            .filter(view => view.built)
            .map(view => JSON.stringify(viewIdentity(view))));
        for (const [key, previous] of pending) {
            if (previous && !observed.has(key) && availableViews.has(JSON.stringify(viewIdentity(previous.view)))) {
                rightSinceByObservation.set(previous.observation.id, build.number);
                pending.delete(key);
            }
        }
        if (!pending.size) break;
    }
    const repairs = readBuildRepairs(current.decisions)?.map(repair => {
        if (!('drawing' in repair)) return repair;
        const matching = ordered.find(build => build.manifest.sessionId === repair.sessionId && build.createdAt >= repair.at);
        return matching ? { ...repair, rightSinceBuild: matching.number } : repair;
    });
    return { rightSinceByObservation: Object.fromEntries(rightSinceByObservation), ...(repairs ? { repairs } : {}) };
}
