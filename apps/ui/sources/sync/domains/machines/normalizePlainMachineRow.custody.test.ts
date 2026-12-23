import { describe, expect, it } from 'vitest';
import { requireMachineRequesterCustodyAccessV1 } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readMachineIdentityFields } from './normalizePlainMachineRow';

describe('retained Machine identity custody', () => {
    it.each([undefined, null, 'future-class', 42, {}])('withdraws retained Full custody when the next class is %s', async accessClass => {
        const previous = readMachineIdentityFields({ accessClass: 'full', kind: 'persistent' });
        await expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', accountEncryptionMode: 'plain', machine: previous })).resolves.toBe('deliver');

        // Historical-content retention overlays fresh identity onto opened content.
        const retained = { ...previous, ...readMachineIdentityFields({ accessClass, kind: 'persistent' }) };
        await expect(requireMachineRequesterCustodyAccessV1({ requesterAccountId: 'requester', accountEncryptionMode: 'plain', machine: retained }))
            .rejects.toMatchObject({ code: 'access_denied' });
    });
});
