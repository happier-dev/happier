import {
    HomeEconomicsFixedCostsApplyResultV1Schema,
    HomeEconomicsFixedCostsV1Schema,
    HomeEconomicsRatesV1Schema,
    type HomeEconomicsFixedCostsApplyInputV1,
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

/** The month's fixed and acquisition costs as entered, each with the id a later edit or removal names. */
export function readHomeEconomicsFixedCosts(scope: ServerAccountScope, monthKey: string, signal: AbortSignal) {
    return queryHomeGovernanceAction({
        scope, signal, actionId: 'home.economics.fixedCosts.read', input: { monthKey },
        parse: value => HomeEconomicsFixedCostsV1Schema.safeParse(value),
    });
}

/** Sets or removes one fixed cost by its id; repeating the same set changes nothing. */
export function applyHomeEconomicsFixedCost(scope: ServerAccountScope, input: HomeEconomicsFixedCostsApplyInputV1) {
    return mutateHomeGovernanceForValue({
        scope, actionId: 'home.economics.fixedCosts.apply', input, approval: 'surface_confirmed',
        parse: value => HomeEconomicsFixedCostsApplyResultV1Schema.safeParse(value),
    });
}
