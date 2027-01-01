import { describeApprovalRequestFields, projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { expect, test } from 'vitest';
import { officeActions } from '../../src/office/actions.js';
import { OfficeEditInputSchema } from '../../src/office/contracts.js';

const address = {
    v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace-7f', machineId: 'machine-91', path: 'shop/riverbank-prices.xlsx' },
    sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' }, label: 'Prices, B4 to B9',
};
const rows = (input: unknown) => describeApprovalRequestFields({
    kind: 'plugin_target_action', secretInputPaths: [], input,
    inputFields: resolveTargetActionConfirmationPresentation(officeActions['office/edit'].confirmation as never, projectTargetActionApprovalInput(input, []))?.inputFields,
} as never).rows.flatMap(row => row.kind === 'value' && !row.technical ? [row] : []);
const read = (input: unknown, short = false) => rows(input).flatMap(row => !short || row.lead ? [[(row.title as string), row.value]] : []);

test('asks about a change by its file, place and new content, with ids and hashes out of sight', () => {
    expect(read({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B6', value: 19, was: 24 }] }] })).toEqual([
        ['File', 'shop/riverbank-prices.xlsx'], ['Sheet', 'Prices'], ['Cell', 'B6'], ['Now', '24'], ['New value', '19'],
        ['Described as', 'Prices, B4 to B9'],
    ]);
    const letter = { ...address, source: { ...address.source, path: 'shop/letter.docx' }, place: { format: 'docx', paragraph: 2, text: 'We open on Tuesday.' }, label: 'The opening day' };
    expect(read({ address: letter, operations: [
        { kind: 'replaceText', place: { format: 'docx', paragraphNumber: 6, text: 'We open on Tuesday.', shownAs: { paragraph: 3 } }, match: 'Tuesday', text: 'Thursday' }] })).toEqual([
        ['File', 'shop/letter.docx'], ['Paragraph', '3'], ['Now', 'We open on Tuesday.'], ['Replaces', 'Tuesday'], ['New words', 'Thursday'],
        ['Described as', 'The opening day'],
    ]);
});

test('takes no change an Agent leaves the person to guess, and says what is missing', () => {
    const missing = (input: unknown) => {
        const parsed = OfficeEditInputSchema.safeParse(input);
        return parsed.success ? [] : parsed.error.issues.map(issue => issue.path.join('.'));
    };
    const cell = { ref: 'B6', value: 19 };
    expect(missing({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ...cell, was: 24 }] }] })).toEqual([]);
    expect(missing({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [cell] }] })).not.toEqual([]);
    // Questions stored before Keep, Undo and Apply again became the page's own Action named only the change.
    for (const kind of ['keep', 'undo', 'applyAgain']) {
        expect(missing({ changeId: '078797ca-4088-4cf3-9c29-2c97f4d2534e', operation: { kind } }))
            .toContain('address');
    }
});

test('shows the place that will be written, whatever the caller calls it', () => {
    const cells = [{ ref: 'B6', value: 19, was: 24 }];
    const asked = { address: { ...address, label: 'Prices, B6' }, operations: [{ kind: 'setCells', sheet: 'Costs', cells }] };
    expect(OfficeEditInputSchema.safeParse(asked).success).toBe(true);
    expect(read(asked, true)).toEqual([['Sheet', 'Costs'], ['Cell', 'B6'], ['Now', '24'], ['New value', '19']]);
    // Two sheets in one question couldn't say which cell belongs to which.
    expect(OfficeEditInputSchema.safeParse({ address, operations: [
        { kind: 'setCells', sheet: 'Prices', cells: [...cells, { ref: 'B7', value: 1, was: 2 }] }, { kind: 'setCells', sheet: 'Costs', cells },
    ] }).success).toBe(false);
});

