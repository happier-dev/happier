import { fillTranslation } from './fillTranslation';

/**
 * The shared Action picker (lab mcp-connect-1212 r5 `x-cats`, `x-bulk`), in every host that chooses Actions. "Reads" and
 * "Changes" say what running an Action does; "Risky" is the Action's own danger mark.
 */
export type ActionPickerCopy = Readonly<{
    title: string;
    search: string;
    category: string;
    allCategories: string;
    reads: string;
    changes: string;
    risky: string;
    selected: string;
    selectAll: string;
    clear: string;
    undo: string;
    countOf: string;
    selectShown: string;
    selectedCount: string;
    riskyCount: string;
    laterStayOff: string;
    laterFollowAccount: string;
    noMatches: string;
    noneSelected: string;
    wholeGroups: string;
    wholeGroup: string;
    unlisted: string;
    accountOff: string;
    accountAsks: string;
    outsideLimit: string;
    askCount: string;
    showOnly: string;
    showAll: string;
    onlyInHappier: string;
    fromPlugins: string;
    doInHappier: string;
    details: string;
    effect: string;
    fromPlugin: string;
    actionId: string;
    personOnlyDetail: string;
    accountAnswers: string;
    someUsesInHappier: string;
    someUsesInHappierDetail: string;
    selectedInCategories: string;
    showRisky: string;
    /** The smaller headings inside a category that has more than one (`ACTION_SETTINGS_CATEGORY_SUBGROUPS`). */
    subgroups: Readonly<{
        session: Readonly<{ conversation: string; lifecycle: string; organization: string; access: string; execution: string }>;
        agents: Readonly<{ configuration: string; setup: string; voice: string }>;
        prompts: Readonly<{ prompts: string; memory: string }>;
        workflows: Readonly<{ workflows: string; automations: string }>;
        projects: Readonly<{ setup: string; execution: string }>;
        scm: Readonly<{ git: string; review: string }>;
        files: Readonly<{ files: string; code: string }>;
        artifacts: Readonly<{ artifacts: string; documents: string }>;
        boards: Readonly<{ boards: string; tasks: string }>;
        deployments: Readonly<{ deployments: string; data: string }>;
        localServices: Readonly<{ services: string; previews: string }>;
        machines: Readonly<{ connect: string; manage: string; access: string }>;
        homes: Readonly<{ homes: string; teams: string }>;
        account: Readonly<{ account: string; access: string; appSettings: string; plans: string }>;
        connections: Readonly<{ services: string; secrets: string; mcp: string }>;
        plugins: Readonly<{ management: string; development: string }>;
        browser: Readonly<{ control: string; automation: string }>;
        simulator: Readonly<{ simulator: string; computer: string }>;
        appearance: Readonly<{ workspace: string; appearance: string; shell: string }>;
        community: Readonly<{ community: string; publishing: string }>;
        diagnostics: Readonly<{ updates: string; diagnostics: string }>;
    }>;
}>;

export function createActionPickerTranslations(copy: ActionPickerCopy) {
    const counted = (template: string) => ({ count }: { count: number }) => template.replace('{count}', () => String(count));
    return {
        actionPicker: {
            ...copy,
            selectedInCategories: fillTranslation<{ count: number; categories: number }>(copy.selectedInCategories),
            details: fillTranslation<{ name: string }>(copy.details),
            askCount: fillTranslation<{ count: number }>(copy.askCount),
            countOf: ({ count, total }: { count: number; total: number }) =>
                copy.countOf.replace('{count}', () => String(count)).replace('{total}', () => String(total)),
            selectShown: counted(copy.selectShown),
            selectedCount: counted(copy.selectedCount),
            riskyCount: counted(copy.riskyCount),
        },
    } as const;
}
