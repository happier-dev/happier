import { createDeleteManyRetentionRule } from './createDeleteManyRetentionRule';

/** This Home's audit trail: Cloud retains 365 days; self-hosted Homes retain it unless configured. */
export function createHomeAdministrationEventRetentionRule() {
    return createDeleteManyRetentionRule({
        id: 'homeAdministrationEvents',
        modelName: 'homeAdministrationEvent',
        primaryField: 'id',
        cutoffField: 'at',
    });
}
