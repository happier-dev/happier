/**
 * One thing (`count` 1: why did it happen) or several looked into together: one Session reads them, says what they have in common and proposes a reply for
 * each. `name` is who gets one reply, `names` is already a list in the reader's language.
 */
export type InvestigationCopy = Readonly<{
    /** The selection bar's verb. */
    open: string;
    /** Why the start waits for another choice. */
    notReady: string;
    /** What the person asked: the Session's first message, in words. */
    question: (params: { count: number }) => string;
    /** The finding when there is no common cause. */
    nothingInCommon: (params: { count: number }) => string;
    /** Opens a card's source, in the words it came with. */
    showSource: (params: { name: string }) => string;
    openSource: string;
    noProposal: string;
    write: string;
    replyTo: (params: { name: string }) => string;
    /** The words match none of the answers this question takes. */
    needsChoice: string;
    /** One reply to several questions, with nothing that says which words answer which. */
    needsNumbers: string;
    /** Why nobody waits for a reply any more, though nobody gave one. */
    goneWithdrawn: string;
    goneReplaced: string;
    goneReleased: string;
    takeOut: string;
    putBack: string;
    yours: (params: { name: string }) => string;
    questionStays: string;
    itStays: string;
    alreadyAnswered: (params: { time: string | null }) => string;
    /** Opened again: it has an answer, from here or from somewhere else. */
    answeredAt: (params: { time: string | null }) => string;
    notSent: string;
    wordsKept: string;
    sentAt: (params: { time: string }) => string;
    /** A source that takes no reply, only a look or its own choices. */
    noReply: string;
    each: string;
    oneLeft: string;
    sendIt: string;
    sendBoth: string;
    sendAll: (params: { count: number }) => string;
    outNow: (params: { names: string; count: number }) => string;
    outBefore: (params: { names: string; count: number }) => string;
    outAnswered: (params: { names: string; count: number }) => string;
    outYours: (params: { names: string; count: number }) => string;
    /** The group in the Inbox. */
    looks: (params: { agent: string; count: number }) => string;
    onlyReads: (params: { count: number }) => string;
    /** The group's reason when there is none; the finding itself says it in the Agent's own voice. */
    noReason: (params: { count: number }) => string;
    wrote: (params: { agent: string }) => string;
    nothingOut: string;
    lookAt: (params: { count: number }) => string;
    finished: (params: { agent: string; count: number }) => string;
    /** It ended without saying anything: it failed, or somebody stopped it. */
    unfinished: (params: { agent: string; count: number }) => string;
    openForWhy: string;
    openIt: string;
}>;

export function createInvestigationTranslations(copy: InvestigationCopy) {
    return { investigation: copy };
}
