


export const committedMessageActionTranslationsEnglish = { "en": {
        "committedMessageActions": {
            "readAloud": "Read aloud",
            "copy": "Copy",
            "fork": "Fork",
            "rollback": "Rollback",
            "pin": "Pin",
            "savePrompt": "Save as prompt",
            "plugins": "Plugin actions",
            "composerButton": "Prompt library button",
            "composerHint": "Your saved prompts and what you sent, beside dictation. The / menu still lists Prompts… when it is off.",
            "name": "Name",
            "shortcut": "/ shortcut",
            "savedOpen": "Saved to Library · Open",
            "shortcutNotSaved": "The prompt was saved, but its shortcut could not be saved. Open it in the Library to add a shortcut.",
            "wrongAccount": "Switch to this session’s Home before saving its prompt.",
            "savedHintFavorite": "Goes to your library, starred.",
            "savedHint": "Goes to your library.",
            "addShortcut": "Add a / shortcut",
            "shortcutPlaceholder": "shortcut",
            "savedToLibrary": "Saved to Library",
            "savePromptHint": "Reuse it from the prompt library",
            "copyHint": "The message’s text, ready to paste.",
            "forkHint": "A new session that continues from that message.",
            "rollbackHint": "Return the workspace to how it was before a message.",
            "pinHint": "Keep messages in reach. Existing pins stay when this is off.",
            "savePromptSettingHint": "Turn something you sent into a prompt you can reuse.",
            "pluginsHint": "Actions your plugins add under messages.",
            "showActions": "Show message actions",
            "react": "Add reaction",
            "reactions": "Reactions",
            "moreReactions": "More reactions",
            "reactionsAll": "All",
            "removeOwnReaction": "Press your reaction to remove it",
            "changeOwnReaction": ({ reaction }: { reaction: string }) => `Change reaction ${reaction}`,
            "reactionFailed": "Your reaction couldn’t be saved. Try again.",
            "reactionWakeDeliveryUnknown": "Your reaction was removed, but the agent may already have received it.",
            "reacted": ({ emoji, actor, changedFrom }: { emoji: string; actor?: string; changedFrom?: string }) => `${changedFrom ? (actor ? `${actor} changed their reaction to` : 'You changed your reaction to') : (actor ? `${actor} reacted` : 'You reacted')} ${emoji}${changedFrom ? ` · was ${changedFrom}` : ''}`,
            "reactedToMessage": ({ emoji, quote, actor, changedFrom }: { emoji: string; quote: string; actor?: string; changedFrom?: string }) => `${changedFrom ? (actor ? `${actor} changed their reaction to` : 'You changed your reaction to') : (actor ? `${actor} reacted` : 'You reacted')} ${emoji} to “${quote}”${changedFrom ? ` · was ${changedFrom}` : ''}`
        }
    } };
