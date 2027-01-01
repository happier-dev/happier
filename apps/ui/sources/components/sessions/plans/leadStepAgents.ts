/** As many Agents stand in the step's menu itself; Bots and People follow them. */
const LEADING_AGENTS = 5;

type StepAgentOption = Readonly<{ id: string; sectionLabel?: string }>;

/**
 * The Agents a step's menu names itself, and those behind "More agents": what the plan says and what is chosen always
 * stand in the menu, then the first that can start here. An Agent under a section's title can't yet.
 */
export function leadStepAgents<Option extends StepAgentOption>(options: readonly Option[], named: readonly (string | null)[]): Readonly<{ leading: readonly Option[]; more: readonly Option[] }> {
    const kept = new Set(options.filter(({ id }) => named.includes(id)).map(({ id }) => id));
    for (const { id, sectionLabel } of options) {
        if (kept.size >= LEADING_AGENTS) break;
        if (!sectionLabel) kept.add(id);
    }
    const more = options.filter(({ id }) => !kept.has(id));
    // A row that opens one Agent takes the place of that Agent.
    if (more.length === 1 && !more[0]!.sectionLabel) return { leading: options, more: [] };
    return { leading: options.filter(({ id }) => kept.has(id)), more };
}
