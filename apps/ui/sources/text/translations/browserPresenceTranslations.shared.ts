

export type AgentParams = Readonly<{ agent: string }>;



export type BrowserPresenceTranslations = Readonly<{
    /** Names the agent when the session's agent is unknown to the catalog. */
    remoteControls: Readonly<{
        touch: string;
        modifiers: string;
        arrows: string;
        clipboard: string;
        sendClipboard: string;
        receiveClipboard: string;
        hideKeyboard: string;
    }>;
    agentFallbackName: string;
    agentBrowsing: (params: AgentParams) => string;
    clickTarget: (params: Readonly<{ target: string }>) => string;
    doing: Readonly<{
        click: string;
        type: string;
        fill: string;
        scroll: string;
        navigate: string;
        history: string;
        reload: string;
        press: string;
        select: string;
        drag: string;
        upload: string;
        look: string;
        other: string;
    }>;
    takeControl: string;
    stopping: (params: AgentParams) => string;
    stoppingDetail: string;
    /** The interrupted click that is still settling, with what it clicks. */
    finishingClick: (params: Readonly<{ target: string }>) => string;
    /** Any other interrupted action, in its own words (“Typing”). */
    finishingAction: (params: Readonly<{ action: string }>) => string;
    youHaveControl: string;
    /** The person stopped the agent but the release of its input is not confirmed (never “You have control”). */
    stopUnconfirmed: string;
    /** The person closed a page whose Machine never answered: the tab is gone here, the page may not be. */
    closedUnanswered: string;
    /** The person's own browser refused to close the tab (a page question, a drag): the page stays and can be closed again. */
    closeRefused: string;
    /** The replacement page opened, but the person's own browser kept the tab it replaced. */
    replacedTabKept: string;
    checkAgain: string;
    pausedUntilHandBack: (params: AgentParams) => string;
    handBackFailed: string;
    /** A takeover interrupted an agent action whose effect could not be confirmed. */
    lastActionMayHaveLanded: string;
    handBack: string;
    stream: Readonly<{
        connectingTitle: (params: AgentParams) => string;
        /** While no agent resolves: never a fallback name mid-sentence. */
        connectingTitleAgentless: string;
        connectingBody: (params: Readonly<{ machine: string }>) => string;
        preparingTitle: string;
        preparingBody: string;
        openingPage: string;
        pageOpened: string;
        installFailedTitle: string;
        sandboxAllow: string;
        sandboxAllowedTitle: string;
        sandboxAllowedBody: (params: AgentParams) => string;
        sandboxNeededTitle: string;
        sandboxPermissionTitle: string;
        sandboxPermissionBody: string;
        sandboxFailedBody: string;
        stalled: string;
        endedTitle: (params: AgentParams) => string;
        endedTitleAgentless: string;
        endedBody: string;
        stoppedTitle: string;
        openPageHere: string;
        lastFrame: (params: Readonly<{ time: string }>) => string;
        tabClosedLastFrame: (params: Readonly<{ time: string }>) => string;
        setupTitle: (params: AgentParams) => string;
        unavailableTitle: (params: AgentParams) => string;
        unavailableBody: (params: AgentParams) => string;
        unavailableTitleAgentless: string;
        unavailableBodyAgentless: string;
        tryAgain: string;
        inputA11y: string;
        directMode: string;
        trackpadMode: string;
        resetZoom: string;
    }>;
    /** A tab of the person's own browser the agent worked in ended: what happened and the way back. */
    chromeEnd: Readonly<{
        reopen: string;
        useManaged: string;
        useManagedShort: string;
        /** One line of a phone's footer: what to do, without the extension's part. */
        offlineDetail: (params: Readonly<{ machine: string }>) => string;
        offlineDetailUnnamed: string;
        tabClosed: string;
        tabClosedDetail: string;
        takenBackTitle: string;
        takenBackDetail: string;
        stoppedTitle: string;
        stoppedDetail: string;
        openFailed: string;
    }>;
    /** The person's Chrome tab groups, by Session. */
    tabGroups: Readonly<{
        title: string;
        pageIn: (params: Readonly<{ browser: string; machine: string }>) => string;
        yourBrowser: string;
        captureOnly: string;
        attachedCount: (params: Readonly<{ count: number }>) => string;
        emptyTitle: string;
        emptyBody: (params: Readonly<{ machine: string }>) => string;
        offlineTitle: string;
        offlineBody: (params: Readonly<{ machine: string }>) => string;
        reconnect: string;
        pageDescription: (params: Readonly<{ machine: string }>) => string;
        offlineLastSeen: (params: Readonly<{ machine: string }>) => string;
        skippedTitle: (params: Readonly<{ tab: string }>) => string;
        skippedPage: string;
        skippedPolicy: string;
        working: string;
        paused: string;
        idle: string;
        waiting: string;
        skipped: (params: Readonly<{ tab: string }>) => string;
        skippedUnavailable: string;
        /** The skipped tab is all its group has: dragged out, the group would end with it. */
        skippedUnavailableAlone: string;
        lastStep: (params: Readonly<{ time: string }>) => string;
        lastSeen: (params: Readonly<{ time: string }>) => string;
        note: string;
        loadFailed: string;
        tabCount: (params: Readonly<{ count: number }>) => string;
        skippedCount: (params: Readonly<{ count: number }>) => string;
    }>;
    recording: Readonly<{
        elapsedA11y: (params: Readonly<{ elapsed: string }>) => string;
        discard: string;
    }>;
    openInYourBrowser: string;
    slowPage: string;
    /** A confidential entry holds Agent reading and recording until the page itself closes. */
    confidentialHeld: (params: AgentParams) => string;
    closePage: string;
    interaction: Readonly<{
        thisPage: string;
        says: (params: Readonly<{ host: string }>) => string;
        leaveTitle: string;
        leaveBody: string;
        leave: string;
        stay: string;
        chooserTitle: (params: Readonly<{ host: string }>) => string;
        chooserTitleMultiple: (params: Readonly<{ host: string }>) => string;
        chooserBody: string;
        chooseFile: string;
        chooseFiles: string;
        otherViewer: string;
        downloadProgress: (params: Readonly<{ received: string; total: string }>) => string;
        downloadCanceled: string;
        save: string;
        dismissDownloads: string;
        downloadsA11y: string;
        popupOpened: string;
        show: string;
        showKeyboard: string;
        otherViewerTitle: string;
        otherViewerDetail: string;
    }>;
}>;


