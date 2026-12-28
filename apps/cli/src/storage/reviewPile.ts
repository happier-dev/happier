import { createHash } from 'node:crypto';
import type { PileItemRefV1, PileReviewV1, StorageItemV1, StorageReasonV1, StorageSizeV1 } from '@happier-dev/protocol/storage/storageV1';
import { storageAbsolutePath as resolve, physicalStoragePathWithoutFollowingLeaf as physicalPathWithoutFollowingLeaf,
    storagePathsEqual as canonicalAbsolutePathsEqual } from './storagePath';
import type { StorageCategoryItem, StorageCleanupItem } from './categories/types';
import type { NativeDiskMeasurement, NativeDiskMeasureRequest } from './measure/nativeDiskMeasure';
import { readStoragePathIdentity } from './trash/removeStoragePath';
import { minimalPileUnion, pilePathContains } from './pileStore';
import { foldStorageDescendantVerdicts, intrinsicStorageItem } from './categoryCatalog';
import { readFolderFingerprint } from './folderFingerprint';

export type ResolvedPileItem = Readonly<{
    item: StorageCleanupItem; fingerprint?: string; fingerprintRequired?: boolean; ownFingerprint?: string;
    /** Every current owned descendant, supplied by one fresh canonical catalog snapshot. */
    retirementChildren?: readonly StorageCategoryItem[];
}>;
export type PileReviewDeps = Readonly<{
    resolve(ref: PileItemRefV1): Promise<ResolvedPileItem | null>;
    classify(physicalPath: string, item: StorageCleanupItem): Promise<Readonly<{
        verdict: StorageItemV1['verdict']; reason: StorageReasonV1; loses?: readonly StorageReasonV1[];
    }>>;
    measure(request: NativeDiskMeasureRequest): Promise<NativeDiskMeasurement>;
    trashAvailability?(path: string): Promise<PileReviewV1['trashVolumes'][number]>;
    cleanupLimitation?(path: string, items: readonly StorageCleanupItem[]): Promise<StorageReasonV1 | null>;
    /** Current target facts; the operation owns inventory acquisition, not each recheck. */
    freshFacts?(ref: PileItemRefV1): Promise<Pick<PileReviewDeps, 'resolve' | 'classify' | 'cleanupLimitation'>>;
}>;
export class PileFactError extends Error {
    constructor(readonly code: 'changed_since_review' | 'missing' | 'facts_unavailable' | 'storage_forbidden', readonly reason?: StorageReasonV1) {
        super(code); this.name = 'PileFactError';
    }
}
export function storageSizeForPaths(values: readonly NativeDiskMeasurement['perPath'][number][]): StorageSizeV1 {
    return {
        allocatedBytes: values.reduce((sum, value) => sum + value.allocatedBytes, 0),
        freesBytes: values.reduce((sum, value) => sum + value.exclusiveBytes, 0),
        sharedBytes: values.reduce((sum, value) => sum + value.sharedBytes, 0),
        sharedExtentsUnmeasured: values.some(value => value.sharedExtentsUnmeasured),
        atLeast: values.some(value => value.atLeast),
        ...(values.some(value => value.freesUpToBytes !== undefined)
            ? { freesUpToBytes: values.reduce((sum, value) => sum + (value.freesUpToBytes ?? value.exclusiveBytes), 0) } : {}),
    };
}
export function pileItemPaths(item: Pick<StorageCleanupItem, 'path' | 'additionalPaths'>): readonly string[] {
    return [item.path, ...(item.additionalPaths ?? [])];
}
type PileClassification = Awaited<ReturnType<PileReviewDeps['classify']>>;
export type PileChildFact = Readonly<{ ref: PileItemRefV1; item: StorageCategoryItem; ownFingerprint?: string; ownVerdict: PileClassification }>;
type PileExpectFacts = Readonly<{ ref: PileItemRefV1; item: StorageCleanupItem; ownFingerprint?: string; ownVerdict: PileClassification;
    ownClassification: PileClassification; children: readonly PileChildFact[] }>;
