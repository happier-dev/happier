import { resolveSessionSectionChoiceLabels, type SessionSection } from './sections';

/** The chooser tree provides context through its levels. */
export function readSessionSectionChoiceLabels(
    sections: readonly SessionSection[], serverId: string, unavailableLabel: string,
): ReadonlyMap<string, string> {
    return resolveSessionSectionChoiceLabels(sections.filter(section => section.address.serverId === serverId), { unavailableLabel });
}
