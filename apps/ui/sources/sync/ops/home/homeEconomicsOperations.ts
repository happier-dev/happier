import {
    HomeEconomicsFixedCostsApplyResultV1Schema,
    HomeEconomicsFixedCostsV1AnswerSchema,
    HomeEconomicsRatesV1AnswerSchema,
    type HomeEconomicsFixedCostsApplyInputV1,
    type HomeEconomicsRatesApplyInputV1,
} from '@happier-dev/protocol/home/economics';
import {
    HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1,
    HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1,
    HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1,
    HOME_ECONOMICS_RATES_READ_ACTION_ID_V1,
} from '@happier-dev/protocol/home/governance';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { queryHomeGovernanceAction } from './homeGovernanceActionExecution';
import { mutateHomeGovernanceForValue } from './homeGovernanceOperations';

export function readHomeEconomicsRates(scope: ServerAccountScope, signal: AbortSignal) {
    return queryHomeGovernanceAction({
        scope, signal, actionId: HOME_ECONOMICS_RATES_READ_ACTION_ID_V1, input: {},
        parse: value => HomeEconomicsRatesV1AnswerSchema.safeParse(value),
    });
}

export function applyHomeEconomicsRates(scope: ServerAccountScope, input: HomeEconomicsRatesApplyInputV1) {
    return mutateHomeGovernanceForValue({
        scope, actionId: HOME_ECONOMICS_RATES_APPLY_ACTION_ID_V1, input, approval: 'surface_confirmed',
        parse: value => HomeEconomicsRatesV1AnswerSchema.safeParse(value),
    });
}

/** The month's fixed and acquisition costs as entered, each with the id a later edit or removal names. */
export function readHomeEconomicsFixedCosts(scope: ServerAccountScope, monthKey: string, signal: AbortSignal) {
    return queryHomeGovernanceAction({
        scope, signal, actionId: HOME_ECONOMICS_FIXED_COSTS_READ_ACTION_ID_V1, input: { monthKey },
        parse: value => HomeEconomicsFixedCostsV1AnswerSchema.safeParse(value),
    });
}

/** Sets or removes one fixed cost by its id; repeating the same set changes nothing. */
export function applyHomeEconomicsFixedCost(scope: ServerAccountScope, input: HomeEconomicsFixedCostsApplyInputV1) {
    return mutateHomeGovernanceForValue({
        scope, actionId: HOME_ECONOMICS_FIXED_COSTS_APPLY_ACTION_ID_V1, input, approval: 'surface_confirmed',
        parse: value => HomeEconomicsFixedCostsApplyResultV1Schema.safeParse(value),
    });
}
