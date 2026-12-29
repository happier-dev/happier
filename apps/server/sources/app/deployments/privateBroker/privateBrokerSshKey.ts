import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import type { BrokerMachineRepairScopeV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';

import { createHostedSshKeyPairFromSeed } from '@/app/workers/hostedServerSshKeys';

export function deriveBrokerSshKey(
    settings: Readonly<{ brokerId: string; rentalReceiptSeed?: Uint8Array }>,
    { homeId, accountId, machineId }: BrokerMachineRepairScopeV1,
    purpose: 'rental-login' | 'rental-host' | 'enrolment-login',
) {
    if (!settings.rentalReceiptSeed) return null;
    const domains = {
        'rental-login': 'Happier Broker Rental SSH login v1',
        'rental-host': 'Happier Broker Rental SSH host v1',
        'enrolment-login': 'Happier Broker Enrolment SSH login v1',
    } as const;
    const seed = deriveKey(settings.rentalReceiptSeed, domains[purpose], [settings.brokerId, homeId, accountId, machineId]);
    try {
        return createHostedSshKeyPairFromSeed(seed);
    } finally {
        seed.fill(0);
    }
}
