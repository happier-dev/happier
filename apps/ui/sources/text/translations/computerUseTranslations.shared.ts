

export type MachineParams = Readonly<{ machine: string }>;



export type ComputerUseTranslations = Readonly<{
    /** Machine page → Computer control: the providers agents use to see and control the screen. */
    providers: Readonly<{
        pageDescription: (params: MachineParams) => string;
        sectionTitle: string;
        sectionDescription: string;
        offlineDescription: () => string;
        cuaDescription: string;
        agentDesktopDescription: string;
        status: Readonly<{ checking: string; installsOnEnable: string; installing: string; installed: string; missing: string; failed: string; unavailable: string }>;
        install: string;
        retry: string;
        /** Where the default's switch would be: it is always on. */
        defaultTitle: string;
        makeDefault: string;
        loadFailedTitle: string;
        saveFailed: string;
        summaryPair: (params: Readonly<{ first: string; second: string }>) => string;
        /** "Cua, not installed": the default provider named with why agents cannot use it yet. */
        summaryNotInstalled: (params: Readonly<{ name: string }>) => string;
        summaryUnavailable: (params: Readonly<{ name: string }>) => string;
    }>;
    approval: Readonly<{
        /** The approval page section that says what happens on the computer. */
        sectionTitle: string;
        act: Readonly<{
            list: string;
            see: string;
            read: string;
            move: string;
            click: string;
            press: string;
            type: string;
            share: string;
        }>;
        windowOn: (params: MachineParams) => string;
        screenOf: (params: MachineParams) => string;
        windowsOn: (params: MachineParams) => string;
        window: string;
        screen: string;
        /** The whole screen inside a sentence ("The latest picture of the whole screen"). */
        screenInSentence: string;
        windows: string;
        typedLabel: string;
        keyLabel: string;
        listConsequence: string;
        seeConsequence: string;
        useConsequence: string;
        targetOn: (params: Readonly<{ machine: string; target: string }>) => string;
        /** The one act line of a Computer ask that lands in a window, or on a whole display. */
        actIn: (params: Readonly<{ act: string; target: string }>) => string;
        actOnScreen: (params: Readonly<{ act: string }>) => string;
        chooseFirst: string;
        cropA11y: (params: Readonly<{ target: string }>) => string;
        suggestsWindow: (params: Readonly<{ agent: string; target: string }>) => string;
    }>;
    request: Readonly<{
        title: (params: Readonly<{ agent: string; machine: string }>) => string;
        body: string;
        choose: string;
        change: string;
        shared: (params: Readonly<{ target: string }>) => string;
        watch: string;
    }>;
    picker: Readonly<{
        title: (params: Readonly<{ agent: string }>) => string;
        description: (params: Readonly<{ agent: string }>) => string;
        /** No Session agent to name (a Machine's own Computer page). */
        titleMachine: string;
        descriptionMachine: string;
        windows: string;
        screens: string;
        /** A shared Use person's own personal display, and why it cannot open yet. */
        ownDesktop: string;
        ownDesktopUnavailableTitle: (params: Readonly<{ machine: string }>) => string;
        ownDesktopUnavailableBody: (params: Readonly<{ machine: string }>) => string;
        ownDesktopIdentityBody: (params: Readonly<{ machine: string }>) => string;
        untitledWindow: string;
        screenLabel: (params: Readonly<{ index: string }>) => string;
        share: string;
        shareScreen: string;
        shareApp: (params: Readonly<{ app: string }>) => string;
        stopSharing: string;
        loadingTitle: (params: Readonly<{ machine: string }>) => string;
        noScreenTitle: (params: Readonly<{ machine: string }>) => string;
        noScreenSessionTitle: string;
        noScreenBody: string;
        unsupportedTitle: (params: Readonly<{ machine: string }>) => string;
        unsupportedBody: string;
        failedTitle: (params: Readonly<{ machine: string }>) => string;
        failedBody: string;
        emptyTitle: (params: Readonly<{ machine: string }>) => string;
        emptyBody: string;
        tryAgain: string;
        inUse: string;
        closed: string;
        selectFailed: string;
        otherMachineTitle: (params: Readonly<{ machine: string }>) => string;
        otherMachineBody: string;
        purpose: (params: Readonly<{ session: string }>) => string;
        purposeIn: (params: Readonly<{ project: string; session: string }>) => string;
        access: (params: Readonly<{ agent: string }>) => string;
        /** The agentless forms, said while no agent resolves (never a fallback name mid-sentence). */
        accessMachine: string;
        accessValue: string;
        accessSee: string;
        accessSeeHint: (params: Readonly<{ agent: string }>) => string;
        accessSeeHintMachine: string;
        accessUseHint: (params: Readonly<{ agent: string }>) => string;
        accessUseHintMachine: string;
        displayUnavailable: string;
        /** What sharing a whole display exposes, said before it is shared. */
        voiceShareTitle: (params: Readonly<{ source: string }>) => string;
        voiceShareScreenshots: (params: Readonly<{ agent: string }>) => string;
        /** Instead of the screenshots, when the chosen Voice takes no pictures. */
        voiceShareTextOnly: (params: Readonly<{ agent: string }>) => string;
        voiceShareUse: string;
        wholeDisplayBody: (params: Readonly<{ display: string }>) => string;
        /** Show Happier: its three source tabs with one line each, then where the share goes. */
        tabBrowser: string;
        tabBrowserLine: string;
        tabWindow: string;
        tabWindowLine: string;
        tabDisplayLine: string;
        displayExposure: string;
        goesTo: (params: Readonly<{ destination: string }>) => string;
        shareTab: string;
        shareWholeDisplay: string;
        accessSeeOnly: (params: Readonly<{ agent: string }>) => string;
        accessSeeShort: string;
        /** The question before a whole display is shared. */
        wholeDisplayTitle: string;
        allowViewing: string;
        allowInput: string;
        shareDisplay: string;
        policyBoth: (params: Readonly<{ agent: string }>) => string;
        policyBothMachine: string;
        policyInput: (params: Readonly<{ agent: string }>) => string;
        policyInputMachine: string;
        policyCapture: (params: Readonly<{ agent: string }>) => string;
        policyCaptureMachine: string;
        policyNone: (params: Readonly<{ agent: string }>) => string;
        policyNoneMachine: string;
        policyChange: string;
        suggests: (params: Readonly<{ agent: string }>) => string;
        suggestsMachine: string;
        usingIt: string;
        displayShared: string;
        refresh: string;
    }>;
    permission: Readonly<{
        input: string;
        denied: string;
        opened: (params: Readonly<{ machine: string }>) => string;
        openFailed: string;
        capture: string;
        captureFor: string;
        inputFor: string;
        granted: string;
        unknown: string;
        checkAgain: string;
        title: (params: Readonly<{ machine: string }>) => string;
        body: (params: Readonly<{ machine: string }>) => string;
        unknownTitle: (params: Readonly<{ machine: string }>) => string;
        openPrivacy: (params: Readonly<{ machine: string }>) => string;
    }>;
    presentation: Readonly<{
        agentUsing: (params: Readonly<{ agent: string; target: string }>) => string;
        agentCanUse: (params: Readonly<{ agent: string; target: string }>) => string;
        agentCanSee: (params: Readonly<{ agent: string; target: string }>) => string;
        connectingTitle: (params: Readonly<{ target: string }>) => string;
        unavailableTitle: string;
        stopFailed: string;
        stopping: string;
        unavailableBody: (params: Readonly<{ agent: string }>) => string;
        unavailableBodyMachine: string;
        endedTitle: (params: Readonly<{ target: string }>) => string;
        endedBody: (params: Readonly<{ agent: string }>) => string;
        stalled: string;
        inputA11y: (params: Readonly<{ target: string }>) => string;
        notSharedTitle: string;
        notSharedBody: (params: Readonly<{ agent: string }>) => string;
        /** No Session agent to name (a Machine's own Computer page). */
        notSharedBodyMachine: string;
        moreA11y: string;
        tabFallback: string;
        sourceComputer: string;
        sourceBrowser: string;
        sourceA11y: string;
        watchingA11y: (params: Readonly<{ source: string; machine: string }>) => string;
        presentedElsewhereTitle: string;
        presentedElsewhereBody: string;
        closeHint: string;
        agentWorkingOn: (params: Readonly<{ agent: string; machine: string }>) => string;
        watchingSourceA11y: (params: Readonly<{ source: string }>) => string;
        controlNotAllowed: string;
        seeOnly: string;
        unconfirmedWarning: (params: Readonly<{ agent: string; target: string; machine: string }>) => string;
        /** The phone band: the bar above already names the window. */
        unconfirmedWarningCompact: (params: Readonly<{ agent: string; machine: string }>) => string;
        unconfirmedStuckHint: (params: Readonly<{ machine: string }>) => string;
        driverMissing: string;
        driverInvalid: string;
        driverInstalling: string;
        driverRepairBody: (params: Readonly<{ machine: string }>) => string;
        repairDriver: string;
        geometryChanged: string;
        inputUnknown: string;
        paused: (params: Readonly<{ time: string }>) => string;
        offlineTitle: (params: Readonly<{ machine: string }>) => string;
        offlineBody: string;
        screenUnavailableTitle: (params: Readonly<{ machine: string }>) => string;
        screenUnavailableBody: string;
        openingTitle: (params: Readonly<{ target: string; machine: string }>) => string;
        openingBody: string;
        /** What the person allowed, as a fact in the viewer's bar. */
        canSee: string;
        canSeeAndUse: string;
        /** A Machine's own page while neither Voice nor an agent has the window. */
        openHere: (params: Readonly<{ target: string }>) => string;
        openHereDetail: string;
        /** While the agent stops: what the Machine is letting go of. */
        stoppingDetail: (params: MachineParams) => string;
    }>;
    strip: Readonly<{
        using: (params: Readonly<{ target: string }>) => string;
        on: (params: Readonly<{ machine: string }>) => string;
        stop: string;
        paused: (params: Readonly<{ agent: string }>) => string;
        pausedDetail: (params: Readonly<{ target: string }>) => string;
    }>;
    tool: Readonly<{
        capture: string;
        captureRunning: string;
        query: string;
        queryRunning: string;
        move: string;
        moveRunning: string;
        click: string;
        clickRunning: string;
        clickTarget: (params: Readonly<{ target: string }>) => string;
        type: string;
        typeRunning: string;
        typeTarget: (params: Readonly<{ target: string }>) => string;
        pressKey: (params: Readonly<{ key: string }>) => string;
        press: string;
        pressRunning: string;
        drag: string;
        wheel: string;
        mayHaveLanded: string;
        failed: string;
    }>;
}>;


