import { expect, it } from 'vitest';

import { compareBuildObservations, readBuildObservationDispositions, readBuildRightSince, setBuildObservationDecision, type BuildDecisionBasis } from './designBuildDecisionsV1.js';

const view = { id: 'phone', frameId: 'checkout', viewportId: 'narrow', modeId: 'light', state: 'empty',
    reference: { blobId: 'first', sha256: 'first-png', mime: 'image/png' as const, sizeBytes: 10, width: 10, height: 10 } };
const accepted = { id: 'label', number: 1, viewId: 'phone', text: 'The label wraps to two lines', continuity: { placeId: 'form-label', conditionId: 'wrap' } };
const alsoAccepted = { id: 'icon', number: 2, viewId: 'phone', text: 'The icon is one pixel lower', place: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 } };
const unrelated = { id: 'spacing', number: 3, viewId: 'phone', text: 'The footer is flush with the edge', continuity: { placeId: 'footer', conditionId: 'spacing' } };

function build(number: number, observations: BuildDecisionBasis['manifest']['observations'] = [accepted, alsoAccepted, unrelated],
    selectedView: BuildDecisionBasis['manifest']['views'][number] = view): BuildDecisionBasis {
    return { number, manifest: { views: [selectedView], observations } };
}

function decide(basis: BuildDecisionBasis, id: string, accept: boolean): BuildDecisionBasis {
    const decisions = setBuildObservationDecision(basis, id, accept);
    if (!decisions) throw new Error(`Fixture is missing observation ${id}`);
    return { ...basis, decisions };
}

it('takes each earlier acceptance to the same place and condition while leaving an unrelated observation open', () => {
    const first = decide(decide(build(1), 'label', true), 'icon', true);
    const samePictureReupload = { ...view, reference: { ...view.reference, blobId: 'same-picture-upload' } };
    const current = build(3, [{ ...accepted, id: 'new-label', text: 'The form label still wraps' }, alsoAccepted, unrelated],
        samePictureReupload);
    expect(readBuildObservationDispositions(current, [first])).toEqual({
        'new-label': { state: 'accepted', fromBuild: 1, note: accepted.text },
        icon: { state: 'accepted', fromBuild: 1, note: alsoAccepted.text },
    });
    const older = build(1);
    expect(readBuildObservationDispositions(older, [decide(current, 'new-label', true)])).toEqual({});
});

it.each([
    { ...view, reference: { ...view.reference, blobId: 'second', sha256: 'other-png' } },
    { ...view, state: 'populated' },
])('keeps the previous note for confirmation when the reference or state changed', changedView => {
    const first = decide(build(1), 'label', true);
    const current = build(2, [{ ...accepted, id: 'new-label' }, unrelated], changedView);
    expect(readBuildObservationDispositions(current, [first])).toEqual({
        'new-label': { state: 'to_confirm', fromBuild: 1, note: accepted.text },
    });
    expect(readBuildObservationDispositions(decide(current, 'new-label', true), [first])).toEqual({
        'new-label': { state: 'accepted', fromBuild: 2, note: accepted.text },
    });
});

it('keeps the previous note for confirmation when the selected view has no reference picture', () => {
    const first = decide(build(1), 'label', true);
    const viewWithoutReference = { id: view.id, frameId: view.frameId, viewportId: view.viewportId, modeId: view.modeId, state: view.state };
    expect(readBuildObservationDispositions(build(2, undefined, viewWithoutReference), [first])).toEqual({
        label: { state: 'to_confirm', fromBuild: 1, note: accepted.text },
    });
});

it('withdraws just the selected decision and carries its withdrawal forward', () => {
    const first = decide(decide(build(1), 'label', true), 'icon', true);
    const current = decide(build(2), 'label', false);
    expect(readBuildObservationDispositions(current, [first])).toEqual({
        icon: { state: 'accepted', fromBuild: 1, note: alsoAccepted.text },
    });
    expect(readBuildObservationDispositions(build(3), [first, current])).toEqual({
        icon: { state: 'accepted', fromBuild: 1, note: alsoAccepted.text },
    });
    expect(setBuildObservationDecision(current, 'missing-observation', true)).toBeNull();
});

it('does not transfer decisions to a different viewport or ambiguous matching observations', () => {
    const first = decide(build(1), 'label', true);
    expect(readBuildObservationDispositions(build(2, [accepted], { ...view, viewportId: 'wide' }), [first])).toEqual({});
    expect(readBuildObservationDispositions(build(2, [accepted, { ...accepted, id: 'same-basis' }]), [first])).toEqual({});
});

it('does not report a missing picture as a corrected observation', () => {
    const capturedView = { ...view, built: view.reference };
    const missingView = { ...view, missing: { built: 'The app could not start' } };
    expect(readBuildRightSince(build(1, [accepted], capturedView), [
        { ...build(2, [], missingView), createdAt: 2 },
        { ...build(3, [], capturedView), createdAt: 3 },
    ]).rightSinceByObservation).toEqual({ label: 3 });
});

