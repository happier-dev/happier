import { describe, expect, it } from 'vitest';
import { requireMachineRequesterCustodyAccessV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readMachineIdentityFields } from './normalizePlainMachineRow';

describe('retained Machine identity custody', () => {
    it.each([undefined, null, 'future-class', 42, {}])('withdraws retained Full custody when the next class is %s', accessClass => {
        const previous = readMachineIdentityFields({ accessClass: 'full', kind: 'persistent' });
        expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', machine: previous })).toBe('deliver');

        // Historical-content retention overlays fresh identity onto opened content.
        const retained = { ...previous, ...readMachineIdentityFields({ accessClass, kind: 'persistent' }) };
        expect(() => requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', machine: retained }))
            .toThrow(expect.objectContaining({ code: 'access_denied' }));
    });
});
