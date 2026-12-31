import { actionPresentationTranslations } from '@/text/translations/actionPresentationTranslations';
import { createRolesTranslationsEnglish } from '@/text/translations/rolesTranslations.shared';
import { en as workflowPreview } from '@/text/translations/workflowPreviewTranslations.shared';
import { workflowTranslationsEnglish } from '@/text/translations/workflowTranslations.shared';

const roles = createRolesTranslationsEnglish('').en;

/**
 * The words a public page's viewers read. The page is English and ships on its own, so the public build
 * resolves `@/text` here instead of the app's catalog; the real one is many times the page. A key outside
 * this set shows itself, which the parity test and the browser journey both catch.
 */
export const en = {
    common: { yes: 'Yes', no: 'No', copy: 'Copy', copied: 'Copied' },
    items: { failedToCopyToClipboard: 'Failed to copy to clipboard' },
    executionRuns: { newRun: { permissionModes: { readOnly: 'Read-only', default: 'Default' } } },
    automations: { detail: { runMeta: { cause: { pluginEvent: 'Event' } } } },
    workflows: workflowTranslationsEnglish.en,
    workflowPreview,
    // A step run by a built-in role names it; any other is only called a role.
    roles: { rail: { title: roles.rail.title }, builtInNames: roles.builtInNames, settings: { secondOpinionTitle: roles.settings.secondOpinionTitle } },
    actionPresentation: actionPresentationTranslations.en,
};

/** The language the page is written in, whatever the reader's device prefers. */
export function getPreferredLanguage(): 'en' {
    return 'en';
}

export function usePreferredLanguage(): 'en' {
    return getPreferredLanguage();
}

export function getTranslationValue(key: string): unknown {
    return key.split('.').reduce<unknown>(
        (node, part) => (typeof node === 'object' && node !== null ? Reflect.get(node, part) : undefined), en);
}

export function t(key: string, params?: Readonly<Record<string, unknown>>): string {
    const value = getTranslationValue(key);
    return typeof value === 'function' ? String(value(params)) : typeof value === 'string' ? value : key;
}
