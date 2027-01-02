

export type ShareSheetTranslations = Readonly<{
    /** Grants apply as they are made in every share sheet. */
    footnote: string;
    levels: Readonly<{ canView: string }>;
    publicLink: Readonly<{ whatGuestsSee: string; connectCloud: string; turnOffLink: string; usesOfMax: (params: Readonly<{ used: number; max: number }>) => string; noneYet: string; updateToLatest: string; updated: string; nothingSharedYet: string; frozenUntilUpdate: string; latestOnOpen: string; frozenAt: (params: Readonly<{ version: number; when: string }>) => string; frozenWhen: (params: Readonly<{ when: string }>) => string; newerVersions: (params: Readonly<{ count: number }>) => string; servedBy: (params: Readonly<{ name: string }>) => string; unsplashNetwork: (params: Readonly<{ host: string }>) => string; unsplashGuestSummary: string; workflowFixedValues: (params: Readonly<{ steps: string }>) => string; workflowEnvironment: (params: Readonly<{ names: string }>) => string; description: string; workflowDescription: string; workflowGrants: string; designLinkLabel: string; designDescription: string; designGrants: string; grants: string; linkLabel: string; gone: string; audit: string; auditEmpty: string; comments: Readonly<{ title: string; off: string; viewOnly: string; open: string; offDescription: string; viewOnlyDescription: string; openDescription: string; guestsSee: string; ownAndReplies: string; everyone: string; ownAndRepliesDescription: string; everyoneDescription: string; newLinkNeeded: string; changeFailed: string; }>; ownerUpdateRequired: string; ownerUpdateRequiredDescription: string }>;
    /** A set of photos sent to somebody with a question. */
    album: Readonly<{ ask: string; notSaved: string; questionBehind: string; sees: (params: Readonly<{ name?: string; link?: boolean; count: number; fromYou: boolean; can?: 'answer' | 'write' }>) => string }>;
    suggestions: (params: Readonly<{ kind: string }>) => string;
    profileAgentsMore: (params: Readonly<{ count: number }>) => string;
    whoHasAccess: string;
    whoHasAccessStale: string;
    tabs: Readonly<{ people: string; link: string }>;
    owner: string;
    you: string;
    addPlaceholder: string;
    /** Adds the person or Team the add field names. */
    invite: string;
    person: string;
    group: string;
    team: string;
    accessLevel: string;
    accessibleControl: (params: Readonly<{ name: string; control: string; value: string }>) => string;
    remove: string;
    confirmRemove: string;
    removedAnnouncement: (params: Readonly<{ name: string }>) => string;
    removeLosesPerson: (params: Readonly<{ name: string }>) => string;
    removeLosesMembers: (params: Readonly<{ name: string }>) => string;
    removeKeepsOtherAccess: string;
    removeKeepsTheirWork: string;
    browseAll: string;
    browsePeople: string;
    browseTeams: string;
    browseGroups: string;
    membersOnlyLink: string;
    allLoaded: string;
    searchIncomplete: string;
    noConnectedPeople: string;
    noMatchingPeople: (params: Readonly<{ query: string }>) => string;
    copyLink: string;
    linkCopied: string;
    copyLinkFailed: string;
    sendCopy: string;
    cantAdd: string;
    secrets: Readonly<{
        levels: Readonly<{ canUse: string }>;
        help: Readonly<{ use: string }>;
        oneLevel: string;
    }>;
    credentials: Readonly<{
        title: string;
        levels: Readonly<{ canUse: string; giveValue: string }>;
        help: Readonly<{ use: string; value: string }>;
        description: string;
        searchPlaceholder: string;
        reasons: Readonly<{ choosePlacement: string; adminChooses: string; alreadyShared: string; openShared: string; sourceUnavailable: string }>;
    }>;
    tasks: Readonly<{
        title: string;
        levels: Readonly<{ canEdit: string }>;
        help: Readonly<{ view: string; edit: string }>;
        notes: Readonly<{ linkedAccess: string; encrypted: string }>;
        editTitle: Readonly<{ title: string; required: string; conflict: string; failed: string }>;
        disclosure: Readonly<{
            title: string;
            /** The row that names and opens the Task's other fields. */
            more: string;
            /** A Discussion or Run the Task points to; it keeps its own access. */
            linked: string;
            report: string;
            result: (params: Readonly<{ number: number; version: number }>) => string;
            resultAccess: string;
            notes: string;
            links: string;
            linkedSessions: string;
            blockedBy: string;
            tasks: (params: Readonly<{ count: number }>) => string;
        }>;
        readiness: Readonly<{
            homeManaged: string;
            setupRequired: string;
            repairRequired: string;
            keysPending: string;
            membersKeysPending: (params: Readonly<{ count: number }>) => string;
            sendKeys: string;
        }>;
        errors: Readonly<{ unavailable: string; updateRequired: string; ownerOnly: string; notFound: string; noAccess: string; subjectUnavailable: string; failed: string; piecesStillShared: (params: Readonly<{ count: number }>) => string; piecesUnchecked: (params: Readonly<{ count: number }>) => string }>;
    }>;
    folders: Readonly<{
        title: string;
        description: string;
        levels: Readonly<{ canEdit: string; admin: string }>;
        help: Readonly<{ view: string; edit: string; admin: string }>;
        notes: Readonly<{ higherWins: string; sealed: string }>;
        via: (params: Readonly<{ name: string }>) => string;
        /** The Home doesn't name a folder the person can't open. */
        viaHidden: string;
        changeOnFolder: string;
        section: string;
        newFolder: string;
        newFolderTitle: string;
        newFolderMessage: string;
        namePlaceholder: string;
        create: string;
        movedInto: (params: Readonly<{ name: string }>) => string;
        /** After a move: who can open it only since then. */
        gained: (params: Readonly<{ people: string }>) => string;
        movedOut: (params: Readonly<{ name: string }>) => string;
        moveOut: Readonly<{ title: (params: Readonly<{ name: string }>) => string; titleHidden: string; message: string; loses: string; gains: string; retains: string; confirm: string; viaFolder: string; takesEffect: string }>;
        inside: string;
        topLevel: string;
        preparingKeys: (progress: { completed: number; total: number }) => string;
        errors: Readonly<{ cycle: string; forbidden: string; itemSharingRestricted: string; notFound: string; subjectUnavailable: string; failed: string; listFailed: string; keysPending: string; keysWaiting: string;
            /** Names the people the Home lists for a folder although its owner hasn't shared it with them. */
            keysWaitingFor: (params: Readonly<{ people: string }>) => string }>;
    }>;
    documents: Readonly<{
        title: string;
        shareTitle: (params: Readonly<{ name: string }>) => string;
        publishDescription: string;
        /** The People tab's same-Home link row: its name, and the state line under it. */
        signedInLink: Readonly<{ title: string; off: string; on: string; replace: string }>;
        /** Sharing one version as its own document. */
        version: Readonly<{ choice: string; whole: string; only: (params: { n: number }) => string; note: (params: { n: number }) => string;
            level: string; saved: string; shared: string; open: string;
            who: string; people: string; mayHaveArrived: string;
            inDiscussion: (params: { n: number; title: string }) => string; sent: (params: { n: number; name: string }) => string }>;
        /** The People summary's facts: the live item, and its sealing for an end-to-end encrypted item. */
        summary: Readonly<{ live: string; sealed: string; commentReaders: string; reviewReaders: string }>;
        /** A Design Work's Link tab before any frozen preview exists. */
        guestPreview: Readonly<{ emptyTitle: string; emptyBody: string; publish: string }>;
        /** Who can open it, counting the owner among the people. */
        audience: (params: Readonly<{ people: number; teams: number }>) => string;
        /** Who can open it while its public link is on. */
        anyoneWithPublicLink: string;
        shareMenu: string;
        levels: Readonly<{ canUse: string; canComment: string; canEdit: string; admin: string }>;
        help: Readonly<{
            workflowUse: string;
            documentUse: string;
            viewAndComment: string;
            promptUse: string;
            boardUse: string;
            roleUse: string;
            profileUse: string;
            editForEveryone: string;
            adminOwnerShares: string;
            /** A Review's roles (FINALISE B9). */
            reviewView: string;
            reviewEdit: string;
            reviewAdmin: string;
        }>;
        notes: Readonly<{
            personalRuns: string; teamRuns: string; roleLive: string; profileSecrets: string; dashboardAccess: string;
            privateWorkflowConnection: (args: { step: string; connection: string }) => string;
            privateWorkflowConnections: (args: { count: number }) => string;
            builtPictures: string;
        }>;
        privateChoices: Readonly<{
            title: string;
            account: (params: Readonly<{ widget: string; service: string }>) => string;
            letViewersPick: string;
            removeChoice: string;
            authoredInput: (params: Readonly<{ widget: string }>) => string;
        }>;
        linkedWorkflows: Readonly<{
            title: (params: Readonly<{ audience: string }>) => string;
            shared: string;
            loadFailed: string;
            notNow: string;
        }>;
        usedByCrew: Readonly<{
            title: (params: Readonly<{ audience: string }>) => string;
            hint: string;
            shareAll: string;
            loadFailed: string;
        }>;
        /** A database chart's query and database, which are shared on their own. */
        chartParts: Readonly<{
            needsBoth: (params: Readonly<{ database: string; query: string }>) => string;
            needsQuery: (params: Readonly<{ query: string }>) => string;
            needsDatabase: (params: Readonly<{ database: string }>) => string;
            shareBoth: string;
            shareQuery: string;
            shareDatabase: string;
            missingFor: (params: Readonly<{ names: string }>) => string;
            queryMissingFor: (params: Readonly<{ names: string }>) => string;
            databaseMissingFor: (params: Readonly<{ names: string }>) => string;
            queryBelongsTo: (params: Readonly<{ name: string }>) => string;
            queryBelongsToOther: string;
            databaseBelongsTo: (params: Readonly<{ name: string }>) => string;
            databaseBelongsToOther: string;
            teamsOnly: (params: Readonly<{ names: string }>) => string;
            groupGuests: (params: Readonly<{ name: string }>) => string;
            groupGuestsUnknown: (params: Readonly<{ name: string }>) => string;
            file: (params: Readonly<{ database: string }>) => string;
            fileAndQuery: (params: Readonly<{ query: string }>) => string;
            ownPage: string;
            queryFailed: string;
            databaseFailed: string;
            queryStays: (params: Readonly<{ names: string }>) => string;
            databaseStays: (params: Readonly<{ names: string }>) => string;
            openQuery: string;
            openDatabase: string;
            checkFailed: string;
            named: (params: Readonly<{ name: string }>) => string;
        }>;
        errors: Readonly<{ unavailable: string; ownerOnly: string; noAccess: string; notFound: string; subjectUnavailable: string; failed: string }>;
    }>;
}>;


