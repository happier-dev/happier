import { getPreferredLanguage } from './preferredLanguage';

/** Keeps one built value for the active language, so a list of translated rows is rebuilt only after the language changes. */
export function memoizeForLanguage<T>(create: () => T): () => T {
    let built: Readonly<{ language: string; value: T }> | null = null;
    return () => {
        const language = getPreferredLanguage();
        if (built?.language !== language) built = { language, value: create() };
        return built.value;
    };
}