test('shows a paragraph and a slide as a person counts them, with their present words', () => {
    const change = (operation: object) => ({ address, operations: [operation] });
    // The sixth of the file, with the name, the date and the greeting; the page calls it the third, and so does the question.
    const paragraph = { format: 'docx', paragraphNumber: 6, text: 'We open on Tuesday.' };
    const words = [['Now', 'We open on Tuesday.'], ['New words', 'We open on Thursday.']];
    for (const [shownAs, rows] of [
        [{ paragraph: 3 }, [['Paragraph', '3']]],
        [{ paragraph: 2, under: 'Opening hours' }, [['Paragraph', '2'], ['Under the heading', 'Opening hours']]],
        [undefined, []],
    ] as const) {
        const asked = change({ kind: 'replaceText', place: { ...paragraph, ...(shownAs && { shownAs }) }, text: 'We open on Thursday.' });
        expect(OfficeEditInputSchema.safeParse(asked).success).toBe(true);
        expect(read(asked, true)).toEqual([...rows, ...words]);
    }
    const title = { format: 'pptx', slideNumber: 1, shapeId: 'slide:0:256:shape:0', text: 'Spring prices' };
    expect(read(change({ kind: 'replaceText', place: title, text: 'Summer prices' }), true))
        .toEqual([['Slide', '1'], ['Now', 'Spring prices'], ['New words', 'Summer prices']]);
    const picture = { format: 'pptx', slideNumber: 5, shapeId: 'slide:4:256:shape:1', picture: '1 · Two pots' };
    expect(read(change({ kind: 'replacePicture', place: picture, image: { path: 'pots.png' } }), true))
        .toEqual([['Slide', '5'], ['Picture on the slide', '1 · Two pots'], ['New picture', 'pots.png']]);
    // The other picture of the slide, with one that came with the request: its data isn't text to read.
    const sent = change({ kind: 'replacePicture', place: { ...picture, shapeId: 'slide:4:256:shape:2', picture: '2' }, image: { kind: 'sent', base64: 'iVBORw0KGgo=' } });
    expect(OfficeEditInputSchema.safeParse(sent).success).toBe(true);
    expect(read(sent, true)).toEqual([['Slide', '5'], ['Picture on the slide', '2'], ['New picture', 'a picture sent with this request']]);
    // Without the picture's name, or without saying where its data came from, the question would leave the person to guess.
    for (const operation of [{ place: { ...picture, picture: undefined }, image: { path: 'pots.png' } }, { place: picture, image: { base64: 'iVBORw0KGgo=' } }])
        expect(OfficeEditInputSchema.safeParse(change({ kind: 'replacePicture', ...operation })).success).toBe(false);
    // A place without its present words, or counted from 0 as the address does, isn't taken: the question couldn't show it.
    for (const place of [{ ...title, text: undefined }, { ...title, slideNumber: 0 }, { format: 'docx', paragraph: 2, text: 'We open on Tuesday.' }])
        expect(OfficeEditInputSchema.safeParse(change({ kind: 'replaceText', place, text: 'Summer prices' })).success).toBe(false);
});

test('names the file kept in Happier that will change, and leaves the Agent\'s own words under Details', () => {
    const kept = { ...address, source: { kind: 'artifact', artifactId: 'kept-letter', revision: '4' }, label: 'The harmless draft' };
    const asked = { address: kept, operations: [
        { kind: 'replaceText', place: { format: 'docx', paragraphNumber: 6, text: 'We open on Tuesday.', shownAs: { paragraph: 3 } }, text: 'We open on Thursday.' }] };
    const shown = rows(asked);
    // The App reads the reference as the file's name, and says so when the name can't be shown (ActionApprovalFieldsCard.test.tsx).
    expect(shown[0]).toMatchObject({ title: 'File kept in Happier', reference: { kind: 'artifact', id: 'kept-letter', unavailableWithoutName: true } });
    expect(shown.slice(1).map(row => row.title)).toEqual(['Paragraph', 'Now', 'New words', 'Described as']);
});