it('does not report a reworded observation without continuity as corrected', () => {
    const capturedView = { ...view, built: view.reference };
    expect(readBuildRightSince(build(1, [alsoAccepted], capturedView), [
        { ...build(2, [{ ...alsoAccepted, id: 'moved-icon', text: 'The icon sits a pixel too low' }], capturedView), createdAt: 2 },
    ]).rightSinceByObservation).toEqual({});
});

const earlierPicture = {
    ...view.reference, width: 800, height: 800,
    measuredViewport: { width: 400, height: 200 }, wholePage: true,
};
const croppedPicture = {
    ...view.reference, width: 400, height: 400, seen: { x: 100, y: 200, width: 200, height: 200 },
};

it.each([
    { name: 'outside', place: { x: 0.125, y: 0.125, width: 0.125, height: 0.125 }, later: croppedPicture, settled: false },
    { name: 'inside including the edge', place: { x: 0.25, y: 0.75, width: 0.5, height: 0.25 }, later: croppedPicture, settled: true },
    { name: 'partly outside', place: { x: 0.125, y: 0.5, width: 0.25, height: 0.25 }, later: croppedPicture, settled: false },
    { name: 'unknown', place: undefined, later: croppedPicture, settled: false },
    { name: 'unknown in a whole page', place: undefined, later: { ...croppedPicture, wholePage: true }, settled: true },
    { name: 'unknown in an older format', place: undefined, later: view.reference, settled: true },
])('settles a repair only when the later picture covers its place ($name)', ({ place, later, settled }) => {
    const observation = { ...accepted, place, next: 'repair' as const };
    const previous = build(1, [observation], { ...view, built: earlierPicture });
    const current = build(3, [], { ...view, built: later });
    expect(compareBuildObservations(previous.manifest, current.manifest)[0].state).toBe(settled ? 'repaired' : 'left');
    expect(readBuildRightSince(previous, [{ ...current, createdAt: 3 }]).rightSinceByObservation)
        .toEqual(settled ? { label: 3 } : {});
});

it('keeps a repeated unnamed mark open when it has moved within the picture after scrolling', () => {
    const place = { x: 0.5, y: 0.8125, width: 0.125, height: 0.0625 };
    const previous = build(1, [{ ...alsoAccepted, place }], {
        ...view, built: { ...earlierPicture, seen: { x: 0, y: 0, width: 400, height: 400 } },
    });
    const repeated = { ...alsoAccepted, place: { x: 0.5, y: 0.625, width: 0.25, height: 0.125 } };
    const current = build(2, [repeated], { ...view, built: croppedPicture });
    expect(compareBuildObservations(previous.manifest, current.manifest)[0]).toMatchObject({
        state: 'left', continuedObservation: repeated,
    });
});

it('uses the earlier crop origin when deciding whether a later crop covers a mark', () => {
    const place = { x: 0.25, y: 0.25, width: 0.125, height: 0.125 };
    const previous = build(1, [{ ...accepted, place }], {
        ...view, built: { ...croppedPicture, seen: { x: 50, y: 100, width: 200, height: 200 } },
    });
    const current = build(2, [], { ...view, built: croppedPicture });
    expect(compareBuildObservations(previous.manifest, current.manifest)[0].state).toBe('left');
});

it.each([
    { name: 'unknown earlier origin', earlier: { ...earlierPicture, wholePage: false, height: 200, width: 400 },
        later: { x: 0, y: 0, width: 400, height: 200 }, place: { x: 0.25, y: 0.5, width: 0.125, height: 0.125 }, settled: false },
    { name: 'same 320px crops', earlier: { ...croppedPicture, seen: { x: 0, y: 0, width: 320, height: 200 } },
        later: { x: 0, y: 0, width: 320, height: 200 }, place: { x: 0.08, y: 0.5, width: 0.92, height: 0.125 }, settled: true },
    { name: 'one CSS pixel outside', earlier: { ...croppedPicture, seen: { x: 0, y: 0, width: 320, height: 200 } },
        later: { x: 0, y: 0, width: 319, height: 200 }, place: { x: 0.08, y: 0.5, width: 0.92, height: 0.125 }, settled: false },
    { name: 'whole page then same-width viewport', earlier: { ...earlierPicture, measuredViewport: { width: 320, height: 200 } },
        later: { x: 0, y: 0, width: 320, height: 200 }, place: { x: 0.08, y: 0.25, width: 0.92, height: 0.125 }, settled: true },
])('settles only a covered mark ($name)', ({ earlier, later, place, settled }) => {
    const previous = build(1, [{ ...accepted, place }], { ...view, built: earlier });
    const current = build(2, [], { ...view, built: { ...croppedPicture, seen: later } });
    expect(readBuildRightSince(previous, [{ ...current, createdAt: 2 }]).rightSinceByObservation).toEqual(settled ? { label: 2 } : {});
});
