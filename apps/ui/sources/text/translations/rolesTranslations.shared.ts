

export type RolesTranslations = Readonly<{
    rail: Readonly<{
        label: string;
        title: string;
        searchPlaceholder: string;
        empty: string;
        emptyWithManage: string;
        footer: string;
        uses: (params: Readonly<{ label: string }>) => string;
        manage: string;
        engineAppliesOnStart: string;
        defaultEngine: string;
        activeAccessibilityLabel: string;
        chooseEngine: string;
        unavailableRole: string;
    }>;
    /** What each built-in role is for, in one line, for the person choosing it. */
    builtIn: Readonly<Record<'orchestrator' | 'planner' | 'builder' | 'reviewer' | 'judge' | 'second_opinion' | 'scout' | 'approval_reviewer' | 'assistant', string>>;
    /** A built-in role's own name; `second_opinion` is `settings.secondOpinionTitle`. */
    builtInNames: Readonly<Record<'orchestrator' | 'planner' | 'builder' | 'reviewer' | 'judge' | 'scout' | 'approval_reviewer' | 'assistant', string>>;
    settings: Readonly<{
        description: string;
        count: (params: Readonly<{ count: number }>) => string;
        newRole: string;
        groupBuiltIn: string;
        groupYours: string;
        groupShared: string;
        groupPlugins: string;
        edited: string;
        sourceBuiltIn: string;
        sourceYours: string;
        sourceShared: string;
        sourcePlugin: (params: Readonly<{ plugin: string }>) => string;
        usedBySessions: (params: Readonly<{ count: number }>) => string;
        usedByCrews: (params: Readonly<{ count: number; names: string }>) => string;
        migrated: string;
        migratedNote: (params: Readonly<{ names: readonly string[] }>) => string;
        duplicate: string;
        duplicateName: (params: Readonly<{ name: string }>) => string;
        platformDefault: string;
        runsAsThisSession: string;
        runsAsOrchestratorDescription: string;
        readOnly: string;
        engineChooseMigrated: string;
        nameTitle: string;
        newRoleName: string;
        nameRole: string;
        createRole: string;
        /** What stands in an empty instructions field. */
        instructionsExample: string;
        instructionsTitle: string;
        instructionsDescription: string;
        automationsDescription: string;
        builtInNote: string;
        resetToDefault: string;
        readOnlyNote: string;
        howItRunsTitle: string;
        engineTitle: string;
        engineDescription: string;
        engineYourPick: string;
        engineFollowsDefault: string;
        engineUnavailable: string;
        runsAsTitle: string;
        runsAsSession: string;
        runsAsBackgroundRun: string;
        runsAsSessionDescription: string;
        runsAsBackgroundDescription: string;
        changeFilesTitle: string;
        changeFilesDescription: string;
        changeFilesNever: string;
        changeFilesAsk: string;
        changeFilesYes: string;
        secondOpinionTitle: string;
        secondOpinionDescription: string;
        secondOpinionOff: string;
        secondOpinionEncouraged: string;
        canDelegateToOtherRolesTitle: string;
        canDelegateToOtherRolesDescription: string;
        enabledTitle: string;
        enabledDescription: string;
        advancedTitle: string;
        launchProfileTitle: string;
        launchProfileDescription: string;
        launchProfileNone: string;
        profileUnavailable: string;
        previewTitle: string;
        previewDescription: string;
        deleteRole: string;
        bulkDeleteTitle: (params: Readonly<{ count: number }>) => string;
        bulkDeleteConfirm: (params: Readonly<{ count: number }>) => string;
        bulkDeleteBody: string;
        deleteConfirmTitle: string;
        deleteConfirmBody: (params: Readonly<{ name: string }>) => string;
        share: string;
        sendCopyFailed: string;
        saveFailed: string;
        loadFailed: string;
    }>;
    delegation: Readonly<{
        approvalReviewer: string;
        approvalReviewerDescription: string;
        approvedByReviewer: string;
        depthTitle: string;
        depthDescription: string;
        depthSetting: string;
        depthUnlimited: string;
        depthSettingDescription: (params: Readonly<{ count: number }>) => string;
        ladderRoot: string;
        ladderRootDetail: string;
        ladderLevel: (params: Readonly<{ level: number }>) => string;
        /** Who starts work at this level: the level above it, so no two steps say the same. */
        ladderLevelDetail: (params: Readonly<{ level: number }>) => string;
        ladderRefused: string;
        ladderRefusedDetail: (params: Readonly<{ level: number }>) => string;
    }>;
    session: Readonly<{
        useDefaults: string;
        crossOwnerNote: string;
        addRole: string;
        addRoleConfirm: string;
        namePlaceholder: string;
        instructionsPlaceholder: string;
        notesTitle: string;
        notesPlaceholder: string;
        applyToReports: string;
        handsOffTitle: string;
        handsOffDescription: string;
        asksDescription: string;
        handsOffSessionRestriction: string;
        saveFailed: string;
        sectionTitle: string;
        allRoles: string;
        inUse: (params: Readonly<{ count: number }>) => string;
        changedHere: string;
        addedHere: string;
        reset: string;
        runsInBackground: string;
        approvalReviewerFollowsDefault: (params: Readonly<{ value: string }>) => string;
        approvalReviewerOverride: (params: Readonly<{ value: string }>) => string;
        newRoleForSession: string;
        changeForSession: string;
        editNotes: string;
        more: string;
        info: string;
        countChanged: (params: Readonly<{ count: number }>) => string;
        countAdded: (params: Readonly<{ count: number }>) => string;
        addNotes: string;
        refusal: Readonly<{
            runtimeUnavailableTitle: string;
            runtimeUnavailableBody: string;
            stoppedTitle: string;
            stoppedBody: string;
            unenforceableTitle: string;
            unenforceableBody: string;
            restartRequiredTitle: string;
            restartRequiredBody: string;
            roleUnavailableTitle: string;
            roleUnavailableBody: string;
        }>;
    }>;
    profiles: Readonly<{
        sharedWithYouTitle: string;
        sharedWithYouDescription: string;
        share: string;
        shareFailedTitle: string;
        shareNeedsSavedSecrets: string;
        shareAwaitingApproval: string;
    }>;
}>;


