import type { HappierVoicePersonaId } from '@happier-dev/protocol/voice/hostedVoice';


export type VoiceSettingsPagesCopy = Readonly<{
  pages: Readonly<{
    search: Readonly<{
      providerChatConfigured: string;
      chooseService: string;
      select: (params: { choice: string; control: string }) => string;
    }>;
    minutes: Readonly<{
      minLeft: (params: { duration: string }) => string;
      perConversation: (params: { duration: string }) => string;
      dailyCapReached: string;
      leaseExpired: string;
      atATime: (params: { count: number }) => string;
      monthLegend: (params: { left: string; total: string }) => string;
      packLegend: (params: { duration: string }) => string;
      resets: (params: { date: string }) => string;
      packExpires: (params: { duration: string; date: string }) => string;
      noMinutesOnPlan: (params: { plan: string }) => string;
      noMinutesYourPlan: string;
      noMinutesMeta: string;
      addMinutes: string;
      stoppedAtZero: string;
      monthlySessionLimitReached: (params: { date: string }) => string;
      remainingOnPlan: (params: { duration: string; plan: string }) => string;
      remaining: (params: { duration: string }) => string;
      managed: string;
      includedWith: (params: { plan: string }) => string;
      noMinutesManaged: (params: { plan: string }) => string;
      usedUpTitle: string;
      usedUpBody: (params: { duration: string; date: string }) => string;
      usedUpBodyShort: string;
      lowLeaseWarning: (params: { minutes: number }) => string;
      switchToOwnStack: string;
      step: (params: { step: number; total: number }) => string;
      sheetLede: string;
      packTitle: string;
      addonTitle: string;
      leftNow: string;
      thisPack: string;
      afterYouPay: string;
      perMinute: string;
      addon: string;
      everyMonth: string;
      thisMonth: string;
      minutesValue: (params: { minutes: number }) => string;
      secondsValue: (params: { seconds: number }) => string;
      lastCall: (params: { parts: string }) => string;
      lastCallMonth: (params: { duration: string }) => string;
      lastCallPack: (params: { duration: string }) => string;
      plusMinutesValue: (params: { minutes: number }) => string;
      perMonthValue: (params: { minutes: number }) => string;
      pay: (params: { amount: string }) => string;
      addPack: (params: { minutes: number; amount: string }) => string;
      packFine: string;
      packConnectionFine: string;
      addonFine: string;
      pendingTitle: string;
      pendingLede: string;
      stepCheckoutOpened: string;
      stepPayment: string;
      stepWaiting: string;
      stepMinutesAdded: string;
      pendingFine: string;
      notConfirmedYet: string;
      paymentFailed: string;
      addedTitle: (params: { minutes: number }) => string;
      addedLede: string;
    }>;
    hub: Readonly<{
      description: string;
      modesTitle: string;
      moreTitle: string;
      dictationPurpose: string;
      summarySessionSummaries: string;
      summaryRecentMessages: (params: { count: number }) => string;
      summaryNothingShared: string;
      summaryRemembers: string;
      summaryForgets: string;
      summaryVoiceComputer: (params: { machine: string }) => string;
      summaryTranscript: string;
    }>;
    pipeline: Readonly<{
      hear: string;
      think: string;
      speak: string;
      write: string;
      ready: string;
      oneStepNeedsYou: string;
      stepsNeedYou: (params: { count: number }) => string;
      waiting: string;
      working: string;
      notChecked: string;
      off: string;
      onMachine: (params: { machine: string }) => string;
      onVoiceComputer: string;
      inTheCloud: string;
      inTheSession: string;
      intoYourMessage: string;
      messageLanguage: (params: { language: string }) => string;
      languageAutomatic: string;
      onThisDevice: string;
      needsYou: string;
      voiceAgentFollowsSession: string;
      theSessionYoureIn: string;
      intoYourMessageTitle: string;
    }>;
    privacy: Readonly<{
      localAudio: string;
      localProcessor: string;
      localRetention: string;
      localDisclosure: string;
      messagesUnit: string;
      secondsUnit: string;
      servicePolicy: string;
      hostedProcessingTitle: string;
      hostedProcessingNotice: string;
      hostedProcessingAccepted: string;
      withdrawHostedProcessing: string;
      hostedDictationProcessingNotice: string;
      noMicrophoneAudio: string;
      yourEndpoint: string;
      endpointOperator: string;
      endpointPolicy: string;
      deviceAudio: string;
      deviceProcessor: string;
      devicePolicy: string;
      description: string;
      whereTitle: string;
      pathThisDevice: string;
      pathVoiceComputer: string;
      pathReplyText: string;
      staysLocal: string;
      viaEngines: (params: { engines: string }) => string;
      agentAccount: string;
      audioRowTitle: string;
      readsRowTitle: string;
      repliesRowTitle: string;
      recordingsRowTitle: string;
      recordingOff: string;
      recordingOn: string;
      whereDescriptionFor: (params: { service: string }) => string;
      whereDescription: string;
      startTitle: string;
      startDescription: string;
      screenTitle: string;
      screenDescription: string;
      screenNever: string;
      screenWhenAsked: string;
      screenAlways: string;
      summariesTitle: string;
      recentTitle: string;
      recentDescription: string;
      recentCountTitle: string;
      recentCountDescription: string;
      recentCountUnavailable: string;
      toolsTitle: string;
      toolsDescription: string;
      toolDetailsTitle: string;
      toolDetailsDescription: string;
      filePathsTitle: string;
      filePathsDescription: string;
      permissionsTitle: string;
      permissionsDescription: string;
      devicesTitle: string;
      devicesDescription: string;
      liveTitle: string;
      liveDescription: string;
      liveActiveTitle: string;
      liveOtherTitle: string;
      liveNothing: string;
      liveActivity: string;
      liveSummaries: string;
      liveMessages: string;
      livePerUpdateTitle: string;
      liveIncludeMineTitle: string;
      liveIncludeMineDescription: string;
      liveMessagesUnavailable: string;
      liveOtherModeTitle: string;
      liveOtherModeNever: string;
      liveOtherModeWhenAsked: string;
      liveOtherModeAutomatically: string;
      liveOtherModeUnavailable: string;
      memoryTitle: string;
      memoryDescription: string;
      rememberTitle: string;
      rememberOnDescription: string;
      rememberOffDescription: string;
      restoreTitle: string;
      restoreRecent: string;
      restoreSummary: string;
      restoreResume: string;
      restoreUnavailable: string;
      restoreResumeFeatureOff: string;
      restoreResumeAgentCannot: string;
      diagnosticsUnreachable: string;
      fallbackTitle: string;
      fallbackDescription: string;
      restoreCountTitle: string;
      restoreCountDescription: string;
      forgetTitle: string;
      forgetDescription: string;
      forgetAction: string;
      moreTitle: string;
    }>;
    dictation: Readonly<{
      description: string;
      engineTitle: string;
      engineDescription: string;
      sameAsConversations: string;
      sameAsConversationsUses: (params: { engine: string }) => string;
      languageTitle: string;
      dictateInTitle: string;
      dictateInDescription: string;
      hostedTitle: string;
      hostedDisclosure: string;
      hostedSubtitle: string;
      pipelinePurpose: string;
      relatedTitle: string;
      cleanupTitle: string;
      cleanupDescription: string;
    }>;
    conversations: Readonly<{
      description: string;
      serviceTitle: string;
      modeTitle: string;
      personaTitle: string;
      providerTitle: string;
      voiceTitle: string;
      personaDescriptions: Readonly<Record<HappierVoicePersonaId, string>>;
      effortTitle: string;
      hostedModeTitle: string;
      hostedModeSubtitle: string;
      localModeTitle: string;
      localModeSubtitle: string;
      externalModeTitle: string;
      externalModeSubtitle: string;
      externalModeNoServices: string;
      externalModeMachineCatalog: string;
      balanceDepleted: string;
      serviceDescription: string;
      offDescription: string;
      serviceReady: string;
      accountTitle: string;
      accountDescription: string;
      payWithTitle: string;
      voiceAgentOff: string;
      agentTitle: string;
      agentSameAsSession: string;
      modelSameAs: (params: { agent: string }) => string;
      agentAccountDescription: string;
      payWithHappierDescription: string;
      payWithOwnDescription: string;
      runsOn: string;
      hearTitle: string;
      hearDescription: string;
      speechRecognitionTitle: string;
      handsFreeDescription: string;
      handsFreeUnsupported: string;
      handsFreeTimingUnavailable: string;
      interruptTitle: string;
      interruptDescription: string;
      interruptUnsupported: string;
      talkToTitle: string;
      talkToSession: string;
      talkToAgent: string;
      agentFeatureRequired: (params: { feature: string }) => string;
      mixedHomeSupport: string;
      agentRunsOn: (params: { machine: string }) => string;
      itMayTitle: string;
      itMayReadOnly: string;
      itMayReadOnlyDescription: string;
      itMayAsk: string;
      itMayAskDescription: string;
      duringConversationTitle: string;
      duringConversationDescription: string;
      canApproveRequestsTitle: string;
      waitingSoundTitle: string;
      waitingSoundDescription: string;
      canApproveRequestsDescription: string;
      itMaySafe: string;
      itMaySafeDescription: string;
      itMayAnything: string;
      itMayAnythingDescription: string;
      repliesTitle: string;
      repliesShort: string;
      repliesBalanced: string;
      thinkTitle: string;
      thinkDescription: string;
      advancedAgentTitle: string;
      advancedAgentDescription: string;
      memoryLinkTitle: string;
      memoryLinkDescription: string;
      speakTitle: string;
      speakDescription: string;
      voiceEngineTitle: string;
      languageTitle: string;
      languageDescription: string;
      iSpeakTitle: string;
      iSpeakDescription: string;
      replyInTitle: string;
      replyInDescription: string;
      replySame: string;
      iSpeakAutomatic: string;
      languageServiceDescription: string;
      languageAutomaticDescription: string;
      languageCoupledDescription: string;
      greetingTitle: string;
      greetingOff: string;
      greetingRightAway: string;
      greetingAfterISpeak: string;
      greetingOffDescription: string;
      greetingRightAwayDescription: string;
      greetingAfterISpeakDescription: string;
      stageOnDevice: string;
      stageCloud: string;
      stageItsOwnAgent: string;
      privacyHybrid: string;
      privacyHybridDetail: (params: { place: string }) => string;
      privacyCloudStages: (params: { count: number }) => string;
      privacyCloudDetail: string;
      languageManagedDescription: string;
      languageServiceDefault: string;
    }>;
    advanced: Readonly<{
      description: string;
      onScreenTitle: string;
      onScreenDescription: string;
      showLiveAsTitle: string;
      showLiveAsDescription: string;
      scopeTitle: string;
      scopeGlobal: string;
      scopeGlobalDescription: string;
      scopeSession: string;
      scopeSessionDescription: string;
      transcriptTitle: string;
      transcriptDescription: string;
      autoOpenTitle: string;
      autoOpenDescription: string;
      autoOpenUnavailable: string;
      computerTitle: string;
      speechModelsTitle: string;
      speechModelsNeedComputerTitle: string;
      speechModelsNeedComputer: string;
      speechModelsChecking: string;
      speechModelsOff: string;
      speechModelsUnreachable: string;
      speechModelsUnsupported: string;
      speechModelsTimeout: string;
      speechModelsFailed: string;
      computerDescription: string;
      connectionTitle: string;
      timeoutTitle: string;
      timeoutDescription: string;
    }>;
  }>;
}>;



