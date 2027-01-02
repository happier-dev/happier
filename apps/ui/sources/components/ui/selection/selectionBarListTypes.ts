/** One stable device-local placement address per list, shared by its entry points. */
export const SELECTION_BAR_LIST_TYPES = {
    sessions: 'sessions', transcript: 'transcript', sessionChooser: 'sessionChooser', codeSelection: 'codeSelection',
    discussions: 'discussions', inbox: 'inbox', workflows: 'workflows',
    artifacts: 'artifacts', results: 'results', accountStorage: 'accountStorage', profiles: 'profiles', apiTokens: 'apiTokens',
    reviewFindings: 'reviewFindings', reviewDecision: 'reviewDecision',
} as const;
export type SelectionBarListType = typeof SELECTION_BAR_LIST_TYPES[keyof typeof SELECTION_BAR_LIST_TYPES];
