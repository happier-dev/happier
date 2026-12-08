import {
    HomeEconomicsRatesV1Schema,
    type HomeEconomicsRatesApplyInputV1,
} from '@happier-dev/protocol/home/economics';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { queryHomeGovernanceAction } from './homeGovernanceActionExecution';
import { mutateHomeGovernanceForValue } from './homeGovernanceOperations';

export function readHomeEconomicsRates(scope: ServerAccountScope, signal: AbortSignal) {
    return queryHomeGovernanceAction({
        scope, signal, actionId: 'home.economics.rates.read', input: {},
        parse: value => HomeEconomicsRatesV1Schema.safeParse(value),
    });
}

export function applyHomeEconomicsRates(scope: ServerAccountScope, input: HomeEconomicsRatesApplyInputV1) {
    return mutateHomeGovernanceForValue({
        scope, actionId: 'home.economics.rates.apply', input, approval: 'surface_confirmed',
        parse: value => HomeEconomicsRatesV1Schema.safeParse(value),
    });
}
