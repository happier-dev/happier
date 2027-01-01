type Name = Readonly<{ name: string }>;

/** "Keep it as a Bot?": what a chat keeps when it becomes a Bot. The parts are joined as one list, `history` first. */
export type KeepAsBotCopy = Readonly<{
    title: string;
    body: string;
    name: string;
    anotherFace: string;
    /** What the drawn paper says to somebody who can't see it. */
    paper: string;
    /** On the paper, in the dashed box: the part that is different each time. */
    nextAsk: string;
    stays: string;
    staysBody: (params: Readonly<{ /** Already joined as a list. */ parts: string }>) => string;
    history: string;
    instructions: string;
    project: (params: Name) => string;
    folder: (params: Name) => string;
    crew: (params: Name) => string;
    ownCrew: string;
    subagents: string;
    follows: string;
    newEachTime: string;
    newBody: string;
    leftOut: string;
    leftOutBody: string;
    sendsNothing: string;
    make: string;
}>;
