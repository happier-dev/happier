

export type Count = Readonly<{ count: number }>;



export type Machine = Readonly<{ machine: string }>;



export type Reviewer = Readonly<{ reviewer: string }>;



export type RunPageTranslations = Readonly<{
    untitledRun: string;
    intentTitles: Readonly<{ review: string; plan: string; delegate: string; sideQuestion: string; scmDiffSummary: string }>;
    thisMachine: string;
    menu: Readonly<{
        cancelResponse: string;
        copyResult: string;
        showInTranscript: string;
        runDetails: string;
        agent: string;
        permissions: string;
        speed: string;
        requestedSpeed: string;
        speedStandard: string;
        speedFast: string;
        kind: string;
        finishesOnItsOwn: string;
        selectionInherited: string;
        selectionExplicit: string;
        selectionIndependent: string;
        selectionRetained: string;
        selectionChoose: string;
        selectionChooseDetail: string;
        staysOpen: string;
        started: string;
        run: string;
        process: string;
    }>;
    /** A guest opens work on the owner's computer, which they were not given. */
    machineNotShared: string;
    opening: Readonly<{ reading: (params: Machine) => string }>;
    /** Beside an unreachable or lost run: what stands below was read from the Home. */
    savedConversation: string;
    gone: Readonly<{
        title: (params: Machine) => string;
        reason: string;
        closeTab: string;
        /** A listed Run whose Session was removed: its details went with the Session. */
        sessionRemoved: Readonly<{ title: string; reason: (params: Machine) => string }>;
    }>;
    stopFailed: Readonly<{
        title: Readonly<{ review: string; plan: string; delegate: string; run: string }>;
        reasonWithOthers: (params: Machine & Count) => string;
        reasonAlone: (params: Machine) => string;
        stopSession: string;
    }>;
    steps: Readonly<{
        title: string;
        count: (params: Count) => string;
    }>;
    review: Readonly<{
        findings: string;
        findingsCount: (params: Count) => string;
        highCount: (params: Count) => string;
        severity: Readonly<{ blocker: string; high: string; medium: string; low: string; nit: string }>;
        severityGroup: Readonly<{ blockers: string; shouldFix: string; nits: string }>;
        triageLabel: string;
        reviewerAsks: string;
        answer: string;
        askAboutThis: string;
        createTask: string;
        fixesSelected: (params: Count) => string;
        noFixesSelected: string;
        implementFixes: (params: Count) => string;
        /** What the Agent of a new Session is asked; the findings are attached as cards. */
        implementFixesRequest: (params: Readonly<{ count: number }>) => string;
        couldNotSaveChoice: string;
        questionNotKept: string;
        answerMissing: string;
        reviewers: string;
        findingTotal: (params: Count) => string;
        moreFindings: (params: Count) => string;
        fixesToImplement: (params: Count) => string;
        verifiedFirst: string;
        replies: (params: Count) => string;
        updatedAfterQuestion: string;
        where: string;
        howItWasVerified: string;
        conversation: string;
        /** "Claude found it": the reviewer that reported the finding first. */
        foundIt: (params: Reviewer) => string;
        /** "Codex agrees": another reviewer that reported the same finding. */
        agrees: (params: Reviewer) => string;
        reviewerUpdated: (params: Reviewer) => string;
        askPlaceholder: string;
        askReviewerPlaceholder: string;
        toReviewer: (params: Reviewer) => string;
        followUpsGoTo: (params: Reviewer) => string;
        waitingForAnswer: (params: Reviewer) => string;
        waitingForAnswers: string;
        both: string;
        reviewerCount: (params: Count) => string;
        askReviewersPlaceholder: string;
        followUpsGoToAll: (params: Count) => string;
        stillReviewing: string;
        reviewerDidNotFinish: string;
        reviewersNotStarted: (params: Count) => string;
        reviewerNotStarted: (params: Reviewer) => string;
        notSaved: string;
        decisionsUnavailable: string;
        findingsUnavailable: string;
        followUpUnavailable: Readonly<{
            notResumable: string;
            ended: string;
            resumeUnavailable: string;
            busy: string;
            failed: string;
        }>;
    }>;
    launcher: Readonly<{
        titles: Readonly<{ review: string; plan: string; delegate: string }>;
        descriptions: Readonly<{
            review: (params: Readonly<{ folder: string }>) => string;
            plan: (params: Machine) => string;
            delegate: (params: Machine) => string;
        }>;
        whatFor: string;
        who: Readonly<{ review: string; plan: string; delegate: string }>;
        selectedCount: (params: Count) => string;
        focus: Readonly<{ review: string; plan: string; delegate: string }>;
        start: Readonly<{
            review: (params: Count) => string;
            plan: string;
            delegate: string;
        }>;
        runsOn: (params: Machine) => string;
        checking: string;
        unavailableTitle: string;
        unavailableReason: string;
        /** A colleague in a shared Session: Reviews, plans and tasks start with its owner's sign-ins. */
        ownerOnly: string;
    }>;
}>;


