export type Labels = Readonly<{
    pastedText: (params: Readonly<{ number: number }>) => string;
    pasteInline: string;
    pasteInlineInstead: string;
    pasteConverted: string;
    pasteEmpty: string;
    pasteSaveChanges: string;
    imageNumber: (params: Readonly<{ number: number }>) => string;
    imageAccessibility: (params: Readonly<{ number: number; name: string }>) => string;
    attachmentRemoved: string;
    attachmentNotAvailableHere: string;
    attachmentNotAvailableHereDetail: string;
    open: string;
    removeFromMessage: string;
    kindSession: string;
    kindFolder: string;
    kindSkill: string;
    kindPlugin: string;
    kindWorkflow: string;
    kindWidget: string;
    unavailableDetail: string;
    removedDetail: string;
    hintMention: string;
    kindFile: string;
    tabAll: string;
    hintNextKind: string;
    noMatches: (params: Readonly<{ query: string }>) => string;
    nothingToMention: string;
    noMatchesDetail: string;
}>;

export const composerReferenceTranslations = {
    en: { pastedText: ({ number }) => `Pasted text #${number}`, pasteInline: "Paste inline", pasteInlineInstead: "Paste inline instead", pasteConverted: "Pasted as a text attachment", pasteEmpty: "Clipboard has no visible text", pasteSaveChanges: "Save changes", imageNumber: ({ number }) => `Image #${number}`, imageAccessibility: ({ number, name }) => `Image ${number}, ${name}`, attachmentRemoved: 'Attachment removed', attachmentNotAvailableHere: 'Attachment not available here', attachmentNotAvailableHereDetail: 'Nothing was sent. Remove the attachment from the message or add it again here.', open: 'Open', removeFromMessage: 'Remove from message', kindSession: 'Session', kindFolder: 'Folder', kindSkill: 'Skill', kindPlugin: 'Plugin', kindWorkflow: 'Workflow', kindWidget: 'Widget', unavailableDetail: 'Not available right now. It is sent as its name.', removedDetail: 'It is left out when you send. If it is on your other device, send from there.', hintMention: 'Mention', kindFile: "File", tabAll: "All", hintNextKind: "Next kind", noMatches: ({ query }) => `No matches for “${query}”`, nothingToMention: "Nothing to mention yet", noMatchesDetail: "Try another word, or drag the item here." },
} satisfies Pick<Record<string, Labels>, 'en'>;
