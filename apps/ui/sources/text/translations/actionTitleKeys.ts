import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { TranslationKeyNoParams } from '../i18n';
import { actionPresentationTranslations } from './actionPresentationTranslations';

const actionTitleNamespace = 'actionPresentation.titles.';

export type ActionTitleKey = TranslationKeyNoParams;

/** Host catalog titles use their declaration's key when there is authored UI copy for it. */
export function resolveActionTitleKey(actionId: string): ActionTitleKey | null {
    const key = findActionSpec(actionId)?.titleKey;
    if (!key || (key.startsWith(actionTitleNamespace)
        && !Object.hasOwn(actionPresentationTranslations.en.titles, key.slice(actionTitleNamespace.length)))) return null;
    return key as ActionTitleKey;
}
