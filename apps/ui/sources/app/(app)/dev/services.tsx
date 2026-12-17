import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ServicesSpecimen, type ServicesSpecimenStartFailure, type ServicesSpecimenTemporaryState } from '@/components/dev/services/ServicesSpecimen';

/**
 * Dev-only: the session's Local services pane with the lab's data. `?phone=1` renders the phone width;
 * `?scan=denied` shows the scan warning for a Project root the daemon cannot read; `?remote=1` is
 * the pane seen from a device with no private route to the Machine's previews (services lab R); `?ports=own|unavailable`
 * adds the checkout's own ports line and a service with a terminal (lab L8); `?availability=server_disabled|unsupported|unknown`
 * is a Home that does not offer Local services; `?startFailure=port_in_use|process_exited|runtime_unavailable` makes Start fail with
 * that retained establishment cause. Use `?temporary=choose|occupied|stopped|publicAddress` for address offers, connector exit and a Home with a public address.
 */
export default function ServicesDevScreen() {
    const params = useLocalSearchParams<{ phone?: string; scan?: string; remote?: string; ports?: string; availability?: string; startFailure?: string; temporary?: string }>();
    const startFailure = params.startFailure === 'port_in_use' || params.startFailure === 'process_exited' || params.startFailure === 'runtime_unavailable'
        ? params.startFailure satisfies ServicesSpecimenStartFailure : undefined;
    const availability = params.availability === 'server_disabled' || params.availability === 'unsupported' || params.availability === 'unknown'
        ? params.availability : undefined;
    const temporary = params.temporary === 'choose' || params.temporary === 'occupied' || params.temporary === 'stopped' || params.temporary === 'publicAddress'
        ? params.temporary satisfies ServicesSpecimenTemporaryState : undefined;
    return <ServicesSpecimen phone={params.phone === '1'} {...(params.scan === 'denied' ? { scan: 'denied' as const } : {})}
        remote={params.remote === '1'}
        {...(params.ports === 'own' || params.ports === 'unavailable' ? { ports: params.ports } : {})}
        {...(availability ? { availability } : {})} {...(startFailure ? { startFailure } : {})} {...(temporary ? { temporary } : {})} />;
}