export const en: VoiceSettingsPagesCopy = {
  pages: {
    search: {
      providerChatConfigured: 'Your configured Provider Chat controls the Agent and models.',
      chooseService: 'Choose a service to change this setting.',
      select: ({ choice, control }) => `Select ${choice} in ${control} to change this setting.`,
    },
    minutes: {
      minLeft: ({ duration }) => `${duration} left`,
      perConversation: ({ duration }) => `${duration} per conversation`,
      dailyCapReached: 'You reached the daily Happier Voice limit. Try again tomorrow.',
      leaseExpired: 'This Voice connection ended, perhaps because Voice was started on another device.',
      atATime: ({ count }) => count === 1 ? '1 conversation at a time' : `${count} conversations at a time`,
      monthLegend: ({ left, total }) => `${left} of ${total} this month`,
      packLegend: ({ duration }) => `${duration} from a pack, used after`,
      resets: ({ date }) => `Resets ${date}`,
      noMinutesOnPlan: ({ plan }) => `No minutes on ${plan}`,
      noMinutesYourPlan: 'No minutes on your plan',
      noMinutesMeta: 'No minutes',
      addMinutes: 'Add minutes',
      stoppedAtZero: 'Stopped at 0, nothing billed. Or switch to your own stack.',
      monthlySessionLimitReached: ({ date }) => `Monthly conversation limit reached. Resets ${date}.`,
      remainingOnPlan: ({ duration, plan }) => `${duration} of Happier Voice remaining on ${plan}`,
      remaining: ({ duration }) => `${duration} of Happier Voice remaining`,
      managed: 'Managed by Happier',
      includedWith: ({ plan }) => `Managed by Happier · Included with ${plan}`,
      noMinutesManaged: ({ plan }) => `Managed by Happier · no minutes on ${plan}`,
      usedUpTitle: 'Happier Voice minutes are used up',
      usedUpBody: ({ duration, date }) => `The conversation stopped at 0 min, so nothing extra was charged. Your next ${duration} arrive on ${date}.`,
      usedUpBodyShort: 'The conversation stopped at 0 min, so nothing extra was charged.',
      lowLeaseWarning: ({ minutes }) => `${minutes} min of Happier Voice left · this conversation stops at 0`,
      switchToOwnStack: 'Switch to your own stack',
      step: ({ step, total }) => `${step} of ${total}`,
      sheetLede: 'Minutes arrive when checkout completes.',
      packTitle: 'Top-up pack',
      addonTitle: 'Voice add-on',
      leftNow: 'left now',
      thisPack: 'this pack',
      packExpires: ({ duration, date }) => `${duration} from a pack expire ${date}`,
      afterYouPay: 'after you pay',
      perMinute: 'per minute',
      addon: 'add-on',
      everyMonth: 'every month',
      thisMonth: 'this month',
      minutesValue: ({ minutes }) => `${minutes} min`,
      secondsValue: ({ seconds }) => `${seconds} s`,
      lastCall: ({ parts }) => `Last call: ${parts}`,
      lastCallMonth: ({ duration }) => `${duration} from this month`,
      lastCallPack: ({ duration }) => `${duration} from a pack`,
      plusMinutesValue: ({ minutes }) => `+${minutes} min`,
      perMonthValue: ({ minutes }) => `+${minutes} / mo`,
      pay: ({ amount }) => `Pay ${amount}`,
      addPack: ({ minutes, amount }) => `Add ${minutes} min · ${amount}`,
      packFine: 'Opens checkout · never renews',
      packConnectionFine: 'If your connection drops, the call counts until it ends, about 30 seconds later at most.',
      addonFine: 'Billed with your plan · cancel any time',
      pendingTitle: 'Finishing checkout',
      pendingLede: 'Checkout is open in your browser. Your minutes arrive as soon as the payment is confirmed.',
      stepCheckoutOpened: 'Checkout opened',
      stepPayment: 'Payment',
      stepWaiting: 'waiting',
      stepMinutesAdded: 'Minutes added',
      pendingFine: 'Nothing is charged until the payment is confirmed.',
      notConfirmedYet: 'Not confirmed yet. Check again in a moment.',
      paymentFailed: 'Payment didn’t complete.',
      addedTitle: ({ minutes }) => `${minutes} minutes added`,
      addedLede: 'They’re used after your monthly minutes.',
    },
    hub: {
      description: 'Talk with your agents out loud, and dictate into any message.',
      modesTitle: 'Two ways to use your voice',
      moreTitle: 'More',
      dictationPurpose: 'the mic in the composer turns your speech into text you can edit',
      summarySessionSummaries: 'Session summaries',
      summaryRecentMessages: ({ count }) => `last ${count} messages`,
      summaryNothingShared: 'Session summaries and recent messages are off',
      summaryRemembers: 'Voice agent remembers past conversations',
      summaryForgets: 'Voice agent forgets after each conversation',
      summaryVoiceComputer: ({ machine }) => `Voice machine: ${machine}`,
      summaryTranscript: 'transcript while talking',
    },
    pipeline: {
      hear: 'Hear',
      think: 'Think',
      speak: 'Speak',
      write: 'Write',
      ready: 'Ready',
      oneStepNeedsYou: 'One step needs you',
      stepsNeedYou: ({ count }) => `${count} steps need you`,
      waiting: 'Waiting',
      working: 'Working',
      notChecked: 'Not checked yet',
      off: 'Off · Dictation stays available',
      onMachine: ({ machine }) => `On ${machine}`,
      onVoiceComputer: 'On your Voice machine',
      inTheCloud: 'In the service’s cloud, from this device',
      inTheSession: 'Its own agent answers, in the transcript',
      intoYourMessage: 'You review it before sending',
      messageLanguage: ({ language }) => `Language: ${language}`,
      languageAutomatic: 'automatic',
      onThisDevice: 'On this device',
      needsYou: 'Needs you',
      voiceAgentFollowsSession: 'Voice agent · follows the session',
      theSessionYoureIn: 'The session you’re in',
      intoYourMessageTitle: 'Into your message',
    },
    privacy: {
      localAudio: "Your device or Voice machine",
      localProcessor: "Your selected speech model",
      localRetention: "Managed by your device/runtime. Diagnostics follow your recording settings.",
      localDisclosure: "Selected speech models run on your device or Voice machine. Voice History and diagnostic recordings have separate settings on this page.",
      messagesUnit: "messages",
      secondsUnit: "seconds",
      servicePolicy: "Follows your service account settings and terms.",
      hostedProcessingTitle: 'Hosted voice processing',
      hostedProcessingNotice: 'Hosted speech and realtime services may process microphone audio, dictation and conversation content outside Happier’s end-to-end encryption. The selected service may also receive the Voice context and tool information you allow.',
      hostedProcessingAccepted: 'You agreed to this. If you withdraw, a running hosted call ends and Happier asks again before the next one.',
      withdrawHostedProcessing: 'Withdraw',
      hostedDictationProcessingNotice: 'The hosted speech service processes Dictation audio outside Happier’s end-to-end encryption.',
      noMicrophoneAudio: "No microphone audio; reply text only.",
      yourEndpoint: "Your configured endpoint",
      endpointOperator: "Your endpoint operator",
      endpointPolicy: "Follows your endpoint’s retention policy.",
      deviceAudio: "Your device’s speech service",
      deviceProcessor: "Your device or its speech service",
      devicePolicy: "Follows your device’s speech settings and terms.",
      description: 'What your voice service hears and reads, and what Happier keeps.',
      whereTitle: 'Where your voice goes now',
      pathThisDevice: 'This device',
      pathVoiceComputer: 'Your Voice computer',
      pathReplyText: 'Reply text',
      staysLocal: 'Never leaves your computers',
      viaEngines: ({ engines }) => `via ${engines}`,
      agentAccount: 'Uses that agent’s own account',
      audioRowTitle: 'Your audio',
      readsRowTitle: 'What it reads',
      repliesRowTitle: 'Replies',
      recordingsRowTitle: 'Recordings',
      recordingOff: 'Diagnostic recording is off',
      recordingOn: 'Diagnostic recording is on',
      whereDescriptionFor: ({ service }) => `For ${service}. It changes with the service you choose.`,
      whereDescription: 'It changes with the service you choose.',
      startTitle: 'When a conversation starts',
      startDescription: 'What the voice service can read about your work.',
      screenTitle: 'What’s on your screen',
      screenDescription: 'Which session or page you’re looking at. “Always” sends only that by itself, never what is in it.',
      screenNever: 'Never',
      screenWhenAsked: 'When asked',
      screenAlways: 'Always',
      summariesTitle: 'Session summaries',
      recentTitle: 'Your recent messages',
      recentDescription: 'The last messages of a session, when it asks for context.',
      recentCountTitle: 'Messages to share',
      recentCountDescription: "",
      recentCountUnavailable: 'Turn on “Your recent messages” to change this.',
      toolsTitle: 'Tool names',
      toolsDescription: 'Like “Edited file”.',
      toolDetailsTitle: 'Tool details',
      toolDetailsDescription: 'Like the command it ran. May contain confidential data.',
      filePathsTitle: 'File paths',
      filePathsDescription: 'Folders and files on your computers.',
      permissionsTitle: 'Permission requests',
      permissionsDescription: "So it can read requests aloud and help you answer them.",
      devicesTitle: 'Your machines and devices',
      devicesDescription: 'Names and online state, to start sessions where you ask.',
      liveTitle: 'While you talk',
      liveDescription: 'Updates sent as your sessions change during a conversation.',
      liveActiveTitle: 'From the session you’re in',
      liveOtherTitle: 'From your other sessions',
      liveNothing: 'Nothing',
      liveActivity: 'Activity',
      liveSummaries: 'Summaries',
      liveMessages: 'Messages',
      livePerUpdateTitle: 'Messages per update',
      liveIncludeMineTitle: 'Include what you wrote',
      liveIncludeMineDescription: 'Off: only the agent’s side is sent.',
      liveMessagesUnavailable: 'Choose “Messages” for a session above to change this.',
      liveOtherModeTitle: 'Messages from other sessions',
      liveOtherModeNever: 'Never',
      liveOtherModeWhenAsked: 'When asked',
      liveOtherModeAutomatically: 'Automatically',
      liveOtherModeUnavailable: 'Choose “Messages” for other sessions to change this.',
      memoryTitle: 'Voice agent memory',
      memoryDescription: 'Only for Local voice with a Voice agent.',
      rememberTitle: 'Remember past conversations',
      rememberOnDescription: 'It picks up where you left off.',
      rememberOffDescription: 'Off: it forgets everything when you hang up.',
      restoreTitle: 'Restore memory by',
      restoreRecent: 'Recent messages',
      restoreSummary: 'Summary + recent',
      restoreResume: 'Resuming the agent',
      restoreUnavailable: 'Turn on “Remember” to choose.',
      restoreResumeFeatureOff: 'Resuming needs the Voice agent turned on for this server.',
      restoreResumeAgentCannot: 'This agent can’t resume a past conversation.',
      diagnosticsUnreachable: 'Can’t reach your Voice machine, so its recordings can’t be shown right now.',
      fallbackTitle: 'If resuming fails, replay messages',
      fallbackDescription: 'Starts from your recent messages instead of from nothing.',
      restoreCountTitle: 'Messages to restore',
      restoreCountDescription: "",
      forgetTitle: 'Forget everything now',
      forgetDescription: 'Starts the Voice agent fresh. Your sessions are not touched.',
      forgetAction: 'Forget',
      moreTitle: 'More',
    },
    dictation: {
      description: 'The mic in the composer turns your speech into text you can edit before sending.',
      engineTitle: 'Speech engine',
      engineDescription: 'Each engine says where your audio goes.',
      sameAsConversations: 'Same as voice conversations',
      sameAsConversationsUses: ({ engine }) => `Uses ${engine}`,
      languageTitle: 'Language',
      hostedTitle: "Happier Voice",
      hostedDisclosure: "Happier Voice sends microphone audio to the hosted speech provider to transcribe your dictation.",
      hostedSubtitle: "Transcribe with your Happier Voice minutes.",
      dictateInTitle: 'I dictate in',
      dictateInDescription: "Doesn’t follow your conversation language.",
      pipelinePurpose: 'works even when voice conversations are off',
      relatedTitle: "Related",
      cleanupTitle: "Dictation cleanup",
      cleanupDescription: "Set in Background tasks.",
    },
    conversations: {
      description: 'Talk to your agents out loud, hands on the keyboard or not.',
      modeTitle: "Conversation mode",
      personaTitle: "Voice persona",
      providerTitle: "Provider",
      voiceTitle: "Voice",
      personaDescriptions: { clara: "Clear and steady", nora: "Warm and conversational", milo: "Bright and expressive", lina: "Gentle and relaxed", hugo: "Grounded and measured" },
      effortTitle: "Think effort",
      hostedModeTitle: "Happier Voice",
      hostedModeSubtitle: "Managed by Happier",
      localModeTitle: "Your own stack",
      localModeSubtitle: "Your machine and models · Hear, Think, Speak",
      externalModeTitle: "External Realtime",
      externalModeSubtitle: "Your provider account",
      externalModeNoServices: "No External Realtime services are available on this machine.",
      externalModeMachineCatalog: "Connect or choose a machine to see its Voice services.",
      balanceDepleted: "You’re out of Happier Voice minutes.",
      serviceTitle: "Conversations",
      serviceDescription: 'Who hears you, thinks and speaks. You can switch any time; each keeps its own setup.',
      offDescription: 'No voice conversations. Dictation stays available.',
      serviceReady: 'Ready',
      accountTitle: 'Account',
      accountDescription: 'It is the same service either way; this only changes who pays.',
      payWithTitle: 'Pay with',
      voiceAgentOff: "Off",
      agentTitle: "Agent",
      agentSameAsSession: "Same as session",
      modelSameAs: ({ agent }) => `Same as ${agent}`,
      agentAccountDescription: "Which sign-in it uses.",
      payWithHappierDescription: 'Your Happier plan covers it. No account of your own needed.',
      payWithOwnDescription: 'You use your own account and API key with this service.',
      runsOn: 'Runs on',
      hearTitle: 'Hear',
      hearDescription: 'How your speech becomes text before it is answered.',
      speechRecognitionTitle: 'Speech recognition',
      handsFreeDescription: 'Keeps listening after each reply. Off: tap to talk each time.',
      handsFreeUnsupported: 'Hands-free needs speech recognition on this device or a local speech model that listens live.',
      handsFreeTimingUnavailable: 'Turn on Hands-free to change this.',
      interruptTitle: 'Interrupt by speaking',
      interruptDescription: 'Talking over a reply stops it.',
      interruptUnsupported: 'Talking over a reply needs speech recognition on this device or a local speech model that listens live.',
      talkToTitle: 'Talk to',
      talkToSession: 'The session',
      talkToAgent: 'A Voice agent',
      agentFeatureRequired: ({ feature }) => `Enable ${feature} in Settings → Features.`,
      mixedHomeSupport: 'Choose a Home that supports Voice Conversations.',
      agentRunsOn: ({ machine }) => `Runs on ${machine}, in a folder of its own.`,
      itMayTitle: 'It may',
      itMayReadOnly: 'Read only',
      itMayReadOnlyDescription: 'Can read sessions and files without making changes.',
      itMayAsk: 'Ask first',
      itMayAskDescription: "Every change asks you first.",
      duringConversationTitle: "During a conversation",
      duringConversationDescription: "What Voice does while you talk.",
      canApproveRequestsTitle: "Voice agent can approve requests",
      waitingSoundTitle: "Waiting sound",
      waitingSoundDescription: "Plays a soft sound now and then while Voice works on your request without saying anything.",
      canApproveRequestsDescription: "It reads each request out and answers it the way you say. Off: you decide each one with a tap.",
      itMaySafe: 'Safe edits',
      itMaySafeDescription: 'Can edit files and run safe checks; asks before destructive or external actions.',
      itMayAnything: 'Full access',
      itMayAnythingDescription: 'Can take any action without asking for approval.',
      repliesTitle: 'Replies',
      repliesShort: 'Short',
      repliesBalanced: 'Balanced',
      thinkTitle: 'Think',
      thinkDescription: 'What happens to what you say.',
      advancedAgentTitle: 'Advanced agent behavior',
      advancedAgentDescription: 'How the Voice agent starts, waits and answers. The defaults suit most people.',
      memoryLinkTitle: 'Memory and restoring',
      memoryLinkDescription: 'Whether it remembers past conversations lives in Privacy & data.',
      speakTitle: 'Speak',
      speakDescription: 'How replies are read aloud.',
      voiceEngineTitle: 'Voice engine',
      languageTitle: 'Language',
      languageDescription: 'What each language changes for the service you chose.',
      iSpeakTitle: 'I speak',
      iSpeakDescription: 'Helps it understand you. Automatic detects it each time.',
      replyInTitle: 'Reply in',
      replyInDescription: 'The answer comes back in this language, even if you switch.',
      replySame: 'Same as I speak',
      iSpeakAutomatic: 'Automatic',
      languageServiceDescription: 'The language your voice service answers in.',
      languageAutomaticDescription: 'Your voice service detects the language you speak.',
      languageCoupledDescription: 'Your voice service uses one language for listening and replies.',
      greetingTitle: 'Greeting',
      greetingOff: 'Off',
      greetingRightAway: 'Right away',
      greetingAfterISpeak: 'After I speak',
      greetingOffDescription: 'It waits for you to speak first.',
      greetingRightAwayDescription: 'It says hello as soon as the conversation starts.',
      greetingAfterISpeakDescription: 'It greets you in its first reply.',
      stageOnDevice: 'on-device',
      stageCloud: 'cloud',
      stageItsOwnAgent: 'its own agent',
      privacyHybrid: 'Hybrid.',
      privacyHybridDetail: ({ place }) => `Audio stays on ${place}; only the words go to the engine’s model.`,
      privacyCloudStages: ({ count }) => `${count} of 3 stages in the cloud.`,
      privacyCloudDetail: 'Audio leaves this device for the services you connected.',
      languageManagedDescription: 'Your voice service controls its language.',
      languageServiceDefault: 'Service default',
    },
    advanced: {
      description: 'Where voice runs, how it shows on screen, and the speech models it uses.',
      onScreenTitle: 'On screen',
      onScreenDescription: 'How a live conversation shows up.',
      showLiveAsTitle: 'Show live Voice as',
      showLiveAsDescription: 'On this device only. The Companion’s Voice section stays in every mode.',
      scopeTitle: 'Start conversations with',
      scopeGlobal: 'All my sessions',
      scopeGlobalDescription: 'One assistant for everything.',
      scopeSession: 'The open session',
      scopeSessionDescription: 'It starts inside the session you have open.',
      transcriptTitle: 'Show the transcript while talking',
      transcriptDescription: 'What you and the agent say appears as you talk.',
      autoOpenTitle: 'Open it when a conversation starts',
      autoOpenDescription: 'Off: open it yourself from the conversation.',
      autoOpenUnavailable: 'Turn on “Show the transcript” to choose.',
      computerTitle: 'Voice machine',
      speechModelsTitle: 'Speech models',
      speechModelsNeedComputerTitle: 'Needs a Voice machine',
      speechModelsNeedComputer: 'Choose a Voice machine above to install and manage its speech models.',
      speechModelsChecking: 'Checking the speech models on your Voice machine…',
      speechModelsOff: 'Speech models are turned off on this server.',
      speechModelsUnreachable: 'Can’t reach your Voice machine right now.',
      speechModelsUnsupported: 'Your Voice machine can’t run speech models.',
      speechModelsTimeout: 'Your Voice machine didn’t answer in time.',
      speechModelsFailed: 'Speech models couldn’t be loaded.',
      computerDescription: 'The machine that runs speech models and signs in to connected accounts for voice. Shared across your devices.',
      connectionTitle: 'Connection',
      timeoutTitle: 'Give up on a speech request after',
      timeoutDescription: "For endpoints and speech models.",
    },
  },
};


export const voiceSettingsPagesTranslationsEnglish = { en } as const satisfies Pick<Record<string, VoiceSettingsPagesCopy>, "en">;
