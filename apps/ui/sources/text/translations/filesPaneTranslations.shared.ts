

export type FilesPaneTranslations = Readonly<{
    gallery: Readonly<{
        media: string;
        list: string;
        gallery: string;
        viewLabel: string;
        openBeside: string;
        openAsGallery: string;
        showAsList: string;
        up: string;
        unknownDay: string;
        otherFiles: (params: Readonly<{ count: number; names: string }>) => string;
        pictureCount: (params: Readonly<{ count: number }>) => string;
        folderCount: (params: Readonly<{ count: number }>) => string;
        truncated: (params: Readonly<{ count: string }>) => string;
        loadTheRest: string;
        emptyFolder: string;
        mediaEmptyTitle: string;
        mediaEmptyReason: string;
        attachPicture: string;
        mediaFailed: string;
        capturesUnreadable: string;
        showInChat: string;
        showInChatFailed: string;
        showInFiles: string;
        newestFirst: string;
        originAttached: string;
        originGenerated: string;
        originToolOutput: string;
        originCapture: string;
    }>;
    menu: Readonly<{
        openBeside: string;
        openWithBlame: string;
        wrap: string;
        background: string;
        raw: string;
        copyContents: string;
        revealInFiles: string;
        showBlame: string;
        hideBlame: string;
        copyPath: string;
        copyAbsolutePath: string;
        copyHappierLink: string;
        attachToMessage: string;
        saveAsArtifact: string;
        share: string;
        openInDefaultApp: string;
        showInFinder: string;
        showInExplorer: string;
        showInFileManager: string;
        restoreBeforeTurn: (params: Readonly<{ turn: number }>) => string;
        restoreBeforeTurnFallback: string;
        discardAllChanges: string;
        goToDefinition: string;
        showInfo: string;
        restartLanguageServices: string;
        goToTypeDefinition: string;
        goToImplementation: string;
        formatDocument: string;
        formatSelection: string;
        organizeImports: string;
        suggest: string;
        acceptCompletion: string;
        expandSelection: string;
        shrinkSelection: string;
        peekReferences: string;
        signatureHelp: string;
        formatOnSave: string;
        formatOnSaveDescription: string;
        inlayHints: string;
        inlayOff: string;
        inlayParameters: string;
        inlayAll: string;
        semanticHighlighting: string;
        semanticHighlightingDescription: string;
        renameSymbol: string;
        quickFix: string;
    }>;
    changedOnly: string;
    /** The tree's All | Changed view switch (lab FB1) and its accessible name. */
    showAll: string;
    showChanged: string;
    showLabel: string;
    showAllFiles: string;
    viewOptions: string;
    sizeAndDate: string;
    newMenu: string;
    newFile: string;
    newFolder: string;
    noChangedFilesTitle: string;
    noChangedFilesReason: string;
    rootErrorTitle: (params: Readonly<{ machine: string }>) => string;
    /** The folder itself was renamed or deleted on its computer. */
    rootMissingTitle: (params: Readonly<{ machine: string }>) => string;
    rootErrorTitleUnnamed: string;
    workspaceUnavailableReason: string;
    managedStoppedTitle: (params: Readonly<{ workspace: string }>) => string;
    managedStoppedReason: string;
    managedStoppedChangesReason: string;
    serverFolderTitle: string;
    serverFolderHelperNote: (params: Readonly<{ workspace: string }>) => string;
    serverFolderSearch: (params: Readonly<{ workspace: string }>) => string;
    serverFolderPreparing: string;
    serverFolderTrustAlreadyAnswered: string;
    serverFolderPrepareFailed: (params: Readonly<{ reason: string }>) => string;
    serverFolderUnsupportedTitle: string;
    serverFolderUnsupportedBody: (params: Readonly<{ workspace: string }>) => string;
    managedStartingTitle: (params: Readonly<{ workspace: string }>) => string;
    /** The listing is read again after its controller came back (lab project-reconnecting). */
    reconnectingTo: (params: Readonly<{ workspace: string }>) => string;
    page: Readonly<{
        view: string;
        preview: string;
        source: string;
        changes: string;
        unsaved: string;
        folders: string;
        discardEdits: string;
        updatedJustNow: string;
        downloadWholeFile: string;
        artifactTitle: string;
        artifactDescription: string;
        artifactTitleLabel: string;
        artifactFolderDescription: string;
        artifactEntrypointLabel: string;
        artifactAudience: string;
        artifactOnlyYou: string;
        artifactSave: string;
        artifactSaved: string;
        artifactOpen: string;
        artifactFailed: string;
        artifactApproval: string;
        updatedByJustNow: (params: Readonly<{ agent: string }>) => string;
        updatedByForJustNow: (params: Readonly<{ agent: string; person: string }>) => string;
        byAgentAge: (params: Readonly<{ agent: string; age: string }>) => string;
        byAgentForAge: (params: Readonly<{ agent: string; person: string; age: string }>) => string;
        deletedBy: (params: Readonly<{ agent: string }>) => string;
        deletedByAt: (params: Readonly<{ agent: string; time: string }>) => string;
        deletedAt: (params: Readonly<{ time: string }>) => string;
        readingFrom: (params: Readonly<{ machine: string; seconds: number }>) => string;
        tooLargeTitle: (params: Readonly<{ size: string }>) => string;
        tooLargeBody: (params: Readonly<{ slice: string }>) => string;
        showFirst: (params: Readonly<{ slice: string }>) => string;
        showLast: (params: Readonly<{ slice: string }>) => string;
        showingFirst: (params: Readonly<{ slice: string; size: string }>) => string;
        showingLast: (params: Readonly<{ slice: string; size: string }>) => string;
        partialFact: (params: Readonly<{ slice: string; size: string }>) => string;
        /** The kind fact for text with no language: why it reads unhighlighted (lab FV2t). */
        plainText: string;
        infoKind: string;
        infoLanguage: string;
        infoLines: string;
        infoSize: string;
        infoEncoding: string;
        infoLineEndings: string;
        encodingBom: string;
        encodingNotUtf8: string;
        eolCrlf: string;
        eolMixed: string;
        /** The Save as Artifact audience: the source's Teams could not be read, so the copy stays private. */
        artifactAudienceUnavailable: string;
        /** Saved, then sharing with the Team failed: the Artifact exists and can be opened. */
        artifactShareFailed: (params: Readonly<{ team: string }>) => string;
        artifactSourceChanged: string;
        artifactOpenLatest: string;
        artifactShareTitle: string;
        artifactShareDescription: string;
        connectedEditorOpenIn: (params: Readonly<{ editor: string }>) => string;
        connectedEditorOpenInYours: string;
        connectedEditorQuestion: string;
        connectedEditorGoesThere: string;
        computerOff: (params: { machine: string }) => string;
        computerOffRead: string;
        computerOffKept: string;
        computerOffWaits: string;
        chooseComputerToChange: string;
        toReadNoProject: string;
        toReadOnServer: string;
        projectsNotRead: string;
        chooseComputerTitle: string;
        chooseComputerAnother: (params: { machine: string }) => string;
        chooseComputerOn: string;
        computerOffSince: (params: { machine: string; when: string }) => string;
        chooseComputerUse: string;
        chooseComputerCopy: string;
        connectedEditorSend: string;
        connectedEditorFrame: (params: Readonly<{ name: string; editor: string }>) => string;
        connectedEditorOpening: (params: Readonly<{ editor: string }>) => string;
        connectedEditorSaving: string;
        connectedEditorSavingLeave: string;
        connectedEditorUnchanged: string;
        connectedEditorUnreachable: string;
        connectedEditorUnreachableWhy: string;
        connectedEditorCannotLoad: string;
        connectedEditorFormat: string;
        connectedEditorConnection: string;
        connectedEditorNoKey: string;
        connectedEditorNoKeyFix: string;
        connectedEditorNoAnswer: string;
        connectedEditorNoAnswerFix: string;
        connectedEditorSignedOut: string;
        connectedEditorSignedOutFix: string;
        connectedEditorTwice: string;
        connectedEditorTwiceFix: string;
        connectedEditorNotEditor: string;
        connectedEditorNotEditorFix: string;
        connectedEditorOtherAddress: string;
        connectedEditorOtherAddressFix: string;
        connectedEditorNeedsManageFix: string;
        connectedEditorMacro: string;
        connectedEditorAway: string;
        connectedEditorAwayDownload: string;
        connectedEditorAwayClosing: string;
        connectedEditorStopped: string;
        connectedEditorStoppedSaved: string;
        connectedEditorUnconfirmed: string;
        connectedEditorUnconfirmedMore: string;
        connectedEditorStoppedNone: string;
        connectedEditorStoppedRefused: string;
        connectedEditorElsewhere: string;
        connectedEditorElsewhereMore: string;
        connectedEditorDoesNotOpen: string;
        connectedEditorGoOn: string;
        connectedEditorSaved: string;
        connectedEditorSavedMore: string;
        connectedEditorSavedJustNow: string;
        connectedEditorSavedAge: (params: Readonly<{ age: string }>) => string;
        connectedEditorChanged: string;
        connectedEditorRefused: string;
        connectedEditorCopyFailed: string;
        connectedEditorCopySaved: (params: Readonly<{ name: string }>) => string;
        connectedEditorChoiceFailed: string;
        connectedEditorNotSaved: string;
        connectedEditorYours: string;
        connectedEditorNewest: string;
        connectedEditorFrom: string;
        connectedEditorSaveCopy: string;
        connectedEditorUseNewest: string;
        previousPictureMayRemain: string;
        fromMachine: (params: Readonly<{ machine: string }>) => string;
    }>;
    /** P7 language features on the File page: the card, the state note, Problems and References. */
    intelligence: Readonly<{
        cardLabel: string;
        languageServer: string;
        starting: (params: Readonly<{ server: string; machine: string }>) => string;
        loadingProject: (params: Readonly<{ server: string; machine: string }>) => string;
        startingDetail: string;
        serverStopped: (params: Readonly<{ server: string; machine: string }>) => string;
        serverCouldNotStart: (params: Readonly<{ server: string; machine: string }>) => string;
        serverMissing: (params: Readonly<{ server: string; machine: string }>) => string;
        machineOffline: (params: Readonly<{ machine: string }>) => string;
        machineNeedsUpdate: (params: Readonly<{ machine: string }>) => string;
        restart: string;
        copy: string;
        lookingUp: string;
        goToDefinition: string;
        findReferences: string;
        definition: string;
        references: string;
        definedOutside: string;
        namesOnLine: string;
        noReferences: string;
        textMatches: string;
        textMatchesPartial: string;
        noReferencesPartial: string;
        referencesPartial: string;
        problemsTitle: string;
        referencesTitle: string;
        problemsScope: string;
        problemsIdle: string;
        checkProblems: string;
        calls: string;
        incomingCalls: string;
        outgoingCalls: string;
        noCalls: string;
        chooseCallTarget: string;
        checkWholeProject: string;
        openFiles: string;
        wholeProject: string;
        projectProblemsIdle: string;
        projectProblemsUnavailable: string;
        projectNoProblems: string;
        projectProblemsPartial: string;
        workspaceSymbols: string;
        checking: string;
        noProblems: string;
        addedToMessage: string;
        showProblems: string;
        problemsCount: (params: Readonly<{ count: number }>) => string;
        askAgent: (params: Readonly<{ agent: string; count: number }>) => string;
        saveAndAskAgent: (params: Readonly<{ agent: string; count: number }>) => string;
        ask: (params: Readonly<{ count: number }>) => string;
        saveAndAsk: (params: Readonly<{ count: number }>) => string;
        referencesEmpty: string;
        problemsEmpty: string;
        fix: string;
        renameTitle: string;
        fixesTitle: string;
        preparingRename: string;
        lookingForFixes: string;
        saveFirst: string;
        newName: string;
        renameHint: string;
        findingUses: string;
        previewRename: string;
        renameTo: (params: Readonly<{ from: string; to: string }>) => string;
        changesInFiles: (params: Readonly<{ changes: number; files: number }>) => string;
        renameInFiles: (params: Readonly<{ files: number }>) => string;
        renameOnly: string;
        applyDeclined: string;
        undoDeclined: string;
        renameAndUpdateImports: string;
        fileRenamed: (params: Readonly<{ name: string }>) => string;
        applyFix: string;
        runsCommand: string;
        alsoRunsCommand: string;
        renamed: (params: Readonly<{ files: number }>) => string;
        fixApplied: string;
        partiallyApplied: string;
        nothingChanged: string;
        undone: (params: Readonly<{ files: number }>) => string;
        resultChanged: string;
        resultMovedWithoutText: string;
        resultSkipped: string;
        resultFailed: (params: Readonly<{ reason: string }>) => string;
        undoChanged: (params: Readonly<{ files: number }>) => string;
        undoFailed: string;
        readingFile: string;
        changesNotShown: (params: Readonly<{ count: number }>) => string;
        cannotRename: string;
        noFixes: string;
        noInfo: string;
        nothingToChange: string;
        renameUnavailable: string;
        fixesUnavailable: string;
        editLoading: string;
        editFailed: string;
        outcomeUnknown: string;
    }>;
}>;