export const shareSheetTranslationsEnglish = { en: {
        footnote: 'Changes apply as you make them.',
        levels: { canView: "Can view" },
        publicLink: { whatGuestsSee: "What guests see", connectCloud: "Connect Happier Cloud to host links there", turnOffLink: "Turn off link…", usesOfMax: ({ used, max }: Readonly<{ used: number; max: number }>) => `${used} of ${max} uses`, noneYet: "No public link yet", updateToLatest: "Update link to latest", updated: "Link updated", nothingSharedYet: "Nothing is shared yet.", frozenUntilUpdate: "Guests will see this version until you update the link.", latestOnOpen: "Each time guests open the link, they see the latest saved version.", frozenAt: ({ version, when }: Readonly<{ version: number; when: string }>) => `Frozen at version ${version}${when ? ` · ${when}` : ""}`, frozenWhen: ({ when }: Readonly<{ when: string }>) => `Frozen ${when}`, newerVersions: ({ count }: Readonly<{ count: number }>) => count === 1 ? "1 newer version stays private. Updating keeps the same link, key and comments." : `${count} newer versions stay private. Updating keeps the same link, key and comments.`, servedBy: ({ name }: Readonly<{ name: string }>) => `Served by ${name}`, unsplashNetwork: ({ host }: Readonly<{ host: string }>) => `Linked photos can contact ${host}.`, unsplashGuestSummary: "Loads images from Unsplash", workflowFixedValues: ({ steps }: Readonly<{ steps: string }>) => `The public copy leaves out local values from ${steps}.`, workflowEnvironment: ({ names }: Readonly<{ names: string }>) => `The public copy leaves out these environment values (${names}).`, comments: { title: "Comments", off: "Off", viewOnly: "View only", open: "Open", offDescription: "Guests see the content only. Comments stay with you.", viewOnlyDescription: "Guests read the comments you show. They can’t post.", openDescription: "Guests comment under a name, without an account.", guestsSee: "Guests see", ownAndReplies: "Their own + your replies", everyone: "Everyone’s", ownAndRepliesDescription: "Each guest sees their own comments and your replies.", everyoneDescription: "Every guest sees all shown comments.", newLinkNeeded: "This link was made before guest comments. Make a new link to turn them on.", changeFailed: "Could not change comments" }, workflowDescription: "Anyone with the link can read a copy of this workflow. Use Update to publish saved changes.", workflowGrants: "Read-only workflow.", designLinkLabel: "Link to this design", designDescription: "Anyone with the link can see this design, without an account.", designGrants: "Read-only design.", description: "Anyone with the link can read this document, without an account.", grants: "Read-only document.", linkLabel: "Link to this document", gone: "This link was already turned off or replaced.", audit: "Access log", auditEmpty: "No visits recorded yet.", ownerUpdateRequired: "This link is being updated by its owner", ownerUpdateRequiredDescription: "Ask the owner to open Happier, then try this link again." },
        album: { ask: "Ask something with it", notSaved: "Your question wasn’t saved. Try again.", questionBehind: "Update the link so guests see your question.",
            sees: ({ name, link, count, fromYou, can }: Readonly<{ name?: string; link?: boolean; count: number; fromYou: boolean; can?: 'answer' | 'write' }>) => {
                const who = name ?? (link ? "Whoever opens the link" : "Whoever you add");
                const n = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][count - 2] ?? count;
                return `${who} sees these ${n} photos${fromYou ? " and that they come from you" : ""}${can === "answer" ? ", and can answer" : can === "write" ? ", and can write something about them" : ""}. Your conversation stays private.`;
            } },
        suggestions: ({ kind }: Readonly<{ kind: string }>) => `Suggested ${kind}`,
        profileAgentsMore: ({ count }: Readonly<{ count: number }>) => `+${count} more`,
        whoHasAccess: 'Who has access',
        tabs: { people: 'People', link: 'Link' },
        whoHasAccessStale: 'Who has access · may be out of date',
        owner: 'Owner',
        you: 'You',
        addPlaceholder: 'Add people or a Team',
        invite: 'Invite',
        person: 'Person',
        group: 'Team group',
        team: 'Team',
        accessLevel: 'Access level',
        accessibleControl: ({ name, control, value }) => `${name}, ${control}, ${value}`,
        remove: 'Remove access',
        confirmRemove: 'Confirm removal',
        removedAnnouncement: ({ name }) => `${name} no longer has access`,
        removeLosesPerson: ({ name }) => `${name} loses access to it on every device.`,
        removeLosesMembers: ({ name }) => `${name} members lose access to it on every device.`,
        removeKeepsOtherAccess: "Access shared with them another way stays.",
        removeKeepsTheirWork: "Their own checkouts, sessions and widgets stay theirs.",
        browseAll: 'Browse all',
        browsePeople: 'Browse all people',
        browseTeams: 'Browse all Teams',
        browseGroups: 'Browse all Team Groups',
        membersOnlyLink: 'Copy link is for people who already have access.',
        allLoaded: 'All results loaded',
        searchIncomplete: 'Search results may be incomplete',
        noConnectedPeople: 'Only people you’re connected with appear here.',
        noMatchingPeople: ({ query }) => `No friend or teammate matches “${query}”. Connect first to share.`,
        copyLink: 'Copy link',
        linkCopied: 'Link copied',
        copyLinkFailed: 'Couldn’t copy the link.',
        sendCopy: 'Send a copy instead',
        cantAdd: 'Can’t be added',
        tasks: {
            title: "Share task",
            levels: { canEdit: "Can edit" },
            help: { view: "read the task, its notes and links", edit: "change it for everyone it’s shared with" },
            notes: { linkedAccess: "Linked Sessions and tasks keep their own access.", encrypted: "Your tasks are end-to-end encrypted, so people who use Home-managed storage can’t open them." },
            editTitle: {
                title: "Edit task title",
                required: "Enter a task title.",
                conflict: "The task changed. Reopen sharing to review the latest title before editing.",
                failed: "Couldn’t save the task title.",
            },
            disclosure: {
                title: "What they’ll see",
                report: "Result summary",
                result: ({ number, version }) => `Result ${number} · version ${version}`,
                resultAccess: "Opening this result requires separate access.",
                more: "Also included",
                linked: "Linked",
                notes: "Notes",
                links: "Links",
                linkedSessions: "Linked Sessions",
                blockedBy: "Blocked by",
                tasks: ({ count }) => count === 1 ? "1 task" : `${count} tasks`,
            },
            readiness: {
                homeManaged: "Can’t open it: uses Home-managed storage",
                setupRequired: "Can’t open it until they finish encryption setup",
                repairRequired: "Can’t open it until their encryption keys are repaired",
                keysPending: "Waiting for keys",
                membersKeysPending: ({ count }) => count === 1 ? "1 member waiting for keys" : `${count} members waiting for keys`,
                sendKeys: "Send keys now",
            },
            errors: {
                piecesStillShared: ({ count }) => count === 1 ? "1 piece is still shared." : `${count} pieces are still shared.`,
                piecesUnchecked: ({ count }) => count === 1 ? "1 piece could not be checked." : `${count} pieces could not be checked.`,
                unavailable: "Sharing isn’t available for this task.",
                updateRequired: "This Home needs a Happier update before tasks can be shared.",
                ownerOnly: "Only the owner and people who can manage this can change who has access.",
                notFound: "This task is no longer available.",
                noAccess: "You no longer have access to this task.",
                subjectUnavailable: "This person, group, or Team can’t receive access.",
                failed: "Couldn’t update sharing. Try again.",
            },
        },
        secrets: {
            levels: { canUse: "Give them the value" },
            help: { use: "They can see and copy this value, and use it without your Machine. You can stop future access, but a copy already obtained cannot be taken back. Rotate or revoke the credential with its provider to invalidate that copy." },
            oneLevel: "Sharing gives recipients the value. Only you can manage it.",
        },
        credentials: {
            title: 'Who can use it',
            levels: { canUse: 'Let them use it', giveValue: 'Give them the value' },
            help: { use: 'their agents use it through the machine that holds it; they don’t get the value', value: 'they can also copy the value; removing access doesn’t erase copies' },
            description: "Choose a friend or Team. If you manage the Team, its members' agents can use it right away. Otherwise a Team admin chooses who can use it.",
            searchPlaceholder: "Add a friend or Team",
            reasons: { choosePlacement: 'Choose the machine its use runs through.', adminChooses: 'A Team admin chooses who in the Team can use it.', alreadyShared: 'Already shared with this Team.', openShared: 'Open', sourceUnavailable: 'You can\'t share this credential right now.' },
        },
        folders: {
            title: "Folder sharing",
            description: "Everything in this folder, now and later. Anything added later is shared the same way.",
            levels: { canEdit: "Can edit", admin: "Admin" },
            help: { view: "open everything in it, add comments, and run its workflows on their own machine", edit: "change everything in it", admin: "change everything in it and manage sharing" },
            notes: { higherWins: "Each item gives people the role named here. Shared more widely on an item, the higher role wins.", sealed: "Sealed to each person’s key by this device, in the background." },
            via: ({ name }) => `Via ${name}`,
            viaHidden: "Via a folder you can’t open",
            changeOnFolder: "Change on folder",
            section: "Shared folder",
            newFolder: "New shared folder…",
            newFolderTitle: "New shared folder",
            newFolderMessage: "People you add to the folder get everything you move into it.",
            namePlaceholder: "Folder name",
            create: "Create",
            movedInto: ({ name }) => `Moved into ${name}`,
            gained: ({ people }) => `Now with access: ${people}`,
            movedOut: ({ name }) => `Moved out of ${name}`,
            moveOut: { title: ({ name }) => `Move out of ${name}?`, titleHidden: "Move out of this folder?", message: "Moving it out removes the access the folder gave.", loses: "Loses what the folder gave", gains: "Gains access", retains: "Keeps access", confirm: "Move and remove access", viaFolder: "Via the folder", takesEffect: "Takes effect on their next request. What they already opened can’t be taken back." },
            inside: "Inside",
            topLevel: "Top level",
            preparingKeys: ({ completed, total }) => `Preparing keys · ${completed} of ${total}`,
            errors: { cycle: "A folder can’t move into one of its own folders.", forbidden: "Only the folder’s owner or an admin can change this.", itemSharingRestricted: "An item’s sharing rules don’t allow this change.", notFound: "This folder is no longer available.", subjectUnavailable: "This person, group, or Team can’t receive access.", failed: "Couldn’t update the folder. Try again.", listFailed: "Couldn’t load your folders", keysPending: "Some items are still being sealed for new people. Try again to finish.", keysWaiting: "Some items stay locked for new people until their owner shares each item itself with them.", keysWaitingFor: ({ people }) => `Can’t open it yet: ${people}. Somebody else shared the folder with them, or it was shared through a token. Share the item itself with them to give them access now. If you change their role on the folder, they get access when you next open each item.` },
        },
        documents: {
            title: 'Sharing',
            shareTitle: ({ name }) => `Share “${name}”`,
            publishDescription: 'A public copy anyone can find, use and remix',
            signedInLink: { title: 'Anyone signed in with the link', off: 'Off. Only the people above can open it.', on: 'On. Anyone signed in to this Home with the link can open it.', replace: 'Make a new link' },
            version: { choice: 'What to share', whole: 'Whole document', only: ({ n }: { n: number }) => `Only version ${n}`, note: ({ n }: { n: number }) => `They get their own copy of version ${n}, not the original, its history or later changes.`,
                level: 'Change this on the copy after sharing.', saved: 'The copy is saved. Share again only gives the access that is missing.', shared: 'Shared. The copy is a new document in your Artifacts.', open: 'Open copy',
                who: 'Who gets it', people: 'People or a link', mayHaveArrived: 'The version may have arrived.',
                inDiscussion: ({ n, title }: { n: number; title: string }) => `Version ${n} is in ${title}`, sent: ({ n, name }: { n: number; name: string }) => `Version ${n} went to ${name}` },
            summary: { commentReaders: 'People who can open this item in the app can read its comments.', reviewReaders: 'People with the public link can read the parts of this review shared with them.', live: 'The live copy. Changes sync for everyone with access.', sealed: 'Sealed to each person’s key. Your Home never sees the content.' },
            guestPreview: { emptyTitle: 'No public link yet', emptyBody: 'Anyone with the link can open a frozen preview of this Work, without an account.', publish: 'Publish a frozen preview' },
            audience: ({ people, teams }) => { const pl = `${people} ${people === 1 ? 'person' : 'people'}`; const tl = `${teams} ${teams === 1 ? 'Team' : 'Teams'}`; if (teams === 0 && people <= 1) return 'Only you can open it.'; const only = teams === 0 ? pl : tl; return people > 0 && teams > 0 ? `${pl} and ${tl} can open it.` : `${only} can open it.`; },
            anyoneWithPublicLink: 'Anyone with the public link can open it, without an account.',
            shareMenu: 'Share…',
            levels: { canUse: 'Can use', canComment: 'Can comment', canEdit: 'Can edit', admin: 'Admin' },
            help: {
                workflowUse: 'see and run it',
                roleUse: "apply it in their sessions; personal changes stay in their Settings",
                profileUse: 'start sessions with it',
                documentUse: 'open and copy it on any of their devices',
                viewAndComment: 'open it and comment',
                promptUse: "insert it in their sessions",
                boardUse: 'see the board; each card opens only what they can already open',
                editForEveryone: 'change it for everyone it’s shared with',
                adminOwnerShares: 'change it and manage sharing',
                reviewView: 'read it and comment',
                reviewEdit: 'also decide and publish its findings, and set its reviewers',
                reviewAdmin: 'also manage sharing',
            },
            notes: {
                personalRuns: 'Runs and triggers stay with whoever starts them.',
                privateWorkflowConnection: ({ step, connection }) => `Step “${step}” uses your private connection ${connection}. Choose a shared model or use “From input” so others can run it.`,
                privateWorkflowConnections: ({ count }) => `${count} steps use your private connections. Choose shared models or use “From input” so others can run them.`,
                builtPictures: 'What was built belongs to this design. Whoever is invited here sees those pictures too.',
                teamRuns: 'The team sees every run.',
                roleLive: 'Changes you make reach everyone it’s shared with.',
                profileSecrets: 'Presets refer to Saved Secrets; their values never travel.',
                dashboardAccess: 'People need access to this Project to open its Dashboard. People you add open it as themselves. Widgets, definitions, connections, machines and repositories each need their own access.',
            },
            privateChoices: {
                title: 'Private connection choices',
                account: ({ widget, service }) => `${widget} uses your ${service} account`,
                letViewersPick: 'Let viewers pick',
                removeChoice: 'Remove the choice',
                authoredInput: ({ widget }) => `Edit ${widget} to remove its private inputs before sharing.`,
            },
            linkedWorkflows: {
                title: ({ audience }) => `Also share this preset’s Workflows with ${audience}?`,
                shared: 'Shared',
                loadFailed: 'Couldn’t load the Workflows that use this preset.',
                notNow: 'Not now',
            },
            usedByCrew: {
                title: ({ audience }) => `Also share what this crew uses with ${audience}?`,
                hint: 'Without these, the rows that use them can’t start.',
                shareAll: 'Share all',
                loadFailed: 'Couldn’t load what this crew uses.',
            },
            chartParts: {
                needsBoth: ({ database, query }) => `To open it, they also need its query${query} and read access to the database${database}.`,
                needsQuery: ({ query }) => `To open it, they also need its query${query}.`,
                needsDatabase: ({ database }) => `To open it, they also need read access to the database${database}.`,
                shareBoth: 'Share these too',
                shareQuery: 'Share the query',
                shareDatabase: 'Share the database',
                missingFor: ({ names }) => `Still missing for ${names}.`,
                queryMissingFor: ({ names }) => `The query is still missing for ${names}.`,
                databaseMissingFor: ({ names }) => `The database is still missing for ${names}.`,
                queryBelongsTo: ({ name }) => `The query belongs to ${name}, who can share it.`,
                queryBelongsToOther: 'The query belongs to somebody else, who can share it.',
                databaseBelongsTo: ({ name }) => `The database belongs to ${name}, who can share it.`,
                databaseBelongsToOther: 'The database belongs to somebody else, who can share it.',
                teamsOnly: ({ names }) => `Only a Team or Group can get read access to the database, not ${names}.`,
                groupGuests: ({ name }) => `Guests in ${name} can read it too.`,
                groupGuestsUnknown: ({ name }) => `${name} may include guests, who can read it too.`,
                file: ({ database }) => `The database${database} is a file on a computer, so it can’t be shared.`,
                fileAndQuery: ({ query }) => `They don’t have the query${query} either.`,
                ownPage: 'Share the database from its own page.',
                queryFailed: 'The query wasn’t shared.',
                databaseFailed: 'The database wasn’t shared.',
                queryStays: ({ names }) => `The query stays shared with ${names}.`,
                databaseStays: ({ names }) => `The database stays shared with ${names}.`,
                openQuery: 'Open the query',
                openDatabase: 'Open the database',
                checkFailed: 'Couldn’t check whether they can open it.',
                named: ({ name }) => ` “${name}”`,
            },
            errors: {
                unavailable: 'Sharing isn’t available here yet.',
                ownerOnly: 'Only the owner or an administrator can change who has access.',
                noAccess: 'You no longer have access.',
                notFound: 'This is no longer available.',
                subjectUnavailable: 'This person, group, or Team can’t receive access.',
                failed: 'Couldn’t update sharing. Try again.',
            },
        },
    } } satisfies Pick<Record<string, ShareSheetTranslations>, "en">;
