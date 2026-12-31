type Version = (params: { version: number }) => string;
type Reader = (params: { name: string; version: number }) => string;

/** A saved Document that somebody checks: who read which version, what they found in the text, and what is asked for. */
export type DocumentReviewCopy = Readonly<{
    /** The one way in, on a Document and beside a version nobody has checked. */
    have: string;
    checked: Reader;
    /** In a list: the newest version was made after the last check. */
    nobodyChecked: Version;
    /** `count`: how many read it at once. */
    reading: (params: { name: string; count: number; version: number }) => string;
    /** A check that didn't end well: who and which version, before what happened. */
    readOf: Reader;
    nothingFound: string;
    see: Version;
    open: string;
    /** A finding whose sentence reads differently in the version on screen: what it said when it was read. */
    saidBefore: (params: { text: string }) => string;
    /** A finding whose sentence the version on screen no longer has. */
    gone: Version;
    /** A finding that isn't about one sentence. */
    wholeDocument: string;
    left: string;
    /** The version that is read, in the start sheet. */
    versionField: string;
    newestVersion: Version;
    /** How the prepared message starts; the findings follow as a list. */
    askMessage: (params: { count: number; title: string }) => string;
    askTo: (params: { session: string }) => string;
    asked: (params: { session: string }) => string;
    /** What was read, in the list of reviews. */
    subject: string;
    startHint: string;
    /** What the readers are asked when the person writes nothing of their own. */
    instructions: string;
    /** The same readers on a later version. */
    newRound: Version;
    /** Without a Session the text came from, the message opens in a new one. */
    askNew: string;
    /** What a reader found in the version on screen; `count` is what the person hasn't left as it is. */
    found: (params: { name: string; count: number }) => string;
    nothingToAdd: (params: { name: string }) => string;
    /** Everything that was found is left as it is. */
    nothingElse: string;
    inVersion: (params: { version: number; age: string }) => string;
    notThisOne: Reader;
    nobodyYet: string;
    freshReader: string;
    readingHint: string;
    /** The sentence reads differently, and a reader has been over this version since. */
    putRight: string;
    fix: (params: { count: number }) => string;
    askPlaceholder: string;
    askSend: string;
    readText: string;
}>;

export function createDocumentReviewTranslations(copy: DocumentReviewCopy) {
    return { documentReview: copy };
}
