
import { CLAUDE_ASK_FIRST_MODE_ID } from '../agent/permissionModes.js';

export const CLAUDE_UI_DESCRIPTOR = Object.freeze({
  kind: 'plugin.ui.v1',
  pluginId: 'happier.agent.claude',
  agentId: 'claude',
  version: 1,
  identityColor: { light: '#eb6834', dark: '#d95926' },
  display: {
    nameKey: 'agentInput.agent.claude',
    subtitleKey: 'profiles.aiBackend.claudeSubtitle',
    permissionModeI18nPrefix: 'agentInput.permissionMode',
    ownDefaultMayBeAuto: true,
    permissions: { promptProtocol: 'claude' },
    availability: { experimental: false },
    connectedService: {
      serviceId: 'anthropic',
      labelKey: 'agentInput.connectedServiceLabel.claude',
      connectRoute: '/(app)/settings/connect/claude',
    },
    flavorAliases: ['claude'],
    sessionModes: {
      staticOptions: [
        {
          id: 'default',
          nameKey: 'agentInput.mode.build',
          descriptionKey: 'agentInput.mode.buildDescription',
        },
        {
          id: 'plan',
          nameKey: 'agentInput.mode.plan',
          descriptionKey: 'agentInput.mode.planDescription',
        },
        {
          id: CLAUDE_ASK_FIRST_MODE_ID,
          nameKey: 'settingsActions.modes.askFirst',
          descriptionKey: 'agentInput.mode.askFirstDescription',
        },
      ],
    },
    resume: {
      uiVendorResumeIdLabelKey: 'sessionInfo.claudeCodeSessionId',
      uiVendorResumeIdCopiedKey: 'sessionInfo.claudeCodeSessionIdCopied',
    },
    localControl: true,
    toolRendering: {
      hideUnknownToolsByDefault: false,
    },
    picker: {
      iconName: 'sparkle',
      iconScale: 1.1,
      cliGlyph: '✳︎',
      cliGlyphScale: 1.0,
      profileCompatibilityGlyphScale: 1.14,
    },
    avatarOverlay: {
      circleScale: 0.35,
      iconScaleRatio: 0.22,
    },
    icon: { assetId: 'claude' },
  },
  behavior: {
    accountingSourcePresentation: [
      {
        sourceId: 'claude-assistant-usage',
        title: {
          key: 'usage.board.page.sourceClaudeResponses',
          fallback: 'Claude responses'
        }
      },
      {
        sourceId: 'claude-sdk-result',
        title: {
          key: 'usage.board.page.sourceClaudeSessionSummaries',
          fallback: 'Claude session summaries'
        }
      }
    ],
    descriptorId: 'claude.uiBehavior.v1',
    connectedServices: {
      poolSettings: [{
        id: 'claude-auto-continue',
        kind: 'boolean',
        policyKey: 'nativeUsageLimitContinuation',
        serviceLocalIds: ['claude-subscription', 'anthropic'],
        titleKey: 'connectedServicesPool.nativeUsageLimitContinuationTitle',
        subtitleKey: 'connectedServicesPool.nativeUsageLimitContinuationSubtitle',
      }],
    },
    payload: {
      sessionExtras: {
        values: ['agentSdk', 'unifiedTerminal'],
        settingKey: { scope: 'account', localId: 'claudeUnifiedTerminalEnabled' },
        booleanValues: { true: 'unifiedTerminal', false: 'agentSdk' },
        defaultValue: 'agentSdk',
      },
    },
    // The attached-terminal viewer and the pending-input custody presentation are
    // host-owned decisions over host-owned facts (`terminal.controlServiceabilityV1`
    // and the `pendingInputInterruptAndRunLocalId` runtime capability). Claude only
    // declares that its runner produces them, exactly as an installed Agent would.
    attachedSessionTerminal: {
      supported: true,
    },
    pendingDelivery: {
      custodyLabelKey: 'session.pendingMessages.deliveryStatus.queuedInClaude',
      interruptAndRun: true,
    },
    // Claude's terminal dialog owner supplies the candidate setting mutation
    // with its option. This declaration only allowlists the exact dialog,
    // setting/value vocabulary, and host-owned attached-terminal presentation.
    askUserQuestion: {
      dialogs: [
        {
          dialogId: 'switch_model',
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'usage_limit',
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'resume_choice',
          settingMutation: {
            settingId: { scope: 'account', localId: 'claudeUnifiedTerminalResumeChoice' },
            allowedValues: ['resume_from_summary', 'resume_full_session'],
          },
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'safeguard_pause',
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'effort_change',
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'trust_folder',
          settingMutation: {
            settingId: { scope: 'account', localId: 'claudeUnifiedTerminalWorkspaceTrust' },
            allowedValues: [
              'always_trust_happier_workspaces',
              'always_reject_happier_workspaces',
            ],
          },
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
        {
          dialogId: 'unrecognized_confirmation',
          terminalNotice: {
            headerKey: 'tools.askUserQuestion.attachedTerminalNotice.header',
            questionKey: 'tools.askUserQuestion.attachedTerminalNotice.question',
          },
          terminalSecondaryAction: {
            kind: 'openAttachedTerminal',
            labelKey: 'tools.askUserQuestion.attachedTerminalNotice.openTerminal',
            descriptionKey: 'tools.askUserQuestion.attachedTerminalNotice.description',
          },
        },
      ],
    },
    // Capability-driven editable-goal gating. Active sessions use the runner's live session RPC
    // registry; a persisted goal item carrying `goalCapabilities.canEdit` is only the detached-session
    // semantic fallback. This keeps provider support and actual remote reachability separate.
    workState: {
      editableGoals: {
        capabilityDriven: true,
        persistedGoalSnapshot: {
          path: ['sessionWorkStateV1'],
          itemKind: 'goal',
          providerFields: ['agentId', 'backendId'],
        },
      },
    },
    sessionComposer: {
      nonSteerableWhileBusy: {
        reason: 'provider_config_change_refused',
        metaKeys: ['reasoningEffort'],
        sessionConfigOptionIds: ['reasoning_effort'],
        freshModelOverride: true,
      },
    },
    contextWindow: {
      defaultTokens: 200_000,
      modelRules: [
        {
          idSuffix: '[1m]',
          descriptionIncludesAny: ['1 million', '1m context'],
          tokens: 1_000_000,
        },
      ],
      observedUsageBumpTokens: [200_000, 1_000_000],
      trustObservedUsageBeyondKnown: true,
    },
    externalSessions: {
      sessionHandoff: {
        clearMetadataKeys: [
          'claudeTranscriptPath',
          'claudeLastCheckpointId',
          'claudeLastAssistantUuid',
        ],
      },
      browse: {
        order: 20,
        sourceOptions: [
          {
            key: 'claude:default',
            labelKey: 'externalSessions.browseSourceClaudeDefault',
            source: { kind: 'claudeConfig' },
          },
        ],
        compatibleSource: {
          sourceKind: 'claudeConfig',
          optionalFields: ['configDir', 'projectId'],
        },
        linkEnsureRequestExtras: {
          sourceFromCandidate: {
            sourceKind: 'claudeConfig',
            optionalFields: ['configDir', 'projectId'],
          },
        },
      },
    },
  },
  session: {
    providerBehavior: {
      kind: 'session.providerBehavior.v1',
      agentTeam: {
        kind: 'session.agentTeamBehavior.v1',
        snapshotKey: 'claudeTeam',
        providerLabel: 'Claude',
        flavorAliases: ['claude'],
        tools: {
          teamCreate: ['AgentTeamCreate', 'TeamCreate'],
          teamDelete: ['AgentTeamDelete', 'TeamDelete'],
          teamSendMessage: ['AgentTeamSendMessage', 'TeamSendMessage'],
          subagentSpawn: ['Agent', 'Task'],
          activeTeamFallbackSubagentSpawn: ['Agent'],
          configMutation: ['Edit', 'Write'],
        },
        configTeamPath: {
          rootDirectory: '.claude',
          teamsDirectory: 'teams',
          filename: 'config.json',
        },
        lifecycleEvents: {
          ignoreActivityPreview: ['idle_notification', 'shutdown_approved'],
          shutdownApproved: 'shutdown_approved',
        },
      },
    },
    visibleMessages: {
      kind: 'session.visibleMessages.v1',
      subagentKinds: ['agent_team_member'],
      fallbackToolNames: ['Agent', 'Task'],
      excludeJsonEventTypes: ['idle_notification', 'shutdown_approved'],
    },
  },
  message: {
    metaOverrides: [
      {
        id: 'reasoning-effort',
        targetKey: 'reasoningEffort',
        value: {
          kind: 'sessionConfigOptionOverride',
          key: 'reasoning_effort',
        },
        normalize: 'trimLowercase',
      },
    ],
  },
  components: {
    slots: [
      {
        id: 'claude.subagentLaunchCards',
        slot: 'sessionSubagents.launchCards',
        surfaceId: 'subagent-launch',
        props: {
          teamIds: {
            kind: 'subagentGroupKeys',
            subagentKinds: ['agent_team_member'],
          },
        },
      },
      {
        id: 'claude.teammateDetailsTab',
        slot: 'sessionSubagents.teammateDetailsTab',
        surfaceId: 'subagent-details',
        resourceKind: 'claudeSubagentLauncher',
        iconName: 'users',
        tab: {
          keyPrefix: 'claude-subagent-launcher',
          titleKey: 'session.subagents.panel.claudeTeamTitle',
          subtitleKey: 'session.subagents.panel.launchClaudeTeamsSubtitle',
        },
      },
    ],
  },
  assets: {
    svgIcon: { path: 'assets/agent-mark.svg' },
  },
});