export const runPageTranslationsEnglish = { en: {
        untitledRun: 'Agent run',
        intentTitles: { review: 'Review', plan: 'Plan', delegate: 'Delegated task', sideQuestion: 'Side question', scmDiffSummary: 'Change summary' },
        thisMachine: 'this machine',
        menu: {
            cancelResponse: 'Stop this response',
            copyResult: 'Copy result',
            showInTranscript: 'Show in transcript',
            runDetails: 'Run details',
            agent: 'Agent',
            permissions: 'Permissions',
            speed: 'Speed',
            requestedSpeed: 'Requested speed',
            speedStandard: 'Standard',
            speedFast: 'Fast',
            kind: 'Kind',
            finishesOnItsOwn: 'Finishes on its own',
            selectionInherited: 'Inherit session',
            selectionExplicit: 'Chosen for this run',
            selectionIndependent: 'Account default',
            selectionRetained: 'Kept from its start',
            selectionChoose: 'Choose for this run',
            selectionChooseDetail: 'Pick a model and where it runs through',
            staysOpen: 'Stays open',
            started: 'Started',
            run: 'Run',
            process: 'Process',
        },
        machineNotShared: 'This runs on the session owner’s computer, which isn’t shared with you. Ask the session owner to do it.',
        opening: { reading: ({ machine }) => `Reading it from ${machine}.` },
        savedConversation: 'This is the saved conversation.',
        gone: {
            title: ({ machine }) => `This run is no longer on ${machine}`,
            reason: 'It isn’t kept there any more, and the part of the transcript that’s loaded doesn’t include it.',
            closeTab: 'Close tab',
            sessionRemoved: {
                title: 'This run’s details are gone',
                reason: ({ machine }) => `Its session was removed, so they aren’t kept any more. ${machine} still lists the run.`,
            },
        },
        stopFailed: {
            title: {
                review: 'Couldn’t stop this review',
                plan: 'Couldn’t stop this plan',
                delegate: 'Couldn’t stop this task',
                run: 'Couldn’t stop this run',
            },
            reasonWithOthers: ({ machine, count }) => `${machine} didn’t confirm the stop. You can stop the whole session instead — that also stops the ${count} other ${count === 1 ? 'agent' : 'agents'} running in it.`,
            reasonAlone: ({ machine }) => `${machine} didn’t confirm the stop. You can stop the whole session instead.`,
            stopSession: 'Stop session…',
        },
        steps: {
            title: 'How it got there',
            count: ({ count }) => (count === 1 ? '1 step' : `${count} steps`),
        },
        review: {
            findings: 'Findings',
            findingsCount: ({ count }) => `${count}`,
            highCount: ({ count }) => `${count} high`,
            severity: { blocker: 'Blocker', high: 'High', medium: 'Medium', low: 'Low', nit: 'Nit' },
            severityGroup: { blockers: 'Blockers', shouldFix: 'Should fix', nits: 'Nits' },
            triageLabel: 'What to do with this finding',
            reviewerAsks: 'The reviewer asks',
            answer: 'Answer',
            askAboutThis: 'Ask about this',
            createTask: 'Create task',
            fixesSelected: ({ count }) => (count === 1 ? '1 fix selected' : `${count} fixes selected`),
            noFixesSelected: 'Choose what to fix',
            implementFixes: ({ count }) => (count === 1 ? 'Fix 1 finding' : count > 1 ? `Fix ${count} findings` : 'Fix findings'),
            implementFixesRequest: ({ count }) => `Fix the ${count === 1 ? 'review finding' : `${count} review findings`} attached here. Check first and dismiss anything that is wrong. Test the change, mark what you fixed as resolved, then tell me what you fixed and what you dismissed.`,
            couldNotSaveChoice: 'Couldn’t save your choice.',
            questionNotKept: 'Your question was sent, but couldn’t be saved with the finding.',
            answerMissing: 'The reviewer’s run ended, but no answer arrived here.',
            reviewers: 'Reviewers',
            findingTotal: ({ count }) => (count === 1 ? '1 finding' : `${count} findings`),
            moreFindings: ({ count }) => (count === 1 ? '1 more finding' : `${count} more findings`),
            fixesToImplement: ({ count }) => (count === 1 ? '1 fix to implement' : `${count} fixes to implement`),
            verifiedFirst: 'Each is verified first, then fixed',
            replies: ({ count }) => (count === 1 ? '1 reply' : `${count} replies`),
            updatedAfterQuestion: 'Updated after your question',
            where: 'Where',
            howItWasVerified: 'How it was verified',
            conversation: 'Conversation',
            foundIt: ({ reviewer }) => `${reviewer} found it`,
            agrees: ({ reviewer }) => `${reviewer} agrees`,
            reviewerUpdated: ({ reviewer }) => `${reviewer} updated the finding`,
            askPlaceholder: 'Ask a follow-up about this finding…',
            askReviewerPlaceholder: 'Ask a follow-up…',
            toReviewer: ({ reviewer }) => `To ${reviewer}`,
            followUpsGoTo: ({ reviewer }) => `Follow-ups go to ${reviewer}`,
            waitingForAnswer: ({ reviewer }) => `Waiting for ${reviewer}…`,
            waitingForAnswers: 'Waiting for the reviewers…',
            both: 'Both',
            reviewerCount: ({ count }) => `${count} reviewers`,
            askReviewersPlaceholder: 'Ask a follow-up…',
            followUpsGoToAll: ({ count }) => (count === 2 ? 'Follow-ups go to both reviewers' : `Follow-ups go to all ${count} reviewers`),
            stillReviewing: 'Still reviewing',
            reviewerDidNotFinish: 'Didn’t finish',
            reviewersNotStarted: ({ count }) => (count === 1 ? 'A reviewer didn’t start' : `${count} reviewers didn’t start`),
            reviewerNotStarted: ({ reviewer }) => `${reviewer} couldn’t start.`,
            notSaved: 'This finding wasn’t saved, so it can’t take a decision yet.',
            decisionsUnavailable: 'Couldn’t load your decisions.',
            findingsUnavailable: 'Couldn’t load the findings.',
            followUpUnavailable: {
                notResumable: 'This review ended; follow-ups need a review that stays open.',
                ended: 'This review didn’t finish, so it can’t take follow-ups.',
                resumeUnavailable: 'The reviewer can’t be reached on this machine any more.',
                busy: 'The reviewer is still busy. Try again in a moment.',
                failed: 'Couldn’t send your question.',
            },
        },
        launcher: {
            titles: { review: 'Ask for a review', plan: 'Ask for a plan', delegate: 'Hand off a task' },
            descriptions: {
                review: ({ folder }) => `Each agent reviews the changes in ${folder} on its own; you get one result from each, here.`,
                plan: ({ machine }) => `The agent reads the code on ${machine} and proposes a plan here. Some agents can still make edits.`,
                delegate: ({ machine }) => `The agent works on ${machine} with the permissions below and reports back here.`,
            },
            whatFor: 'What for',
            who: { review: 'Who reviews', plan: 'Who plans', delegate: 'Who does it' },
            selectedCount: ({ count }) => `${count} selected`,
            focus: {
                review: 'What should they focus on?',
                plan: 'What should the plan cover?',
                delegate: 'What should it do?',
            },
            start: {
                review: ({ count }) => (count > 1 ? `Start ${count} reviews` : 'Start review'),
                plan: 'Start plan',
                delegate: 'Start task',
            },
            runsOn: ({ machine }) => `Runs on ${machine}`,
            checking: 'Checking which agents can run here',
            unavailableTitle: 'Agents can’t start in this session',
            unavailableReason: 'Its machine doesn’t offer reviews, plans or delegated tasks right now.',
            ownerOnly: 'Only this session’s owner can start this here.',
        },
    } } as const satisfies Pick<Record<string, RunPageTranslations>, "en">;