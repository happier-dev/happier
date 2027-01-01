/**
 * What a changed Account key keeps going: the standing permissions a person ticks, what is paused afterwards, and what has
 * to be connected again. `names` and `signIns` are finished lists in the reader's language.
 */
export type StandingPermissionTranslation = Readonly<{
    chooseTitle: string;
    chooseBody: string;
    alreadyPaused: string;
    setUpAgainTitle: string;
    setUpAgainBody: string;
    anyWorkflow: string;
    anyEvent: string;
    anyComputer: string;
    apiKey: (params: Readonly<{ name: string }>) => string;
    anyApiKey: string;
    anyPerson: string;
    uses: (params: Readonly<{ signIns: string }>) => string;
    /** Stands in `uses` and `renews` when a sign-in has no name here. */
    savedSignIn: string;
    whenEventArrives: string;
    renews: (params: Readonly<{ signIns: string }>) => string;
    anyTime: string;
    startsComputer: string;
    savedSignInsTitle: string;
    pausedTitle: string;
    allowAgain: string;
    allowAll: string;
    setUp: string;
    saveAgain: string;
    gone: string;
    failed: string;
    listUnavailable: string;
    /** One quiet line in Account security while the last change is still on its way. */
    waitingTitle: string;
    waitingBody: string;
    undelivered: string;
    refused: string;
    /** Also appears when no account was ever connected with the earlier key, so it stays conditional. */
    formerKeyElsewhere: string;
    /** After an account was removed here while the service kept its access under another key. */
    accessMayRemain: string;
    reconnect: (params: Readonly<{ names: string; count: number }>) => string;
    reconnectUnnamed: (params: Readonly<{ count: number }>) => string;
    openAccounts: string;
    encryptionIsOn: string;
    encryptionIsOff: string;
    keyReplacedTitle: string;
    signInFirst: string;
    switchUnreachable: string;
    switchWaiting: string;
    rotateUnreachableTitle: string;
    rotateUnreachableBody: string;
    continueAnyway: string;
    /** Why something failed, also read by somebody who isn’t the owner. */
    pausedProblem: string;
}>;