export const browserPresenceTranslationsEnglish = { en: {
        remoteControls: {
            touch: "Touch",
            modifiers: "Modifiers",
            arrows: "Arrows",
            clipboard: "Clipboard",
            sendClipboard: "Send clipboard",
            receiveClipboard: "Receive clipboard",
            hideKeyboard: "Hide keyboard",
        },
        agentFallbackName: 'The agent',
        agentBrowsing: ({ agent }) => `${agent} is browsing`,
        clickTarget: ({ target }) => `Clicking “${target}”`,
        doing: {
            click: 'Clicking on the page',
            type: 'Typing',
            fill: 'Filling in a field',
            scroll: 'Scrolling',
            navigate: 'Opening a page',
            history: 'Moving through history',
            reload: 'Reloading the page',
            press: 'Pressing a key',
            select: 'Choosing an option',
            drag: 'Dragging',
            upload: 'Uploading a file',
            look: 'Looking at the page',
            other: 'Working in the page',
        },
        takeControl: 'Take control',
        stopping: ({ agent }) => `Stopping ${agent}…`,
        stoppingDetail: 'Finishing its last action',
        finishingClick: ({ target }) => `Finishing “Clicking ${target}”`,
        finishingAction: ({ action }) => `Finishing “${action}”`,
        lastActionMayHaveLanded: 'The last action may have landed',
        youHaveControl: 'You have control',
        stopUnconfirmed: 'Couldn’t confirm the stop',
        closedUnanswered: 'Tab closed. Its machine didn’t answer, so the page may still be open there.',
        closeRefused: 'Your browser kept this tab open. If the page is asking something there, answer it, then close the tab again.',
        replacedTabKept: 'The new page is open, but your browser kept the old tab. You can close it there.',
        checkAgain: 'Check again',
        pausedUntilHandBack: ({ agent }) => `${agent} is paused until you hand back`,
        handBackFailed: 'Couldn’t hand back',
        handBack: 'Hand back',
        stream: {
            connectingTitle: ({ agent }) => `Connecting to ${agent}’s browser`,
            connectingTitleAgentless: "Connecting to the browser",
            connectingBody: ({ machine }) => `It runs on ${machine}. The page appears here as soon as the first frame arrives.`,
            preparingTitle: 'Preparing the browser…',
            preparingBody: 'Downloading Chromium on this machine. This only happens once. Your page will open when it’s ready.',
            openingPage: 'Opening the page…',
            pageOpened: 'The page opened.',
            installFailedTitle: 'Couldn’t prepare the browser',
            sandboxAllow: 'Allow the browser sandbox',
            sandboxAllowedTitle: 'The browser sandbox is allowed',
            sandboxAllowedBody: ({ agent }) => `${agent}’s browser can start now. Ask ${agent} to open the page again.`,
            sandboxNeededTitle: 'The browser needs a permission to start',
            sandboxPermissionTitle: 'Waiting for a system permission',
            sandboxPermissionBody: 'Someone needs to approve the system permission on that machine. Then allow the sandbox again.',
            sandboxFailedBody: 'The sandbox couldn’t be allowed on this machine. Try again in a moment.',
            stalled: 'Showing the last frame · reconnecting',
            endedTitle: ({ agent }) => `${agent} closed this browser`,
            endedTitleAgentless: "This browser was closed",
            endedBody: 'The page is no longer being shown here.',
            stoppedTitle: 'This browser stopped',
            openPageHere: "Open page here",
            lastFrame: ({ time }) => `Last frame · ${time}`,
            tabClosedLastFrame: ({ time }) => `Tab closed · last frame ${time}`,
            setupTitle: ({ agent }) => `${agent}’s browser isn’t set up yet`,
            unavailableTitle: ({ agent }) => `Can’t show ${agent}’s browser here`,
            unavailableBody: ({ agent }) => `${agent} keeps browsing; its actions still appear in the chat.`,
            unavailableTitleAgentless: "Can’t show this browser here",
            unavailableBodyAgentless: "The page is still open on that machine.",
            tryAgain: 'Try again',
            directMode: 'Direct touch',
            trackpadMode: 'Trackpad',
            resetZoom: 'Fit picture',
            inputA11y: 'The page. Tap, scroll or type to take control.',
        },
        chromeEnd: {
            reopen: 'Reopen in group',
            useManaged: 'Use managed browser',
            useManagedShort: 'Use managed',
            offlineDetail: ({ machine }) => `Open your browser on ${machine}`,
            offlineDetailUnnamed: 'Open your browser',
            tabClosed: 'Tab closed',
            tabClosedDetail: 'The agent can’t use this page until you reopen it',
            takenBackTitle: 'You took this tab back in your browser',
            takenBackDetail: 'Hand it back from the Happier extension',
            stoppedTitle: 'Happier no longer controls this tab',
            stoppedDetail: 'It left the tab group, or your browser let go of it',
            openFailed: 'Couldn’t open the page there.',
        },
        tabGroups: {
            title: 'Tab groups',
            pageIn: ({ browser, machine }) => `${browser} on ${machine}`,
            yourBrowser: 'Your browser',
            captureOnly: 'Capture only',
            attachedCount: ({ count }) => `${count} ${count === 1 ? 'tab' : 'tabs'} attached`,
            emptyTitle: 'No tab groups yet',
            emptyBody: ({ machine }) => `When a session needs your signed-in browser on ${machine}, its tab group shows up here.`,
            reconnect: 'Open your browser and press the Happier extension.',
            offlineTitle: 'Browser isn’t connected',
            offlineBody: ({ machine }) => `Open your browser on ${machine} and press the Happier extension.`,
            pageDescription: ({ machine }) => `Agents can work in tabs of your own browser on ${machine}, with your sign-ins.`,
            offlineLastSeen: ({ machine }) => `Open your browser on ${machine}. These are the last pictures it sent.`,
            skippedTitle: ({ tab }) => `Can’t control the ${tab} tab`,
            skippedPage: 'Your browser keeps its own pages off-limits. The agent skipped it.',
            skippedPolicy: 'This session’s rules keep the page out. The agent skipped it.',
            working: 'Working',
            paused: 'Paused',
            idle: 'Idle',
            waiting: 'waiting for you',
            skipped: ({ tab }) => `skipped ${tab}`,
            skippedUnavailable: 'To share this tab, drag it out of the group and back in while connected.',
            skippedUnavailableAlone: 'To share this tab, open another page in its group first. Then drag this tab out of the group and back in.',
            lastStep: ({ time }) => `last step ${time}`,
            lastSeen: ({ time }) => `last seen ${time}`,
            note: 'Happier sees only the tabs in these groups. Add or remove tabs in the browser on your computer.',
            loadFailed: 'Couldn’t load tab groups',
            tabCount: ({ count }) => `${count} ${count === 1 ? 'tab' : 'tabs'}`,
            skippedCount: ({ count }) => count === 1 ? '1 tab skipped' : `${count} tabs skipped`,
        },
        recording: {
            elapsedA11y: ({ elapsed }) => `Recording, ${elapsed}`,
            discard: 'Discard recording',
        },
        openInYourBrowser: 'Open in your browser',
        slowPage: 'This page is taking a while',
        confidentialHeld: ({ agent }) => `Private entry here · hidden from ${agent} until the page closes`,
        closePage: 'Close page',
        interaction: {
            thisPage: 'This page',
            says: ({ host }) => `${host} says`,
            leaveTitle: 'Leave this page?',
            leaveBody: 'Changes you made may not be saved.',
            leave: 'Leave',
            stay: 'Stay',
            chooserTitle: ({ host }) => `${host} asks for a file`,
            chooserTitleMultiple: ({ host }) => `${host} asks for files`,
            chooserBody: 'Choose from this device. Only what you pick is uploaded to the page.',
            chooseFile: 'Choose file',
            chooseFiles: 'Choose files',
            otherViewer: 'The person in control answers this.',
            downloadProgress: ({ received, total }) => `${received} of ${total}`,
            downloadCanceled: 'Canceled',
            save: 'Save',
            dismissDownloads: 'Hide downloads',
            downloadsA11y: 'Downloads',
            popupOpened: 'The page opened a new tab',
            show: 'Show',
            showKeyboard: 'Show keyboard',
            otherViewerTitle: 'Controlled from another view',
            otherViewerDetail: 'Take control to use the page here',
        },
    } } satisfies Pick<Record<string, BrowserPresenceTranslations>, "en">;
