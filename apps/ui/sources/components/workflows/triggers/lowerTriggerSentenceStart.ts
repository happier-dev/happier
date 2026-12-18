import { getPreferredLanguage } from '@/text';

/**
 * The one helper that lowers text continuing a sentence ("…and every day at 09:00", "When a session finishes
 * a turn"). It is for Happier's own sentences and the steps a person wrote: letters can't tell a name ("Slack",
 * "Linear"), so a declared Event title comes through `formatDeclaredEventSentenceTitle`. An acronym or a first word
 * with another capital ("MCP", "PR") and "I" keep theirs.
 */
export function lowerTriggerSentenceStart(text: string): string {
    return /^(?!I\s)\p{Lu}(?:\p{Ll}[^\p{Lu}\s]*(?:\s|$)|\s\p{Ll})/u.test(text)
        ? text.charAt(0).toLocaleLowerCase(getPreferredLanguage()) + text.slice(1) : text;
}
