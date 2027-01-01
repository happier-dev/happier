export type ExecutionRunBackendStartContext = Readonly<{
  agentAccountSettings?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').AdmittedAgentAccountSettingsV1;
  publishDetachedRunTranscript?: import('@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher').ExecutionRunTranscriptPublisher;
  /** The Run was previously admitted. A fresh Run with a provider session handle does not set this. */
  reopeningRetainedRun?: true;
  /** Requester material opened by the admitted installation and held by this runtime. */
  broughtContent?: import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1').RestrictedRunStartContentV1;
  /** Requester custody for the existing plugin attachment reader at provider dispatch. */
  withComposerAttachmentRequester?: import('@/plugins/runtime/lifecycle/contributions/targetComposerAttachments').WithAttachmentRequesterAccount;
  broughtMcpOperation?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  cwd?: string;
  capabilitySelection?: import('@happier-dev/protocol').SessionCapabilitySelectionV1;
  allowedTools?: import('@happier-dev/protocol/runtime/agentSessionV1').AgentSessionConfigurationSnapshotV1['allowedTools'];
  unlistedTools?: import('@happier-dev/protocol/runtime/agentSessionV1').AgentSessionConfigurationSnapshotV1['unlistedTools'];
  intentInput?: unknown;
  /** The Run's admitted instructions: its Role's text with the person's own words. */
  instructions?: string;
  /** Existing Account admission projected to a finite Review plugin. */
  admittedRequesterAccountId?: string;
  /** Host-only private custody for native finite Review work files. */
  openReviewWork?: Extract<import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunOpenRequest, { kind: 'create' }>['openReviewWork'];
  prepareMemberReviewWork?: (member: import('@/daemon/agentIsolation/agentIsolationNativeIdentity').AgentIsolationMemberNativeIdentity) => Promise<import('@/daemon/executionRunRegistry').OpenedMemberFiniteReviewWork>;
  /** Host-admitted parent source for the first bounded side-question open. */
  sideQuestionNativeFork?: Readonly<{
    source: Extract<import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionOpenRequest, { kind: 'fork' }>['source'];
    runtimeDescriptorV1?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionOpenRequest['runtimeDescriptorV1'];
    onOpened(): void;
    prepareReplay(): Promise<void>;
  }>;
  /** Occurrence-local child job transport for managed tool launches. */
  prepareHeldChildJobEnvironment?: () => Promise<Readonly<Record<string, string>>>;
  /** Host-private selected-model fact, read once during runtime preparation. */
  readSelectedModelStructuredOutputSupport?: (signal: AbortSignal) => Promise<boolean>;
  structuredInput?: import('@happier-dev/protocol').HappierStructuredInputV1;
  /** Existing Workflow input admission associated with this native input, never a public request field. */
  recordWorkflowImageConsumption?: (localInputId: string, count: number) => void;
  readWorkflowInputImages?: (localInputId: string) => import('@/agent/runtime/bridges/executionRun/executionRunWorkflowObservation').ExecutionRunWorkflowObservationSink['openInputImages'];
  localInputId?: string;
  resultContract?: import('@happier-dev/protocol').ExecutionRunResultContractV1;
  retentionPolicy?: import('@happier-dev/protocol').ExecutionRunRetentionPolicy;
  intent?: import('@happier-dev/protocol').ExecutionRunIntent;
  /**
   * The accepted run's lifecycle class. It is carried here — beside the
   * retention policy it is always decided with — so runtime adapter selection
   * reads the actual lifecycle instead of inferring one from an intent name.
   */
  runClass?: import('@happier-dev/protocol').ExecutionRunClass;
  ioMode?: import('@happier-dev/protocol').ExecutionRunIoMode;
  profileId?: string;
  profileSourceCustody?: import('@happier-dev/protocol').PluginSourceCustodyV1;
  acpSessionModeId?: string;
  runtimeDescriptorV1?: import('@happier-dev/protocol').PortableRuntimeDescriptorV1;
  workflowUsageBound?: true;
  /** Account-only delivery under the Run's admitted requester custody. */
  finiteAccountUsage?: Readonly<{
    accountingAuthority?: Readonly<{ token: string; serverId: string; machineId: string }>;
    publish?: ReturnType<typeof import('@/usage/createUsageObservationPublisher').createUsageObservationPublisher>['publishAccountRuntime'];
  }>;
  /**
   * Host-private projection of an already-normalized provider usage event.
   * The Execution Run controller supplies exact input correlation and durable
   * ordering; plugins never receive or implement this callback.
   */
  observeWorkflowUsage?: (input: Readonly<{
    turnId: string | null;
    observationId: string;
    observation: import('@/usage/usageObservation').UsageObservation;
  }>) => void;
}>;

export type ExecutionRunBackendIsolation = Readonly<{
  env?: Record<string, string>;
  unsetEnvKeys?: readonly string[];
  settingsPath?: string;
}>;