export function pileFactsExpect(facts: PileExpectFacts, completedChildren: ReadonlySet<string> = new Set(),
    reviewedFacts: Pick<PileExpectFacts, 'children' | 'ownVerdict' | 'ownClassification'> = facts): string {
    const identity = (ref: PileItemRefV1) => [ref.itemId, ref.path, ref.identity.dev, ref.identity.ino ?? ref.identity.fileId, ref.identity.kind];
    const completedPaths = reviewedFacts.children.filter(child => completedChildren.has(child.ref.itemId)).map(child => child.ref.path);
    // Keep's primary reason is a presentation choice from the complete loss set.
    // Reordering unchanged holders must not invalidate their reviewed identities.
    const reasons = (classification: PileClassification) => classification.loses?.length ? classification.loses : [classification.reason];
    const serializeReasonSet = (classification: PileClassification) => {
        const result = new Set<string>();
        for (const reason of reasons(classification)) result.add(JSON.stringify(reason));
        return result;
    };
    const completedReasons = new Set<string>();
    if (completedPaths.length > 0) {
        for (const reason of reasons(reviewedFacts.ownClassification)) {
            const path = reason.detail?.path;
            if (typeof path === 'string' && completedPaths.some(completed => pilePathContains(completed, path))) {
                completedReasons.add(JSON.stringify(reason));
            }
        }
    }
    const verdict = (own: PileClassification, classified: PileClassification, expectedOwn = own) => {
        const ownReasons = serializeReasonSet(own);
        // Physical classification includes descendant holders too. Retire only the
        // exact contribution of children this apply successfully moved, retaining
        // the intrinsic verdict and every other current loss/holder fact.
        const extraReasons = new Set<string>();
        if (classified !== own) {
            for (const reason of reasons(classified)) {
                const serialized = JSON.stringify(reason);
                if (!completedReasons.has(serialized) && !ownReasons.has(serialized)) extraReasons.add(serialized);
            }
        }
        const expectedReasons = expectedOwn === own ? ownReasons : serializeReasonSet(expectedOwn);
        return [expectedOwn.verdict, [...expectedReasons].sort(), [...extraReasons].sort()];
    };
    // Moving our owned children can turn the generic unknown-content fallback
    // into an empty container. Only that owner-derived change is expected; a
    // reviewed protection/loss classification disappearing must still go stale.
    const ownVerdict = completedPaths.length && reviewedFacts.ownVerdict.verdict === 'caution'
        && reviewedFacts.ownVerdict.reason.code === 'not_rebuildable' && !reviewedFacts.ownVerdict.loses?.length
        && facts.ownVerdict.verdict === 'safe' && facts.item.evidence.includes('empty_folder_relisted')
        ? reviewedFacts.ownVerdict : facts.ownVerdict;
    const childKeys: string[] = [];
    for (const child of facts.children) {
        if (completedChildren.has(child.ref.itemId)) continue;
        childKeys.push(JSON.stringify([identity(child.ref), child.ownFingerprint ?? null, verdict(child.ownVerdict, child.item)]));
    }
    childKeys.sort((left, right) => left.localeCompare(right));
    const payload = `[${JSON.stringify(identity(facts.ref))},${JSON.stringify(facts.ownFingerprint ?? null)},${JSON.stringify(verdict(facts.ownVerdict, facts.ownClassification, ownVerdict))},[${childKeys.join(',')}]]`;
    return createHash('sha256').update(payload).digest('hex');
}
/** Only checkouts require a comparison. Their owner names its own limitation; otherwise Git could not account for the content. */
const missingComparison = ({ reason }: StorageCleanupItem) => new PileFactError('facts_unavailable',
    reason.code === 'unsupported' || reason.code === 'facts_unavailable' ? reason
        : { code: 'facts_unavailable', detail: { cause: 'worktree_git_unavailable' } });