export const filesPaneTranslationsEnglish = { en: {
        menu: {
            openBeside: "Open beside",
            openWithBlame: "Open with blame",
            wrap: "Wrap lines",
            background: "Background",
            raw: "Source",
            copyContents: "Copy contents",
            revealInFiles: "Reveal in Files",
            showBlame: "Show blame",
            hideBlame: "Hide blame",
            copyPath: "Copy path",
            copyAbsolutePath: "Copy absolute path",
            copyHappierLink: "Copy Happier link",
            attachToMessage: "Attach to message",
            saveAsArtifact: "Save as Artifact…",
            share: "Share…",
            openInDefaultApp: "Open in default app",
            showInFinder: "Show in Finder",
            showInExplorer: "Show in Explorer",
            showInFileManager: "Show in file manager",
            restoreBeforeTurn: ({ turn }) => "Restore this file to before turn" + " " + turn,
            restoreBeforeTurnFallback: 'Restore file',
            discardAllChanges: "Discard all changes in this file",
            goToDefinition: "Go to definition at cursor",
            showInfo: "Info at cursor",
            restartLanguageServices: "Restart language services",
            goToTypeDefinition: "Go to type definition",
            goToImplementation: "Go to implementation",
            formatDocument: "Format document",
            formatSelection: "Format selection",
            organizeImports: "Organize imports",
            suggest: "Suggest",
            acceptCompletion: "Accept suggestion",
            expandSelection: "Expand selection",
            shrinkSelection: "Shrink selection",
            peekReferences: "Peek references",
            signatureHelp: "Parameter help",
            formatOnSave: "Format on save",
            formatOnSaveDescription: "Format the buffer before saving. Off by default.",
            inlayHints: "Inlay hints",
            inlayOff: "Off",
            inlayParameters: "Parameters",
            inlayAll: "All",
            semanticHighlighting: "Semantic highlighting",
            semanticHighlightingDescription: "Layer language-server highlighting over syntax colors.",
            renameSymbol: "Rename symbol",
            quickFix: "Quick fix",
        },
        changedOnly: 'Changed only',
        showAll: 'All',
        showChanged: 'Changed',
        showLabel: 'Show',
        showAllFiles: 'Show all files',
        viewOptions: 'View options',
        sizeAndDate: 'Size and date',
        newMenu: 'New file, new folder or upload',
        newFile: 'New file',
        newFolder: 'New folder',
        noChangedFilesTitle: 'Nothing has changed',
        noChangedFilesReason: 'The working copy matches the last commit.',
        rootErrorTitle: ({ machine }) => `Couldn’t list files on ${machine}`,
        rootMissingTitle: ({ machine }) => `This folder no longer exists on ${machine}`,
        rootErrorTitleUnnamed: 'Couldn’t list files',
        workspaceUnavailableReason: 'Happier can’t reach these files from here.',
        managedStoppedTitle: ({ workspace }) => `${workspace} is stopped`,
        managedStoppedReason: 'Start it to see its files.',
        managedStoppedChangesReason: 'Start it to see its changes.',
        serverFolderTitle: 'A folder on a server',
        serverFolderHelperNote: ({ workspace }: { workspace: string }) => `The first time, Happier copies a small helper into ~/.happier on ${workspace}. Nothing runs there while you aren’t using it.`,
        serverFolderSearch: ({ workspace }: { workspace: string }) => `Search folders in ${workspace}`,
        serverFolderPreparing: 'Preparing workspace access',
        serverFolderTrustAlreadyAnswered: 'You already answered this trust question in the Inbox. The workspace is attached.',
        serverFolderPrepareFailed: ({ reason }: { reason: string }) => `Failed: ${reason}`,
        serverFolderUnsupportedTitle: 'This server isn’t supported yet',
        serverFolderUnsupportedBody: ({ workspace }: { workspace: string }) => `Happier can only open folders on Linux and macOS servers this way. Set ${workspace} up as a machine instead: Happier then runs there on its own.`,
        managedStartingTitle: ({ workspace }) => `Starting ${workspace}…`,
        reconnectingTo: ({ workspace }) => `Reconnecting to ${workspace}…`,
        page: {
            view: "View",
            preview: "Preview",
            source: "Source",
            changes: "Changes",
            unsaved: "Unsaved",
            folders: "Folders",
            discardEdits: "Discard edits",
            updatedJustNow: "Updated just now",
            downloadWholeFile: "Download the whole file",
            artifactTitle: "Save as Artifact",
            artifactDescription: "An Artifact is a copy you can share. Later changes to the file don’t change it.",
            artifactTitleLabel: "Title",
            artifactFolderDescription: "An Artifact is a copy you can share. It takes the page and every file beside it; later changes to the folder don’t change it.",
            artifactEntrypointLabel: "Page it opens",
            artifactAudience: "Who can see it",
            artifactOnlyYou: "Only you",
            artifactSave: "Save as Artifact",
            artifactSaved: "Saved as Artifact",
            artifactOpen: "Open",
            artifactFailed: "Couldn’t save the Artifact. Try again.",
            artifactApproval: "Waiting for approval",
            updatedByJustNow: ({ agent }) => "Updated by " + agent + " just now",
            updatedByForJustNow: ({ agent, person }) => "Updated by " + agent + " for " + person + " just now",
            byAgentAge: ({ agent, age }) => "by " + agent + " " + age,
            byAgentForAge: ({ agent, person, age }) => "by " + agent + " for " + person + " " + age,
            deletedBy: ({ agent }) => "Deleted by " + agent,
            deletedByAt: ({ agent, time }) => "Deleted by " + agent + " at " + time,
            deletedAt: ({ time }) => "Deleted at " + time,
            readingFrom: ({ machine, seconds }) => "Reading it from " + machine + " · " + seconds + " s",
            tooLargeTitle: ({ size }) => "This file is " + size,
            tooLargeBody: ({ slice }) => "Previews show the first " + slice + ".",
            showFirst: ({ slice }) => "Show first " + slice,
            showLast: ({ slice }) => "Show the last " + slice,
            showingFirst: ({ slice, size }) => "Showing the first " + slice + " of " + size,
            showingLast: ({ slice, size }) => "Showing the last " + slice + " of " + size,
            partialFact: ({ slice, size }) => slice + " of " + size,
            plainText: "Plain text",
            infoKind: "Kind",
            infoLanguage: "Language",
            infoLines: "Lines",
            infoSize: "Size",
            infoEncoding: "Encoding",
            infoLineEndings: "Line endings",
            encodingBom: "UTF-8 with BOM",
            encodingNotUtf8: "Not UTF-8",
            eolCrlf: "Windows (CRLF)",
            eolMixed: "Mixed",
            artifactAudienceUnavailable: "Teams for this file couldn’t be read, so only you will see it.",
            artifactShareFailed: ({ team }) => "Saved for you, but it couldn’t be shared with " + team + ".",
            artifactSourceChanged: "This file changed after you opened it, so nothing was shared. Open the newest version, then share it.",
            artifactOpenLatest: "Open newest version",
            artifactShareTitle: "Share this file",
            artifactShareDescription: "Shares a copy as it is now. Later changes to this file don’t reach it.",
            connectedEditorOpenIn: ({ editor }) => "Open in " + editor,
            connectedEditorOpenInYours: "Open in your document editor…",
            connectedEditorQuestion: "Open it in your document editor?",
            connectedEditorGoesThere: "This one file goes there, and comes back when you save.",
            computerOff: ({ machine }) => machine + " is off.",
            computerOffRead: "You can read, share and download.",
            computerOffKept: "An agent can change this file once it’s on.",
            computerOffWaits: "The file is on that computer. It opens here by itself when the computer is back.",
            chooseComputerToChange: "Choose a computer to change it",
            toReadNoProject: "This file isn’t in one of your Projects, so it can only be read here.",
            toReadOnServer: "This file is on a server, so it can only be read here.",
            projectsNotRead: "Your Projects couldn’t be loaded.",
            chooseComputerTitle: "Where should it be changed?",
            chooseComputerAnother: ({ machine }) => machine + " is off. Another computer can do it.",
            chooseComputerOn: "On now. It gets this file and gives it back.",
            computerOffSince: ({ machine, when }) => machine + " is off since " + when,
            chooseComputerUse: "Use this one",
            chooseComputerCopy: "A copy goes there. The file in the folder stays as it was.",
            connectedEditorSend: "Send it and open",
            connectedEditorFrame: ({ name, editor }) => name + ", open in " + editor,
            connectedEditorOpening: ({ editor }) => "Opening in " + editor + "…",
            connectedEditorSaving: "Saving your last changes…",
            connectedEditorSavingLeave: "You can leave this page. Saving goes on without it.",
            connectedEditorUnchanged: "Your file is unchanged.",
            connectedEditorUnreachable: "Your document editor can’t reach this computer.",
            connectedEditorUnreachableWhy: "Both have to be on the same private network.",
            connectedEditorCannotLoad: "Your document editor couldn’t open this file.",
            connectedEditorFormat: "Your document editor can’t open this kind of file.",
            connectedEditorConnection: "Your document editor can’t be used right now.",
            connectedEditorNoKey: "Your Collabora server doesn’t sign its requests.",
            connectedEditorNoKeyFix: "Add a proof key to it, then try again.",
            connectedEditorNoAnswer: "Your document editor doesn’t answer.",
            connectedEditorNoAnswerFix: "Check that its server is running.",
            connectedEditorSignedOut: "Your document editor is no longer connected.",
            connectedEditorSignedOutFix: "Connect it again in Settings.",
            connectedEditorTwice: "This document editor is connected twice.",
            connectedEditorTwiceFix: "Remove one of the two in Settings.",
            connectedEditorNotEditor: "This address doesn’t lead to a working document editor.",
            connectedEditorNotEditorFix: "Check its server, or the address in Settings.",
            connectedEditorOtherAddress: "Your document editor gives out a different address.",
            connectedEditorOtherAddressFix: "Its server has to use the address you connected.",
            connectedEditorNeedsManageFix: "Ask its owner to give you Manage access, then try again.",
            connectedEditorMacro: "This file has macros, so your document editor can’t open it.",
            connectedEditorAway: "What you typed since the last save is only in your editor. Keep this page open, or copy it from there.",
            connectedEditorAwayDownload: "What you typed since the last save is only in your editor. Keep this page open, or download it there.",
            connectedEditorAwayClosing: "What you typed since the last save is only in your editor. Keep this page open.",
            connectedEditorStopped: "Your document editor stopped.",
            connectedEditorStoppedSaved: "Your last save is here. Anything you typed after it may be missing.",
            connectedEditorUnconfirmed: "It isn’t clear whether your last changes were saved.",
            connectedEditorUnconfirmedMore: "Look at the file here before you go on.",
            connectedEditorStoppedNone: "Nothing was saved there, so your file is unchanged.",
            connectedEditorStoppedRefused: "Your last changes couldn’t be saved here.",
            connectedEditorElsewhere: "Open in your document editor.",
            connectedEditorElsewhereMore: "What you save there comes back here.",
            connectedEditorDoesNotOpen: "It doesn’t open",
            connectedEditorGoOn: "You can go on here or download it.",
            connectedEditorSaved: "It’s back.",
            connectedEditorSavedMore: "What you saved there is here now.",
            connectedEditorSavedJustNow: "Saved in your editor, just now",
            connectedEditorSavedAge: ({ age }) => "Saved in your editor, " + age,
            connectedEditorChanged: "This file changed while you were editing.",
            connectedEditorRefused: "Your version couldn’t be saved here.",
            connectedEditorCopyFailed: "The copy couldn’t be saved. Your version is still here.",
            connectedEditorCopySaved: ({ name }) => "Saved as " + name,
            connectedEditorChoiceFailed: "That didn’t finish. Try it once more.",
            connectedEditorNotSaved: "Nothing is lost: here are both.",
            connectedEditorYours: "Your version",
            connectedEditorNewest: "Newest version",
            connectedEditorFrom: "From your document editor",
            connectedEditorSaveCopy: "Save as a copy",
            connectedEditorUseNewest: "Use this, drop mine",
            previousPictureMayRemain: "The previous picture may still be inside this file.",
            fromMachine: ({ machine }) => "from " + machine,
        },
        intelligence: {
            cardLabel: "About this name",
            languageServer: "the language server",
            starting: ({ server, machine }) => "Starting " + server + " on " + machine + "…",
            loadingProject: ({ server, machine }) => server + " is loading the project on " + machine + "…",
            startingDetail: "First answers take a few seconds on a large project.",
            serverStopped: ({ server, machine }) => server + " stopped on " + machine + ".",
            serverCouldNotStart: ({ server, machine }) => server + " couldn’t start on " + machine + ".",
            serverMissing: ({ server, machine }) => server + " isn’t installed on " + machine + ".",
            machineOffline: ({ machine }) => "Language features need " + machine + ", which is offline. Reading and reviewing work as usual.",
            machineNeedsUpdate: ({ machine }) => "Language features need a newer Happier on " + machine + ".",
            restart: "Restart",
            copy: "Copy",
            lookingUp: "Looking it up…",
            goToDefinition: "Go to definition",
            findReferences: "Find references",
            definition: "Definition",
            references: "References",
            definedOutside: "Defined outside the workspace",
            namesOnLine: "Names on this line",
            noReferences: "No references found",
            textMatches: "Text matches: no language server answers for this file.",
            textMatchesPartial: "Text matches, first results: no language server answers for this file.",
            noReferencesPartial: "None in the first results. There may be more.",
            referencesPartial: "First results only. There may be more.",
            problemsTitle: "Problems",
            referencesTitle: "References",
            problemsScope: "In files you have open",
            problemsIdle: "Check this file for type errors and other problems.",
            checkProblems: "Check problems",
            calls: "Calls",
            incomingCalls: "Incoming",
            outgoingCalls: "Outgoing",
            noCalls: "No calls found",
            chooseCallTarget: "Choose a function",
            checkWholeProject: "Check the whole project",
            openFiles: "Open files",
            wholeProject: "Whole project",
            projectProblemsIdle: "Check every file in the project, including the ones you don’t have open.",
            projectProblemsUnavailable: "Project checking is unavailable. Check the machine and its language tools, then try again.",
            projectNoProblems: "No problems in the project",
            projectProblemsPartial: "Some project results could not be included.",
            workspaceSymbols: "Symbols",
            checking: "Checking…",
            noProblems: "No problems in files you have open",
            addedToMessage: "Added to your message",
            showProblems: "Show problems",
            problemsCount: ({ count }) => String(count) + " " + (count === 1 ? "problem" : "problems"),
            askAgent: ({ agent, count }) => "Ask " + agent + " to fix " + String(count) + " " + (count === 1 ? "problem" : "problems"),
            saveAndAskAgent: ({ agent, count }) => "Save and ask " + agent + " to fix " + String(count) + " " + (count === 1 ? "problem" : "problems"),
            ask: ({ count }) => "Ask an agent to fix " + String(count) + " " + (count === 1 ? "problem" : "problems"),
            saveAndAsk: ({ count }) => "Save and ask an agent to fix " + String(count) + " " + (count === 1 ? "problem" : "problems"),
            referencesEmpty: "Find references on a name in a file to see where it is used.",
            problemsEmpty: "Open a file to check it for problems.",
            fix: "Fix",
            renameTitle: "Rename",
            fixesTitle: "Quick fixes",
            preparingRename: "Checking this name…",
            lookingForFixes: "Looking for fixes…",
            saveFirst: "Save this file first: renames and fixes work on what is saved.",
            newName: "New name",
            renameHint: "Return shows every change before anything is written.",
            findingUses: "Finding every use…",
            previewRename: "Preview",
            renameTo: ({ from, to }) => from + " → " + to,
            changesInFiles: ({ changes, files }) => String(changes) + " " + (changes === 1 ? "change" : "changes") + " in " + String(files) + " " + (files === 1 ? "file" : "files"),
            renameInFiles: ({ files }) => "Rename in " + String(files) + " " + (files === 1 ? "file" : "files"),
            renameOnly: "Rename only",
            applyDeclined: "The change wasn’t approved. Nothing was written.",
            undoDeclined: "Undo wasn’t approved. The files keep the change.",
            renameAndUpdateImports: "Rename and update imports",
            fileRenamed: ({ name }) => "Renamed to " + name,
            applyFix: "Apply fix",
            runsCommand: "The language server makes this change when it runs. Each file it writes is listed after.",
            alsoRunsCommand: "Then the language server runs a command, which may change more.",
            renamed: ({ files }) => "Renamed in " + String(files) + " " + (files === 1 ? "file" : "files"),
            fixApplied: "Fix applied",
            partiallyApplied: "Partly applied",
            nothingChanged: "Nothing was changed",
            undone: ({ files }) => "Undone in " + String(files) + " " + (files === 1 ? "file" : "files"),
            resultChanged: "Changed since the preview, left alone",
            resultMovedWithoutText: "File moved, but its text wasn’t changed",
            resultSkipped: "Skipped",
            resultFailed: ({ reason }) => reason ? "Couldn’t write: " + reason : "Couldn’t write",
            undoChanged: ({ files }) => String(files) + " " + (files === 1 ? "file has" : "files have") + " changed since, left alone",
            undoFailed: "Undo couldn’t finish. Check the files before trying again.",
            readingFile: "Reading…",
            changesNotShown: ({ count }) => String(count) + " " + (count === 1 ? "change" : "changes") + "; the preview can’t be shown",
            cannotRename: "This name can’t be renamed.",
            noFixes: "No fixes here.",
            noInfo: "Nothing to show here.",
            nothingToChange: "Nothing to change.",
            renameUnavailable: "Renaming needs a language server for this file.",
            fixesUnavailable: "Fixes need a language server for this file.",
            editLoading: "The language server is still loading the project. Try again in a moment.",
            editFailed: "Couldn’t get the changes. Try again.",
            outcomeUnknown: "The change may have been written. Check the files before trying again.",
        },
        gallery: {
            media: "Media",
            list: "List",
            gallery: "Gallery",
            viewLabel: "View as",
            openBeside: "Open beside",
            openAsGallery: "Open as gallery",
            showAsList: "Show as list",
            up: "Up one folder",
            unknownDay: "Date unknown",
            otherFiles: ({ count, names }) => String(count) + " " + (count === 1 ? "other file" : "other files") + " · " + names,
            pictureCount: ({ count }) => String(count) + " " + (count === 1 ? "picture or video" : "pictures and videos"),
            folderCount: ({ count }) => String(count) + " " + (count === 1 ? "folder" : "folders"),
            truncated: ({ count }) => "Showing " + count + " · more weren’t loaded",
            loadTheRest: "Load the rest",
            emptyFolder: "No pictures or videos here",
            mediaEmptyTitle: "Pictures and videos from this session collect here",
            mediaEmptyReason: "Screenshots and recordings the agent makes, and images you attach, appear here newest first.",
            attachPicture: "Attach a picture",
            mediaFailed: "Couldn’t list this session’s media",
            capturesUnreadable: "Screen captures aren’t readable on this Machine",
            showInChat: "Show in chat",
            showInChatFailed: "Couldn’t find that message",
            showInFiles: "Show in Files",
            newestFirst: "Newest first",
            originAttached: "Attached in chat",
            originGenerated: "Made by the agent",
            originToolOutput: "Tool output",
            originCapture: "Screen capture",
        },
    } } as const satisfies Pick<Record<string, FilesPaneTranslations>, "en">;
