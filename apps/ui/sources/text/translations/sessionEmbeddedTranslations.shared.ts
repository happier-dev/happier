

export function translated(value: typeof en): typeof en { return value; }



export const en = {
    unavailable: 'This session isn’t available',
    respondInSession: 'Open the session to respond.',
    regionLabel: ({ title }: { title: string }) => `Session: ${title}`,
    /** The embedded new chat's line above the composer, before anything has been said. */
    newChatWelcome: 'What should we work on?',
    /** The site's settings refuse the visitor's new chat: who can help, never which setting or computer. */
    startRefused: 'This chat can’t be started here. Please ask the person who runs this site.',
    stoppedByPerson: 'Someone stopped this chat. They need to resume it before you can send a message.',
    /** A visitor's message that Home keeps until the owner starts the stopped computer. Never names that computer. */
    messageWaits: 'Nobody can answer right now. Your message is waiting.',
    nobodyCanAnswer: 'Nobody can answer right now. You can still write, and your message will wait.',
    /** A failed answer names no cause: only whether writing again can help. */
    answerFailed: 'The answer failed. You can write again.',
    answerFailedForNow: 'The answer failed. Try again later.',
    /** Why a visitor's chat is at rest: never who, which computer or a measurement. */
    endedIdle: 'This chat ended because nobody wrote for a while.',
    ended: 'This chat ended.',
};


export const sessionEmbeddedTranslationsEnglish = { en } as const;