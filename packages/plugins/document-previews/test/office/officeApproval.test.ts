import { describeApprovalRequestFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { expect, test } from 'vitest';
import { officeActions } from '../../src/office/actions.js';

const address = {
    v: 1, source: { kind: 'workspaceFile', workspaceId: 'workspace-7f', machineId: 'machine-91', path: 'shop/riverbank-prices.xlsx' },
    sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' }, label: 'Prices, B4 to B9',
};
const read = (input: unknown) => describeApprovalRequestFields({
    kind: 'plugin_target_action', secretInputPaths: [], input, inputFields: officeActions['office/edit'].confirmation.inputFields.map(field => ({ ...field })),
} as never).rows.flatMap(row => row.kind === 'value' && !row.technical ? [[(row.title as string), row.value]] : []);

test('asks about a change by its file, place and new content, with ids and hashes out of sight', () => {
    expect(read({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B6', value: 19 }] }] })).toEqual([
        ['File', 'shop/riverbank-prices.xlsx'], ['Place', 'Prices, B4 to B9'], ['Cell', 'B6'], ['New value', '19'],
    ]);
    expect(read({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B6', value: 19, was: 24 }] }] })).toEqual([
        ['File', 'shop/riverbank-prices.xlsx'], ['Place', 'Prices, B4 to B9'], ['Cell', 'B6'], ['Now', '24'], ['New value', '19'],
    ]);
    // Only one of two cells was read: its value stays beside its own cell.
    expect(read({ address, operations: [{ kind: 'setCells', sheet: 'Prices', cells: [{ ref: 'B5', value: 18 }, { ref: 'B6', value: 19, was: 24 }] }] }))
        .toContainEqual(['Now', '?, 24']);
    expect(read({ address, operations: [{ kind: 'replaceText', place: address.place, match: 'Tuesday', text: 'Thursday' }] })).toEqual([
        ['File', 'shop/riverbank-prices.xlsx'], ['Place', 'Prices, B4 to B9'], ['Replaces', 'Tuesday'], ['New words', 'Thursday'],
    ]);
});