export const computerUseTranslationsEnglish = { en: {
        providers: {
            pageDescription: ({ machine }) => `How agents see and control ${machine}’s screen.`,
            sectionTitle: "Providers",
            sectionDescription: "Agents use the default unless they ask for another provider that’s on.",
            offlineDescription: () => "Reconnect to change providers.",
            cuaDescription: "Fast. Works from what’s on screen.",
            agentDesktopDescription: "Acts on named controls. Slower, uses fewer tokens.",
            status: {
                checking: "Checking…",
                installsOnEnable: "Installs when on",
                installing: "Installing…",
                installed: "Installed",
                missing: "Not installed",
                failed: "Couldn’t install",
                unavailable: "Not available on this machine",
            },
            install: "Install",
            retry: "Try again",
            defaultTitle: "Default",
            makeDefault: "Make default",
            loadFailedTitle: "Can’t load computer control settings",
            saveFailed: "Couldn’t save the change",
            summaryPair: ({ first, second }) => `${first} and ${second}`,
            summaryNotInstalled: ({ name }) => `${name}, not installed`,
            summaryUnavailable: ({ name }) => `${name}, not available here`,
        },
        approval: {
            sectionTitle: 'On the computer',
            act: {
                list: 'See which windows are open',
                see: 'Take a screenshot',
                read: 'Read the text and controls',
                move: "Move the pointer",
                click: 'Click',
                press: 'Press a key',
                type: 'Type',
                share: 'Share a window',
            },
            windowOn: ({ machine }) => `A window on ${machine}`,
            screenOf: ({ machine }) => `The whole screen of ${machine}`,
            windowsOn: ({ machine }) => `The open windows on ${machine}`,
            window: 'A window',
            screen: 'The whole screen', screenInSentence: 'the whole screen',
            windows: 'The open windows',
            typedLabel: 'Text',
            keyLabel: 'Key',
            listConsequence: 'Only the names of the open windows are shared, not what is in them.',
            seeConsequence: 'Screenshots are shared with this session. No clicking or typing.',
            useConsequence: 'Input that reaches the machine can’t be undone. You can stop it at any time.',
            targetOn: ({ machine, target }) => `${target} on ${machine}`,
            actIn: ({ act, target }) => `${act} in ${target}?`,
            actOnScreen: ({ act }) => `${act} on the screen?`,
            chooseFirst: 'Choose the window first',
            cropA11y: ({ target }) => `The latest picture of ${target}`,
            suggestsWindow: ({ agent, target }) => `${agent} suggests “${target}”`,
        },
        request: {
            title: ({ agent, machine }) => `${agent} wants to use a window on ${machine}`,
            body: 'You choose the window. Nothing is shared until you do.',
            choose: 'Choose a window',
            change: 'Change window',
            shared: ({ target }) => `Shared ${target}`,
            watch: 'Watch',
        },
        picker: {
            title: ({ agent }) => `Let ${agent} use a window`,
            description: ({ agent }) => `You choose what to share with ${agent}.`,
            titleMachine: "Let agents use a window",
            descriptionMachine: "You choose what agents on this Machine can use.",
            windows: 'Windows',
            screens: 'Whole display',
            ownDesktop: "Your bot desktop",
            ownDesktopUnavailableTitle: ({ machine }) => `Your bot desktop isn't available on ${machine}`,
            ownDesktopUnavailableBody: ({ machine }) => `People who share a Machine get their own bot desktop on Linux, once its owner has installed the virtual display there. Ask the owner of ${machine}.`,
            ownDesktopIdentityBody: ({ machine }) => `Happier couldn't confirm who you are on ${machine} yet, so it won't open a desktop. Try again in a moment.`,
            untitledWindow: 'Untitled window',
            screenLabel: ({ index }) => `Screen ${index}`,
            share: 'Share window',
            shareScreen: 'Share screen',
            shareApp: ({ app }) => `Share ${app} window`,
            stopSharing: 'Stop sharing',
            loadingTitle: ({ machine }) => `Looking for windows on ${machine}`,
            noScreenTitle: ({ machine }) => `${machine} has no screen to share`,
            noScreenSessionTitle: 'No screen to share',
            noScreenBody: 'This session’s machine runs without a desktop Happier can see. Start a session on a machine with a screen.',
            unsupportedTitle: ({ machine }) => `Happier can’t use the screen of ${machine} yet`,
            unsupportedBody: 'Sharing a window works on Linux desktops for now.',
            failedTitle: ({ machine }) => `Couldn’t list the windows on ${machine}`,
            failedBody: 'Check that Happier is running there, then try again.',
            emptyTitle: ({ machine }) => `No windows are open on ${machine}`,
            emptyBody: 'Open the window you want to share, then check again.',
            tryAgain: 'Try again',
            inUse: 'Another session is using this window. Choose another one.',
            closed: 'That window closed. Choose another one.',
            selectFailed: 'Couldn’t share that window. Try again.',
            otherMachineTitle: ({ machine }) => `${machine} isn’t this session’s machine`,
            otherMachineBody: 'Windows can be shared only on the machine this session runs on.',
            purpose: ({ session }) => `For “${session}”.`,
            purposeIn: ({ project, session }) => `For “${session}” in ${project}.`,
            access: ({ agent }) => `${agent} can`,
            accessMachine: "Agents can",
            accessValue: 'See and use it',
            accessSee: 'See it',
            accessSeeHint: ({ agent }) => `Screenshots go to ${agent}. It can’t click or type.`,
            accessSeeHintMachine: "Agents get screenshots. They can’t click or type.",
            accessUseHint: ({ agent }) => `Screenshots go to ${agent}. It can also click and type in what you share.`,
            accessUseHintMachine: "Agents can also click and type in what you share.",
            displayUnavailable: 'Whole-display sharing is unavailable on this machine.',
            voiceShareTitle: ({ source }) => `Share “${source}” with Voice?`,
            voiceShareScreenshots: ({ agent }) => `Screenshots go to ${agent}.`,
            voiceShareTextOnly: ({ agent }) => `${agent} gets text from it, but no pictures.`,
            voiceShareUse: 'It can also click and type in what you share.',
            wholeDisplayBody: ({ display }) => `Everything visible on ${display} can be seen, including other apps and notifications.`,
            tabBrowser: 'Browser',
            tabBrowserLine: 'Tabs Happier runs. Fastest, because it reads the page itself.',
            tabWindow: 'Window',
            tabWindowLine: 'One app window. Happier works from pictures of it.',
            tabDisplayLine: 'Everything on that screen.',
            displayExposure: 'Happier sees everything on it, including other apps and notifications.',
            goesTo: ({ destination }) => `Goes to ${destination}`,
            shareTab: 'Share this tab',
            shareWholeDisplay: 'Share whole display…',
            accessSeeOnly: ({ agent }) => `${agent} can’t click or type.`,
            accessSeeShort: 'See',
            wholeDisplayTitle: 'Share the whole display?',
            allowViewing: 'Allow viewing',
            allowInput: 'Allow mouse and keyboard',
            shareDisplay: 'Share display',
            policyBoth: ({ agent }) => `${agent} asks before each screenshot, click and keystroke.`,
            policyBothMachine: "Agents ask before each screenshot, click and keystroke.",
            policyInput: ({ agent }) => `${agent} asks before each click and keystroke.`,
            policyInputMachine: "Agents ask before each click and keystroke.",
            policyCapture: ({ agent }) => `${agent} asks before each screenshot.`,
            policyCaptureMachine: "Agents ask before each screenshot.",
            policyNone: ({ agent }) => `With your settings, ${agent} doesn’t ask before screenshots, clicks or keystrokes.`,
            policyNoneMachine: "Agents don’t ask before screenshots, clicks or keystrokes.",
            policyChange: 'Change',
            suggests: ({ agent }) => `${agent} suggests`,
            suggestsMachine: "Suggested",
            usingIt: 'the agent is using it',
            displayShared: 'everything on it is shared',
            refresh: 'Refresh sources',
        },
        permission: {
            input: 'Accessibility',
            denied: 'Not allowed',
            opened: ({ machine }) => `Opened on ${machine}. Allow Happier there, then check again.`,
            openFailed: 'Couldn’t open System Settings there. Open it on that computer.',
            capture: 'Screen Recording',
            captureFor: 'To see windows',
            inputFor: 'To click and type',
            granted: 'Allowed',
            unknown: 'Not checked',
            checkAgain: 'Check again',
            title: ({ machine }) => `${machine} needs your permission first`,
            body: ({ machine }) => `Happier can see and use its windows only after you allow it in privacy settings on ${machine} itself.`,
            unknownTitle: ({ machine }) => `Couldn’t check screen permissions on ${machine}. Check again before sharing.`,
            openPrivacy: ({ machine }) => `Open privacy settings on ${machine}`,
        },
        presentation: {
            agentUsing: ({ agent, target }) => `${agent} is using ${target}`,
            agentCanUse: ({ agent, target }) => `${agent} can use ${target}`,
            agentCanSee: ({ agent, target }) => `${agent} can see ${target}`,
            connectingTitle: ({ target }) => `Connecting to ${target}`,
            unavailableTitle: 'Can’t show this window right now',
            stopFailed: 'Couldn’t stop sharing',
            stopping: 'Stopping sharing…',
            unavailableBody: ({ agent }) => `You can still stop ${agent} here.`,
            unavailableBodyMachine: "You can still stop agents here.",
            endedTitle: ({ target }) => `${target} closed`,
            endedBody: ({ agent }) => `${agent} can’t see or use it any more. Choose another window to continue.`,
            stalled: 'Showing the last picture · reconnecting',
            inputA11y: ({ target }) => `${target}, live. Click or type to take control.`,
            notSharedTitle: 'No window is shared',
            notSharedBody: ({ agent }) => `Choose a window for ${agent} to use.`,
            notSharedBodyMachine: "Choose a window agents can use on this Machine.",
            moreA11y: 'Window options',
            tabFallback: 'Computer',
            sourceComputer: 'Computer',
            sourceBrowser: 'Browser',
            sourceA11y: 'Source',
            watchingA11y: ({ source, machine }) => `Watching ${source} on ${machine}`,
            presentedElsewhereTitle: 'Showing in the floating view',
            presentedElsewhereBody: 'Dock it here to keep it beside your work.',
            closeHint: 'Closes this viewer. The session keeps running.',
            agentWorkingOn: ({ agent, machine }) => `${agent} is working on ${machine}`,
            watchingSourceA11y: ({ source }) => `Watching ${source}`,
            controlNotAllowed: 'Mouse and keyboard control aren’t allowed',
            seeOnly: 'Can’t click or type',
            unconfirmedWarning: ({ agent, target, machine }) => `Nobody can use ${target} from Happier until ${machine} confirms ${agent}’s mouse and keys are released.`,
            unconfirmedWarningCompact: ({ agent, machine }) => `Locked until ${machine} confirms ${agent}’s mouse and keys are released.`,
            unconfirmedStuckHint: ({ machine }) => `If something looks stuck, click once in the window on ${machine} itself.`,
            driverMissing: 'The computer driver isn’t available',
            driverInvalid: 'The computer driver needs repair',
            driverInstalling: 'Installing the computer driver…',
            driverRepairBody: ({ machine }) => `Happier needs a small driver on ${machine} to show and use its screen.`,
            repairDriver: 'Install driver',
            geometryChanged: 'The window changed. Capture it again before using it.',
            inputUnknown: 'The last input couldn’t be confirmed. Check again; it won’t be repeated.',
            paused: ({ time }) => `Stream paused · last frame ${time}`,
            offlineTitle: ({ machine }) => `${machine} isn’t answering`,
            offlineBody: 'Reconnect to watch it. Watching doesn’t start it.',
            screenUnavailableTitle: ({ machine }) => `Can’t see ${machine}’s screen`,
            screenUnavailableBody: 'It’s online, but its desktop didn’t answer. Happier needs a signed‑in desktop session to show it.',
            openingTitle: ({ target, machine }) => `Opening ${target} on ${machine}…`,
            openingBody: 'It appears here as soon as the first picture arrives.',
            canSee: 'Can see',
            canSeeAndUse: 'Can see and use',
            openHere: ({ target }) => `${target} is open on this page`,
            openHereDetail: 'This gives no agent access',
            stoppingDetail: ({ machine }) => `Releasing the mouse and keyboard on ${machine}`,
        },
        strip: {
            using: ({ target }) => `Using ${target}`,
            on: ({ machine }) => `on ${machine}`,
            stop: 'Stop',
            paused: ({ agent }) => `${agent} is paused`,
            pausedDetail: ({ target }) => `You have control of ${target}`,
        },
        tool: {
            capture: 'Took a screenshot',
            captureRunning: 'Taking a screenshot',
            query: 'Read the window’s text and controls',
            queryRunning: 'Reading the window',
            move: "Moved the pointer",
            moveRunning: "Moving the pointer",
            click: 'Clicked in the window',
            clickRunning: 'Clicking in the window',
            clickTarget: ({ target }) => `Clicked “${target}”`,
            type: 'Typed into the window',
            typeRunning: 'Typing into the window',
            typeTarget: ({ target }) => `Typed into “${target}”`,
            pressKey: ({ key }) => `Pressed ${key}`,
            press: 'Pressed a key',
            pressRunning: 'Pressing a key',
            drag: 'Dragged',
            wheel: 'Scrolled',
            mayHaveLanded: 'may have landed',
            failed: 'Didn’t go through',
        },
    } } satisfies Pick<Record<string, ComputerUseTranslations>, "en">;
