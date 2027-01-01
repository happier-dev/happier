


export type WorkflowValueReferenceCopy = {
    workspaceFolder: string;
    unavailableValue: string;
    sessionContext: (params: { turns: number }) => string;
    sessionContextCut: string;
    unreadableAnswer: string;
    tokensUsed: string;
    goalTokenBudget: string;
    goalRevision: string;
    failedStep: string;
    failureErrorCode: string;
    failureCause: string;
    trailingCount: (params: { source: string; value: string }) => string;
    stopCondition: string;
    stopConditionArm: (params: { arm: number }) => string;
    roundLimit: (params: { rounds: number }) => string;
    decision: string;
};

export const workflowValueReferenceTranslationsEnglish = { en: {
        workspaceFolder: 'Folder',
        unavailableValue: 'Unavailable value', sessionContext: ({ turns }: { turns: number }) => turns === 0 ? 'Session context' : turns === 1 ? 'Last session turn' : `Last ${turns} session turns`,
        sessionContextCut: 'Part of this conversation was left out because it was too long.', unreadableAnswer: 'This answer couldn’t be read.',
        tokensUsed: 'Tokens used', goalTokenBudget: 'Goal token budget', goalRevision: 'Goal revision',
        failedStep: 'Failed step', failureErrorCode: 'Error code', failureCause: 'Error details',
        trailingCount: ({ source, value }: { source: string; value: string }) => `${source} matching ${value} in a row`,
        stopCondition: 'Stop condition met', stopConditionArm: ({ arm }: { arm: number }) => `Stop condition ${arm} met`,
        roundLimit: ({ rounds }: { rounds: number }) => `Round limit reached · ${rounds} rounds`, decision: 'Decision',
    } };
