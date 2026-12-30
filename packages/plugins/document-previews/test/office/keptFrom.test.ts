import { describe, expect, it } from 'vitest';

import { OfficeChangeSchema, OfficeEditInputSchema } from '../../src/office/contracts.js';

const source = {
    kind: 'workspaceFile',
    machineId: 'colleague-machine',
    workspaceId: 'session-checkout',
    path: '.happier/uploads/session/message/Workbook.xlsx',
    keptFrom: { artifactId: 'kept-letter', revision: '4', sha256: 'c'.repeat(64) },
} as const;

describe('Office copy of a kept file in a Session', () => {
    it('retains the original Artifact revision through the workspace edit and resulting change', () => {
        const address = { v: 1, source, sha256: 'a'.repeat(64),
            place: { format: 'xlsx', sheet: 'Sheet', range: 'A1' }, label: 'Sheet A1' };
        const edit = OfficeEditInputSchema.parse({ address,
            operations: [{ kind: 'setCells', sheet: 'Sheet', cells: [{ ref: 'A1', value: 'red' }] }] });
        if (!('address' in edit)) throw new Error('Expected an edit with an address');

        const change = OfficeChangeSchema.parse({
            changeId: '078797ca-4088-4cf3-9c29-2c97f4d2534e', source: edit.address.source,
            before: { sha256: address.sha256 }, after: { sha256: 'b'.repeat(64) },
            changes: [], consequences: [], notices: [],
        });
        expect(change.source).toEqual(source);
    });
});
