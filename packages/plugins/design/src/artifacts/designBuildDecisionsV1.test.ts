import { expect, it } from 'vitest';

import { readBuildObservationDispositions, readBuildRightSince, setBuildObservationDecision, type BuildDecisionBasis } from './designBuildDecisionsV1.js';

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
