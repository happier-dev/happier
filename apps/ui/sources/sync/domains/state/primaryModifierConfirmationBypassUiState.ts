import { z } from 'zod/mini';
import { createPersistentUiState, UiStatePersistenceError } from './persistentUiState';

export const retainedPrimaryModifierConfirmationBypassKey = 'primaryModifierConfirmationBypassAcknowledged';
const acknowledgedKey = 'acknowledged';
const AcknowledgmentSchema = z.boolean();
const acknowledgments = createPersistentUiState('primary-modifier-confirmation-bypass-v1',
    value => value === true, { syncWebKeys: true });

export function readPrimaryModifierConfirmationBypassAcknowledgment(): boolean {
    return acknowledgments.read(acknowledgedKey) === true;
}

export function acknowledgePrimaryModifierConfirmationBypass(): void {
    try {
        acknowledgments.set(acknowledgedKey, true);
    } catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[ui-state] Modifier bypass acknowledgment could not be saved.');
    }
}

export function migratePrimaryModifierConfirmationBypassFromSettings(settings: unknown): unknown {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
    const record = settings as Record<string, unknown>;
    const acknowledgment = record[retainedPrimaryModifierConfirmationBypassKey];
    if (!Object.hasOwn(record, retainedPrimaryModifierConfirmationBypassKey) || typeof acknowledgment !== 'boolean') return settings;
    if (acknowledgment && acknowledgments.readStrict(acknowledgedKey, value => AcknowledgmentSchema.parse(value)) === undefined) {
        acknowledgments.set(acknowledgedKey, true);
    }
    const { [retainedPrimaryModifierConfirmationBypassKey]: _legacy, ...retained } = record;
    return retained;
}
