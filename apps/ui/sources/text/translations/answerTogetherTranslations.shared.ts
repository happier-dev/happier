/**
 * Several questions answered in one go: one at a time, then every answer once more before they go out. `count` is always
 * a number of questions; `name` is the Session that asked.
 */
export type AnswerTogetherCopy = Readonly<{
    open: string;
    resume: string;
    /** The selection bar's verb. */
    together: string;
    title: (params: { count: number }) => string;
    subtitle: string;
    position: (params: { current: number; total: number }) => string;
    openAsker: (params: { name: string }) => string;
    change: (params: { name: string }) => string;
    arrived: (params: { count: number }) => string;
    addArrived: string;
    skip: string;
    next: string;
    check: string;
    checkSubtitle: (params: { ready: number; open: number }) => string;
    staysOpen: (params: { count: number }) => string;
    skipped: string;
    notAnswered: string;
    include: string;
    waiting: string;
    replaced: string;
    kept: string;
    notConfirmed: string;
    failed: string;
    doneTitle: (params: { sent: number; total: number }) => string;
    doneSubtitle: (params: { waiting: number; left: number }) => string;
    /** A selection verb that fits some of the selected rows. */
    someOf: (params: { label: string; fits: number; total: number }) => string;
    selectAll: string;
    selectNone: string;
    /** One answer to several questions at once, in the person's own words. */
    say: string;
    sayPlaceholder: string;
    sayHint: string;
    sayWho: string;
    /** What the chosen adviser gets, in the person's name; its answer must stay one per numbered question. */
    sayLine: (params: { words: string }) => string;
}>;

export function createAnswerTogetherTranslations(copy: AnswerTogetherCopy) {
    return { answerTogether: copy };
}
