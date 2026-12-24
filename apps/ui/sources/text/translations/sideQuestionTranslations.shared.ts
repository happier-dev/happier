/**
 * Side questions (`/btw`, lab btw-1129): the surface, its chip and its Settings rows. The product noun
 * is "side question"; a promoted one is a "side chat". `/btw` stays the token in every locale.
 */
export type SideQuestionCopy = Readonly<{
    /** The surface's accessible name; its visible title is the question itself. */
    accessibilityName: string;
    dismiss: string;
    stopAndDismiss: string;
    thinking: string;
    copy: string;
    addToMessage: string;
    continueAsSideChat: string;
    stop: string;
    askAgain: string;
    stopped: string;
    failed: string;
    offline: string;
    promoteFailed: string;
    /** The caption's context half: how the answering Run actually got the conversation (`sideQuestionContextMode`). */
    contextNativeFork: string;
    contextReplay: string;
    contextNone: string;
    /** The one fix beside a failure line; the question is kept. */
    tryAgain: string;
    signIn: string;
    changeRunner: string;
    /** "Add to message" while text in the answer is selected: the label says what will be added. */
    addSelectionToMessage: string;
    /** The live line before the Run's first output, then `thinking`. */
    readingConversation: string;
    /** The offline line when the Run's Machine has a name; `offline` otherwise. */
    offlineOn: (params: { machine: string }) => string;
    /** No computer of the person (or shared with them) is online to answer on. */
    noComputer: string;
    /** A Stop or Stop and dismiss that did not take, when its owner gave no typed sentence. */
    stopFailed: string;
    /** Bare `/btw`: the surface's own question field and its submit. */
    askPlaceholder: string;
    ask: string;
    settings: Readonly<{
        title: string;
        description: string;
        answeredBy: string;
        sameAsSession: string;
        sameAsSessionDescription: string;
        tools: string;
        startFrom: string;
        replaySizeLimit: string;
        fullTranscript: string;
        fullTranscriptOn: string;
        fullTranscriptOff: string;
        /** "Can read the full transcript" while Tools is No tools: the read tool cannot be offered. */
        fullTranscriptNoTools: string;
        /** Answered by: a specific engine instead of the Session's own forks only when it is that same route. */
        specificRunnerDescription: string;
    }>;
}>;

export function createSideQuestionTranslations(copy: SideQuestionCopy) {
    return { sideQuestion: copy };
}