export function createRolesTranslationsEnglish(depthUnlimited: string) {
    return { en: {
        rail: {
            chooseEngine: 'Choose an engine',
            unavailableRole: 'No longer available',
            label: 'Roles',
            title: 'Role',
            searchPlaceholder: 'Search roles…',
            empty: 'No roles yet.',
            emptyWithManage: 'No roles yet. Add one in Manage roles.',
            footer: 'A role brings its own instructions, agent and model, and how it runs.',
            uses: ({ label }: { label: string }) => `Uses ${label}`,
            manage: 'Manage roles',
            engineAppliesOnStart: 'The agent applies when this role starts',
            defaultEngine: 'Default agent',
            activeAccessibilityLabel: 'Roles, a role is in use',
        },
        builtIn: {
            orchestrator: "Leads a piece of work and hands parts of it to other agents",
            planner: "Works out the plan before anything is built",
            builder: "Makes the change and checks that it works",
            reviewer: "Reviews a change and points to what to fix",
            judge: "Settles disputed findings and says when a goal is met",
            second_opinion: "An independent check before you go ahead",
            scout: "Looks through the code and answers with where things are",
            approval_reviewer: "Answers low-risk permission requests and asks you about the rest",
            assistant: "Works with documents and answers questions",
        },
        builtInNames: {
            orchestrator: "Orchestrator",
            planner: "Planner",
            builder: "Builder",
            reviewer: "Reviewer",
            judge: "Judge",
            scout: "Scout",
            approval_reviewer: "Approval reviewer",
            assistant: "Assistant",
        },
        settings: {
            duplicate: 'Duplicate',
            duplicateName: ({ name }) => `${name} copy`,
            platformDefault: 'Happier’s version · follows updates',
            runsAsThisSession: 'Runs in the session',
            runsAsOrchestratorDescription: 'A coordinator is the session you switch it on in.',
            readOnly: 'Read-only',
            engineChooseMigrated: 'No agent came over from 0.2. Choose one, or it follows your default agent.',
            description: 'Who does each kind of work. Workflows and coordinators ask for a role; the role says how to run it.',
            count: ({ count }) => (count === 1 ? '1 role' : `${count} roles`),
            newRole: 'New role',
            groupBuiltIn: 'Built-in',
            groupYours: 'Yours',
            groupShared: 'Shared with you',
            groupPlugins: 'From plugins',
            edited: 'Edited',
            sourceBuiltIn: 'Built-in',
            sourceYours: 'Yours',
            sourceShared: 'Shared with you',
            sourcePlugin: ({ plugin }) => `From ${plugin}`,
            usedBySessions: ({ count }) => (count === 1 ? 'used by 1 session' : `used by ${count} sessions`),
            usedByCrews: ({ count, names }) => (count === 1 ? `used by the crew ${names}` : `used by the crews ${names}`),
            migrated: 'from 0.2 sub-agents',
            migratedNote: ({ names }) => (names.length === 1 ? `${names[0]} came from your 0.2 sub-agents guidance: its description is now its instructions, and it kept its agent and model.` : `${names.join(', ')} came from your 0.2 sub-agents guidance: each description is now the instructions, and each kept its agent and model.`),
            nameTitle: 'Name',
            newRoleName: 'Untitled role',
            nameRole: 'Name this role',
            createRole: 'Create role',
            instructionsExample: 'Review a change for bugs, risks and missing tests. Don’t edit files…',
            instructionsTitle: 'Instructions',
            instructionsDescription: 'What it does and how it reports. Agents read this when they hand out work.',
            automationsDescription: 'Workflows that run in every session this Role runs, in a crew or on its own.',
            builtInNote: 'Built-in Role: change any field; Reset returns it to Happier’s version.',
            resetToDefault: 'Reset to default',
            readOnlyNote: 'The original role is read-only. Customize your instructions here; Reset restores the original.',
            howItRunsTitle: 'How it runs',
            engineTitle: 'Agent',
            engineDescription: 'Used when a preset or crew doesn’t pick one',
            engineYourPick: 'Your pick in New session',
            engineFollowsDefault: 'Follows your default agent.',
            engineUnavailable: 'Unavailable here. Choose an agent.',
            runsAsTitle: 'Runs in',
            runsAsSession: 'Session',
            runsAsBackgroundRun: 'Background run',
            runsAsSessionDescription: 'A session you can open and steer.',
            runsAsBackgroundDescription: 'Runs in the background and reports back; there is no session to steer.',
            changeFilesTitle: 'Can change files',
            changeFilesDescription: 'The most it may do, whatever starts it',
            changeFilesNever: 'Never',
            changeFilesAsk: 'After asking',
            changeFilesYes: 'Yes',
            secondOpinionTitle: 'Independent check',
            secondOpinionDescription: 'Encouraged asks it to consider a second opinion before a pull request or before calling work done.',
            secondOpinionOff: 'Off',
            secondOpinionEncouraged: 'Encouraged',
            canDelegateToOtherRolesTitle: 'Can start other sessions',
            canDelegateToOtherRolesDescription: 'Needed to lead a crew',
            enabledTitle: 'Available',
            enabledDescription: 'Shown when you choose a role, and offered to roles that delegate.',
            advancedTitle: 'Advanced',
            launchProfileTitle: 'Preset',
            launchProfileDescription: 'Env, permissions, machine',
            launchProfileNone: 'None',
            profileUnavailable: 'Preset unavailable',
            previewTitle: 'What agents read',
            previewDescription: 'The exact text sent with each message.',
            deleteRole: 'Delete role',
            bulkDeleteTitle: ({ count }: { count: number }) => `Delete ${count} selected roles?`,
            bulkDeleteConfirm: ({ count }: { count: number }) => `Delete ${count} roles`,
            bulkDeleteBody: 'These roles are removed for you and everyone they are shared with. Sessions that already use them keep their copy.',
            deleteConfirmTitle: 'Delete this role?',
            deleteConfirmBody: ({ name }) => `${name} is removed for you and everyone it is shared with. Sessions that already use it keep their copy.`,
            share: 'Share…',
            sendCopyFailed: 'Couldn’t send a copy.',
            saveFailed: 'Couldn’t save the role.',
            loadFailed: 'Couldn’t load your roles.',
        },
        delegation: {
            depthTitle: 'Work depth',
            approvalReviewer: 'Approval reviewer',
            approvalReviewerDescription: 'Review low-risk requests automatically, once only. Sensitive actions still need you. Applies in Default and Accept edits modes.',
            approvedByReviewer: 'Allowed once by Approval reviewer',
            depthDescription: 'Sessions, background runs and workflows that agents start can start more. You can set a depth limit. Anything you start yourself is never limited.',
            depthSetting: 'How far agents can hand off work',
            depthUnlimited,
            depthSettingDescription: ({ count }) => (count === 1
                ? 'One level. Past that, the agent is told to do the work itself.'
                : `${count} levels. Past that, the agent is told to do the work itself.`),
            ladderRoot: 'Work you start',
            ladderRootDetail: 'You started this · never limited',
            ladderLevel: ({ level }) => `Level ${level}`,
            ladderLevelDetail: ({ level }) => (level === 1 ? 'Started by an agent in work you start' : `Started by an agent at level ${level - 1}`),
            ladderRefused: 'One more hand-off',
            ladderRefusedDetail: ({ level }) => `Level ${level} · refused; the agent does it itself`,
        },
        session: {
            refusal: {
                runtimeUnavailableTitle: 'Start the session to change its role',
                runtimeUnavailableBody: 'This session is not serving role changes. Start or resume it, then choose the role again.',
                stoppedTitle: 'This session is stopped',
                stoppedBody: 'Continue the session, then save again.',
                unenforceableTitle: 'This agent can’t run hands-off',
                unenforceableBody: 'The role is hands-off, and this session’s agent has no way to hold back its own file edits. Turn Hands-off off for the role, or start it in a new session on an agent that supports it.',
                restartRequiredTitle: 'Hands-off can’t apply right now',
                restartRequiredBody: 'This agent changes hands-off only between turns or when the session starts. Let the current turn finish, or restart the session, then choose the role again.',
                roleUnavailableTitle: 'That role is unavailable in this session',
                roleUnavailableBody: 'If you saved this role after the session began, start a new session or choose another role.',
            },
            useDefaults: 'Use default roles',
            crossOwnerNote: 'Roles were copied when it started.',
            addRole: 'Add a role for this session',
            addRoleConfirm: 'Add role',
            namePlaceholder: 'Role name',
            instructionsPlaceholder: 'What this role does and when to use it',
            notesTitle: 'Notes',
            notesPlaceholder: 'Anything every session under this one should know',
            applyToReports: 'Apply roles to sessions under it',
            handsOffTitle: 'Hands-off',
            handsOffDescription: 'Plans and delegates; doesn’t edit files.',
            asksDescription: 'Asks before it changes files.',
            handsOffSessionRestriction: 'This Session blocks file edits.',
            saveFailed: 'Couldn’t save this change.',
            sectionTitle: 'Roles',
            allRoles: 'All roles',
            inUse: ({ count }) => `${count} in use`,
            changedHere: 'Changed here',
            addedHere: 'Added here',
            reset: 'Reset',
            runsInBackground: 'runs in the background',
            approvalReviewerFollowsDefault: ({ value }) => `Follows your default · ${value}`,
            approvalReviewerOverride: ({ value }) => `Set here · your default is ${value}`,
            newRoleForSession: 'New role for this session',
            changeForSession: 'Change for this session',
            editNotes: 'Edit notes',
            more: 'More',
            info: 'Roles apply to this session and the sessions under it.',
            countChanged: ({ count }) => `${count} changed`,
            countAdded: ({ count }) => `${count} added`,
            addNotes: 'Add notes for how this session should orchestrate',
        },
        profiles: {
            sharedWithYouTitle: 'Shared with you',
            sharedWithYouDescription: 'Presets people and Teams share with you. Secret values stay with their owners.',
            share: 'Share…',
            shareFailedTitle: 'Couldn’t share this preset',
            shareNeedsSavedSecrets: 'Secret values never travel. Move each value in this preset into a Saved Secret and link it, then share again.',
            shareAwaitingApproval: 'Publishing this preset is waiting for approval. Once it’s approved, choose Share… again.',
        },
    } } as const satisfies Pick<Record<string, RolesTranslations>, "en">;
}
