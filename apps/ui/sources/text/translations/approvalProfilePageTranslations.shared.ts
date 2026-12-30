import { fillTranslation, type CountedTranslation } from './fillTranslation';

/**
 * One approval profile's page (Settings → Actions → a profile): its own rules, what every other Action does, its unsaved
 * edits, and how a new profile starts (lab mcp-connect-1212 r4 `p-*`, r5 `n-*`).
 */
export type ApprovalProfilePageCopy = Readonly<{
    sectionDescription: string;
    offDescription: string;
    inheritDescription: string;
    readOnlyDescription: string;
    actionsTitle: string;
    actionsDescription: string;
    exceptionsTitle: string;
    exceptionsDescription: string;
    addActions: string;
    addReads: string;
    emptyTitle: string;
    emptyBody: string;
    emptyExceptionsTitle: string;
    emptyExceptionsBody: string;
    defaultTitle: string;
    defaultOff: string;
    defaultOffDescription: CountedTranslation;
    defaultInherit: string;
    defaultInheritDescription: string;
    remove: string;
    resetOff: string;
    resetInherit: string;
    onlyListed: string;
    addTitle: string;
    addOffSubtitle: string;
    addInheritSubtitle: string;
    unsaved: string;
    added: string;
    changed: string;
    reset: string;
    defaultChanged: string;
    conflictTitle: string;
    conflictBody: string;
    widenTitle: string;
    widenTitleCount: CountedTranslation;
    widenConnectionsNamed: string;
    widenBody: string;
    widenNamesMore: string;
    widenDefault: string;
    widenConfirm: string;
    createTitle: string;
    createSubtitle: string;
    createSubmit: string;
    startSelected: string;
    startSelectedDescription: string;
    /** The built-in profile external triggers run under, by the name a person reads. */
    externalRestrictedTitle: string;
    /** An approval names a profile this device can't read: say so plainly. */
    unreadableProfile: string;
    startAccount: string;
    startAccountDescription: string;
    startReadOnly: string;
    startReadOnlyDescription: string;
    startCopy: string;
    startCopyDescription: string;
    copyFrom: string;
    affects: string;
    stopsEmbeds: string;
    stopsEmbedsTitle: CountedTranslation<{ names: string }>;
    stopsEmbedsAfter: string;
    staysConnected: CountedTranslation<{ names: string }>;
    stopsEmbedsUnknown: string;
    widenConnections: string;
    saveAsTitle: string;
    saveAsSubtitle: string;
    saveAsWholeGroups: string;
    editNamed: string;
}>;

export function createApprovalProfilePageTranslations(copy: ApprovalProfilePageCopy) {
    return {
        approvalProfilePage: {
            ...copy,
            editNamed: fillTranslation<{ name: string }>(copy.editNamed),
            affects: fillTranslation<{ count: number }>(copy.affects),
            stopsEmbeds: fillTranslation<{ names: string; count: number }>(copy.stopsEmbeds),
            addReads: fillTranslation<{ count: number }>(copy.addReads),
            emptyBody: fillTranslation<{ name: string }>(copy.emptyBody),
            emptyExceptionsBody: fillTranslation<{ name: string }>(copy.emptyExceptionsBody),
            onlyListed: fillTranslation<{ count: number }>(copy.onlyListed),
            addTitle: fillTranslation<{ name: string }>(copy.addTitle),
            widenConnectionsNamed: fillTranslation<{ names: string }>(copy.widenConnectionsNamed),
            added: fillTranslation<{ count: number }>(copy.added),
            changed: fillTranslation<{ count: number }>(copy.changed),
            reset: fillTranslation<{ count: number }>(copy.reset),
            widenBody: fillTranslation<{ names: string; profile: string }>(copy.widenBody),
            widenNamesMore: fillTranslation<{ names: string; count: number }>(copy.widenNamesMore),
            startReadOnlyDescription: fillTranslation<{ count: number }>(copy.startReadOnlyDescription),
        },
    } as const;
}