/** Shared review/apply fact boundary; callers never supply catalog or protection authority. */
export async function readPileFacts(ref: PileItemRefV1, deps: PileReviewDeps) {
    try {
        const current = await deps.freshFacts?.(ref) ?? deps;
        const path = await physicalPathWithoutFollowingLeaf(resolve(ref.path));
        if (!canonicalAbsolutePathsEqual(path, resolve(ref.path))) throw new PileFactError('changed_since_review');
        const identity = await readStoragePathIdentity(path);
        if (ref.identity.dev !== identity.dev || ref.identity.ino !== identity.ino || ref.identity.kind !== identity.kind) {
            throw new PileFactError('changed_since_review');
        }
        const resolved = await current.resolve(ref);
        if (!resolved) throw new PileFactError('facts_unavailable');
        const ownerFingerprint = resolved.ownFingerprint ?? resolved.fingerprint;
        if ((resolved.fingerprintRequired || resolved.item.fingerprintRequired) && !ownerFingerprint)
            throw missingComparison(resolved.item);
        const canonicalPath = await physicalPathWithoutFollowingLeaf(resolve(resolved.item.path));
        if (!canonicalAbsolutePathsEqual(path, canonicalPath) || resolved.item.itemId !== ref.itemId) throw new PileFactError('changed_since_review');
        const ownVerdict = intrinsicStorageItem(resolved.item);
        const ownClassification = await current.classify(path, ownVerdict);
        const freshRef: PileItemRefV1 = { ...ref, path, title: resolved.item.title, identity: { ...identity, ...(resolved.fingerprint ? { fingerprint: resolved.fingerprint } : {}) } };
        const children: PileChildFact[] = [];
        const listed = await Promise.all((resolved.retirementChildren ?? []).map(async item =>
            ({ item, childPath: await physicalPathWithoutFollowingLeaf(resolve(item.path)) })));
        const contentFingerprint = (folder: string, item: StorageCleanupItem, kind: PileItemRefV1['identity']['kind']) =>
            item.categoryId === 'sessionFolders' || (item.kind === 'disk-node' && kind === 'directory')
                ? readFolderFingerprint(folder, listed.map(({ childPath }) => childPath)) : undefined;
        const ownFingerprint = ownerFingerprint ?? await contentFingerprint(path, resolved.item, identity.kind);
        for (const { item, childPath } of listed) {
            if (canonicalAbsolutePathsEqual(path, childPath) || !pilePathContains(path, childPath)) throw new PileFactError('facts_unavailable');
            const childIdentity = await readStoragePathIdentity(childPath);
            const childFingerprint = item.ownFingerprint ?? item.fingerprint ?? await contentFingerprint(childPath, item, childIdentity.kind);
            if (item.fingerprintRequired && !childFingerprint) throw missingComparison(item);
            const ownItem = intrinsicStorageItem(item);
            const classification = await current.classify(childPath, ownItem);
            children.push({ item: { ...item, ...classification,
                loses: classification.loses ? [...classification.loses] : ownItem.loses }, ownFingerprint: childFingerprint, ownVerdict: ownItem,
                ref: { itemId: item.itemId, path: childPath, title: item.title, identity: childIdentity, collectedAt: ref.collectedAt, collectedBy: ref.collectedBy } });
        }
        const classification = foldStorageDescendantVerdicts({ ...ownClassification, collectable: resolved.item.collectable,
            categoryId: resolved.item.categoryId, retirementKind: resolved.item.retirementKind,
            loses: ownClassification.loses ? [...ownClassification.loses] : undefined }, children.map(child => child.item));
        if (classification.verdict !== 'forbidden') {
            const limitation = await current.cleanupLimitation?.(path, [resolved.item, ...children.map(child => child.item)]);
            if (limitation) throw new PileFactError('facts_unavailable', limitation);
        }
        // SCM renames main/common authorities whole, with descendants in that same payload.
        const separateChildren = resolved.item.retirementKind === 'main' || resolved.item.retirementKind === 'common' ? [] : children;
        // A container can stay collectable while a child it retires first is not; Apply would refuse it there.
        const refusedChild = separateChildren.find(child => !child.item.collectable);
        const refusal = classification.verdict === 'forbidden' ? undefined
            : !classification.collectable ? new PileFactError('facts_unavailable', classification.verdict === 'check' ? classification.reason : undefined)
                : refusedChild ? new PileFactError('facts_unavailable', { code: 'facts_unavailable', detail: { itemId: refusedChild.ref.itemId } }) : undefined;
        const trashAvailable = resolved.item.trashAvailable !== false && separateChildren.every(child => child.item.trashAvailable !== false);
        const facts = { ref: freshRef, item: resolved.item, identity, classification, ownVerdict, ownClassification, ownFingerprint,
            children, separateChildren, trashAvailable, refusal };
        return { ...facts, expect: pileFactsExpect(facts) };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new PileFactError('missing');
        throw error;
    }
}
export async function reviewPile(refs: readonly PileItemRefV1[], deps: PileReviewDeps): Promise<PileReviewV1> {
    const review: PileReviewV1 = { items: [], staying: [], countedOnceBytes: 0, totalFreesBytes: 0, trashVolumes: [] };
    const facts: Awaited<ReturnType<typeof readPileFacts>>[] = [];
    for (const ref of refs) {
        try {
            const fact = await readPileFacts(ref, deps);
            if (fact.refusal) throw fact.refusal;
            facts.push(fact);
        }
        catch (error) {
            if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'policy_unavailable') throw error;
            review.staying.push({ item: { itemId: ref.itemId, path: ref.path, ...(ref.title === undefined ? {} : { title: ref.title }) },
            reason: error instanceof PileFactError && error.reason ? error.reason
                : { code: error instanceof PileFactError && error.code !== 'storage_forbidden' ? error.code : 'facts_unavailable' } }); }
    }
    const minimal = minimalPileUnion(facts, fact => fact.ref.path);
    if (!minimal.length) return review;
    const actionable = minimal.filter(fact => fact.classification.verdict !== 'forbidden');
    const selected = facts.filter(fact => fact.classification.verdict !== 'forbidden'
        && actionable.some(parent => pilePathContains(parent.ref.path, fact.ref.path)));
    // Native attribution belongs to the most-specific selected root. Include
    // absorbed roots in this one union, then fold their attributed bytes back
    // into the surviving parent instead of measuring overlapping paths twice.
    const paths = [...new Set(selected.flatMap(fact => pileItemPaths(fact.item)))];
    const measured = paths.length ? await deps.measure({ paths, measureSharedExtents: true }) : null;
    const absorbedPaths = new Set(selected.filter(fact => !minimal.includes(fact)).map(fact => fact.ref.path));
    review.countedOnceBytes = measured?.perPath.filter(value => absorbedPaths.has(value.path))
        .reduce((sum, value) => sum + value.allocatedBytes, 0) ?? 0;
    for (const fact of minimal) {
        const measurement = measured?.perPath.find(value => canonicalAbsolutePathsEqual(value.path, fact.ref.path));
        if (!measurement && fact.classification.verdict !== 'forbidden') throw new PileFactError('facts_unavailable');
        const attributed = measured?.perPath.filter(value => pileItemPaths(fact.item).some(path => pilePathContains(path, value.path))) ?? [];
        const size: StorageSizeV1 = measurement ? storageSizeForPaths(attributed)
            : { allocatedBytes: 0, freesBytes: 0, sharedBytes: 0, sharedExtentsUnmeasured: true, atLeast: true };
        const absorbs = [...new Set([...facts.filter(other => other !== fact && pilePathContains(fact.ref.path, other.ref.path)).map(other => other.ref.itemId),
            ...fact.children.map(child => child.ref.itemId)])];
        review.items.push({ ref: fact.ref, title: fact.item.title, expect: fact.expect, verdict: fact.classification.verdict, reason: fact.classification.reason,
            ...(fact.classification.loses ? { loses: [...fact.classification.loses] } : {}),
            ...(!fact.trashAvailable ? { trashAvailable: fact.trashAvailable } : {}), size, absorbs });
        if (fact.classification.verdict === 'forbidden') review.staying.push({ item: { itemId: fact.ref.itemId, path: fact.ref.path, title: fact.item.title }, reason: fact.classification.reason });
        if (deps.trashAvailability) {
            const availability = await deps.trashAvailability(fact.ref.path);
            if (!review.trashVolumes.some(volume => volume.volumeId === availability.volumeId)) review.trashVolumes.push(availability);
        }
    }
    // The native union's exclusive bytes include links across different roots;
    // summing conservative per-root exclusivity would undercount that union.
    review.totalFreesBytes = measured?.totalExclusiveBytes ?? 0;
    return review;
}
