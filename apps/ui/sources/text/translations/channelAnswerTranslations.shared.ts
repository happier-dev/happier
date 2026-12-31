/** An agent's answer to somebody outside: held, sent, and allowed to go out without asking. */
export type Labels = Readonly<{
    to: (params: Readonly<{ name: string }>) => string;
    ready: string;
    from: (params: Readonly<{ account: string }>) => string;
    text: string;
    waits: string;
    waitsWhy: string;
    change: string;
    done: string;
    send: string;
    keep: string;
    sending: string;
    sent: string;
    sentAt: (params: Readonly<{ time: string }>) => string;
    byYou: string;
    byYouWhy: string;
    byItself: string;
    byItselfWhy: string;
    askFirst: string;
    takenBack: string;
    askFirstFailed: string;
    sentenceStays: string;
    notSent: string;
    kept: string;
    conversationChanged: string;
    why: string;
    /** Who sends, and the people the permission covers. */
    reach: (params: Readonly<{ account: string; people: string }>) => string;
    /** Stand in `reach` for a name that isn't known. */
    thisAccount: string;
    thisConversation: string;
    questionOpen: string;
    allow: string;
    keepAsking: string;
    allowed: string;
    keptAsking: string;
    failed: string;
    sentenceMissing: string;
    ownerOnly: string;
    whatItDoes: string;
    howItWorks: string;
    asksAll: string;
    asksExcept: (params: Readonly<{ name: string }>) => string;
    summaryAsks: string;
    summaryExcept: string;
}>;

export const channelAnswerTranslations = {
    en: {
        to: ({ name }) => `Answer to ${name}`,
        ready: "An answer is ready",
        from: ({ account }) => `From ${account}`,
        text: "Answer text",
        waits: "Waits for you",
        waitsWhy: "It goes out when you press Send.",
        change: "Change",
        done: "Done",
        send: "Send",
        keep: "Don't send",
        sending: "Sending",
        sent: "Sent",
        sentAt: ({ time }) => `Sent ${time}`,
        byYou: "Sent by you",
        byYouWhy: "It waited until you pressed Send.",
        byItself: "Sent by itself",
        byItselfWhy: "You let answers like this go out without asking.",
        askFirst: "Ask me first",
        takenBack: "You took that back. I ask you first again.",
        askFirstFailed: "That couldn't be changed. Answers may still go out by themselves.",
        sentenceStays: "It asks you first again, but the sentence is still in What it does. Try again to remove it.",
        notSent: "Not sent",
        kept: "You kept it here.",
        conversationChanged: "The conversation changed in the meantime, so this didn't go out. Ask for a new answer.",
        why: "I may then send without asking, and I decide which questions this covers. The others I still show you first.",
        reach: ({ account, people }) => `Only from ${account} to ${people}. A conversation linked later asks again.`,
        thisAccount: "this account",
        thisConversation: "this conversation",
        questionOpen: "That's saved, but the question couldn't be closed yet. Try again.",
        allow: "Allow it",
        keepAsking: "Keep asking",
        allowed: "You let these go out by themselves:",
        keptAsking: "I keep asking you before I send anything",
        failed: "That couldn't be saved, so nothing changed. Try again.",
        sentenceMissing: "Answers may go out by themselves now, but the sentence isn't in What it does yet. Try again.",
        ownerOnly: "Only the owner of this Bot can allow this.",
        whatItDoes: "What it does",
        howItWorks: "How it works",
        asksAll: "Asks you before it sends an answer to somebody.",
        asksExcept: ({ name }) => `Asks you before it sends an answer to somebody, except the answers you allowed. ${name} decides which ones those are.`,
        summaryAsks: "Asks you",
        summaryExcept: "Asks you, with exceptions",
    },
} as const satisfies Pick<Record<string, Labels>, 'en'>;
