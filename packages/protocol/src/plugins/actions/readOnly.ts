import { evaluateInputPredicate } from '../../inputs/inputPredicates.js';
import type { PluginActionContributionV2 } from './v2.js';

/** Discovery treats input-dependent reads as potential effects. */
export function projectPluginActionReadOnlySideEffectClass(
    readOnly: PluginActionContributionV2['readOnly'],
): 'read' | 'external' | undefined {
    if (readOnly === undefined) return undefined;
    return readOnly === true ? 'read' : 'external';
}

/** What a plugin Action does, from its declaration: discovery, Read only and the Action picker all read this. */
export function projectPluginActionSideEffectClass(
    declaration: Partial<Pick<PluginActionContributionV2, 'readOnly' | 'dangerLevel'>>,
): 'read' | 'write' | 'external' | 'danger' | undefined {
    const declared = projectPluginActionReadOnlySideEffectClass(declaration.readOnly);
    if (declared) return declared;
    switch (declaration.dangerLevel) {
        case 'writesLocal':
        case 'writesRemote': return 'write';
        case 'externalSideEffect': return 'external';
        case 'destructive': return 'danger';
        default: return undefined;
    }
}

/** Read authority is explicit and input-sensitive; `safe` also covers non-read effects. */
export function pluginActionDeclarationIsReadOnlyForInput(
    declaration: Pick<PluginActionContributionV2, 'readOnly'>,
    input: unknown,
): boolean {
    return declarationHoldsForInput(declaration.readOnly, input);
}

/** Whether this call changes something that belongs to the Account it runs as. An Action that declares nothing doesn't. */
export function pluginActionDeclarationChangesAccountForInput(
    declaration: Partial<Pick<PluginActionContributionV2, 'changesAccount'>>,
    input: unknown,
): boolean {
    return declarationHoldsForInput(declaration.changesAccount, input);
}

/** Whether this call answers with the Account's own content from outside the asking Session's Project. */
export function pluginActionDeclarationReadsAccountContentForInput(
    declaration: Partial<Pick<PluginActionContributionV2, 'readsAccountContent'>>,
    input: unknown,
): boolean {
    return declarationHoldsForInput(declaration.readsAccountContent, input);
}

/** Whatever the input, this Action is the Account's own: a Saved Secret chosen in a Workflow isn't what decides it. */
export function pluginActionDeclarationAlwaysNeedsAccountOwner(
    declaration: Readonly<{ changesAccount?: unknown; readsAccountContent?: unknown; [field: string]: unknown }>,
): boolean {
    return declaration.changesAccount === true || declaration.readsAccountContent === true;
}

function declarationHoldsForInput(fact: PluginActionContributionV2['readOnly'], input: unknown): boolean {
    return fact === true || typeof fact === 'object' && fact !== null && evaluateInputPredicate(fact, input);
}
