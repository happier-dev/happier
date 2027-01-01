type Name = Readonly<{ name: string }>;
type Words = Readonly<{ text: string }>;

/** "Record from here" in a test: the button, the page it records on, and what each recorded step is called (QA lab `record`). */
export type RecordFromHereCopy = Readonly<{
    action: string;
    keep: string;
    notSaved: string;
    recording: string;
    step: string;
    does: string;
    checks: string;
    start: string;
    fresh: string;
    hint: string;
    starting: string;
    opening: string;
    stoppedAt: (params: Readonly<{ step: string }>) => string;
    notStarted: string;
    /** The last press or key did nothing on the page. */
    missed: string;
    /** The step the new ones belong after was deleted meanwhile. */
    gone: string;
    goneReason: string;
    /** What Undo names. */
    history: string;
    runTitle: (params: Name) => string;
    /** Why the button is off. */
    obstacle: Readonly<{ cleanup: string; answers: string; nested: string; ownBrowser: string; noProject: string }>;
    click: (params: Name) => string;
    clickUnnamed: string;
    type: (params: Words) => string;
    clear: string;
    typeSecret: (params: Name) => string;
    typeSecretUnnamed: string;
    typeUnread: (params: Name) => string;
    typeUnreadUnnamed: string;
    press: (params: Readonly<{ key: string }>) => string;
    /** A check: the field holds this. */
    says: (params: Words) => string;
    /** A check: the page shows this. */
    shows: (params: Words) => string;
}>;

export function createRecordFromHereTranslations(copy: RecordFromHereCopy): Readonly<{ recordFromHere: RecordFromHereCopy }> {
    return { recordFromHere: copy };
}
