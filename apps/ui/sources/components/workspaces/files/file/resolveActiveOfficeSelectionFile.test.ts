import { describe, expect, it } from 'vitest';
import type { UserTextMessage } from '@happier-dev/session-core/messages';
import { createReducer } from '@happier-dev/session-core/reducer';
import { OFFICE_ACTION_REFS } from '@happier-dev/plugins-document-previews/action-ids';

import { readActiveOfficeSelectionMessage, resolveActiveOfficeSelectionFile } from './resolveActiveOfficeSelectionFile';

const pluginId = OFFICE_ACTION_REFS.inspect.pluginId;
const file = { workspaceId: 'clay', machineId: 'computer', rootPath: '/projects/clay', path: 'shop/suppliers/prices.xlsx' };
const active = {
    latestTurnStatus: 'in_progress',
    latestTurnId: 'current-turn',
    latestTurnAuthorityInput: { turnId: 'current-turn', localId: 'sent-price', observedAt: 4 },
} as const;

const sent: UserTextMessage = {
    kind: 'user-text',
    id: 'm1',
    localId: 'sent-price',
    createdAt: 3,
    text: 'The third price should be €19.',
    meta: {
        happierStructuredInputV1: {
            v: 1,
            composerAttachments: [{
                v: 1,
                instanceId: 'selection-1',
                attachment: { pluginId, localId: 'office-selection' },
                key: 'Prices-B4-B9',
                value: {},
                presentation: {
                    label: 'Prices, B4 to B9',
                    typeLabel: 'Office selection',
                    openFile: {
                        kind: 'workspace_file',
                        workspaceId: 'clay',
                        machineId: 'computer',
                        path: '/projects/clay/shop/suppliers/prices.xlsx',
                        filePosition: { pluginId, position: { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' } },
                    },
                },
            }],
        },
    },
};
const reducerState = createReducer();
reducerState.localIds.set('sent-price', sent.id);
const transcript = { reducerState, messagesById: { [sent.id]: sent } };

function resolve(session: Parameters<typeof readActiveOfficeSelectionMessage>[0], messages: typeof transcript | undefined, target = file) {
    return resolveActiveOfficeSelectionFile(readActiveOfficeSelectionMessage(session, messages), target);
}

describe('active Office selection for an open File', () => {
    it('uses the admitted request and names the sheet for that exact file', () => {
        expect(resolve(active, transcript)).toBe('Prices');
        expect(resolve(active, transcript, { ...file, path: 'prices.xlsx' })).toBeNull();
        expect(resolve(active, transcript, { ...file, workspaceId: 'other-checkout' })).toBeNull();
        expect(resolve(active, transcript, { ...file, machineId: 'other-computer' })).toBeNull();
    });

    it('clears status when the turn ends or another request owns the active turn', () => {
        expect(resolve({ ...active, latestTurnStatus: 'completed' }, transcript)).toBeNull();
        expect(resolve({ ...active, latestTurnId: 'other-turn' }, transcript)).toBeNull();
    });

    it('keeps the file quiet until the active request has arrived in the transcript', () => {
        expect(resolve(active, undefined)).toBeNull();
    });
});
