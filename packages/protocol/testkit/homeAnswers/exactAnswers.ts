// These definitions carry closed wire contracts. Each must still refuse an added field.
type ExactAnswer = { file: string; reason: string; parts?: readonly string[]; additiveParts?: readonly string[]; omittableRows?: readonly string[] };

export const exactAnswers: Readonly<Record<string, ExactAnswer>> = {
    InternalTaskListOutputSchema: {
        file: 'packages/protocol/src/actions/internalTaskActions.ts',
        reason: 'Public Task rows exclude private saved-work markers.',
        parts: ['$.todos[]'],
    },
    InternalTaskTransitionOutputSchema: {
        file: 'packages/protocol/src/actions/internalTaskActions.ts',
        reason: 'The returned public Task excludes private saved-work markers.',
        parts: ['$.todo'],
    },
    PluginWebhookAccountSafeStatusResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/statusV1.ts',
        reason: 'The App status contract rejects raw delivery payloads and private metadata.',
    },
    SessionSystemRecordStoredUpsertResponseSchema: {
        file: 'packages/protocol/src/sessions/system/records/sessionSystemRecordRoutes.ts',
        reason: 'V1 record writes return a closed routing envelope with a separately opened stored payload.',
    },
    AccountApiTokenEncryptionAccessResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: "Returns the token's encryption access.",
    },
    AccountApiTokenIntrospectionSubjectFailureV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: 'Token introspection denial.',
    },
    AccountApiTokenIntrospectionSuccessV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: 'Token introspection result with subject and access scope.',
    },
    AccountApiTokensServerErrorV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: "Management and signing recovery share a closed credential error contract.",
    },
    AccountDirectoryLinkPutResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns the Directory issuer signing key and subject binding.",
    },
    AccountDirectoryRouteErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: 'Account directory errors have a closed, credential-free shape.',
    },
    AccountEmailChangeRequestResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Sign-in email verification uses the exact receipt to move to its next step.",
    },
    AccountEncryptionCurrentnessErrorResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "The credential client treats validated error readiness as a trusted Account encryption fact and rejects messages mixing in a mode field.",
    },
    AccountEncryptionMigrateAutomationsInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateBlockersResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: "The App reads this exact report before beginning encryption migration; an unknown blocker cannot be ignored.",
    },
    AccountEncryptionMigrateExternalAuthProofSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Authorization proof shared with the encryption migration request.',
    },
    AccountEncryptionMigratePrivateLabelInventoryV1Schema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSettingsHistoryInventoryPageSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSuccessResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: "Returns the resulting Account encryption mode and migrated rows.",
        additiveParts: ['$.profileRows.transferControl'],
    },
    AccountEncryptionMigrateTodosInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionModeResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Account mode is the read/write encryption authority.",
    },
    AccountErasureErrorV1Schema: {
        file: 'packages/protocol/src/auth/accountErasure.ts',
        reason: "The Account deletion client requires an exact refusal before offering a resource dependency as actionable.",
    },
    AccountHistoricalEncryptionKeyForgetResultV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The recovery UI uses this result to settle removal of a retained key.",
    },
    AccountMtlsIdentityConnectChallengeV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: 'Mutual TLS sign-in challenge.',
    },
    AccountPasswordMutationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The Account password routes settle sign-in credential changes through the exact response.",
    },
    AccountPqEnrollmentMutationResponseV1Schema: {
        file: 'packages/protocol/src/crypto/accountPqEnrollmentSchemasV1.ts',
        reason: "Returns Account binding proof and enrollment facts.",
    },
    AccountRecipientKeyUnavailableResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Terminal and Account sign-in use this refusal to identify a missing recipient key before continuing.",
    },
    AccountRecoveryHistoryReadResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: "Returns the retained Account recovery key binding.",
    },
    AccountRecoveryRotationErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: "Recovery key rotation keeps the existing exact refusal contract.",
    },
    AccountRecoveryRotationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: 'Key material returned during account recovery rotation.',
    },
    AccountRefreshCredentialErrorV1Schema: {
        file: 'packages/protocol/src/auth/refreshCredential.ts',
        reason: "Machine sign-in refresh keeps the exact authentication error contract across bootstrap, refresh and external issuance.",
    },
    AccountRefreshCredentialResponseV1Schema: {
        file: 'packages/protocol/src/auth/refreshCredential.ts',
        reason: 'Credential refresh exchange.',
    },
    AccountScopedResealCompletionResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Settings completes encryption recovery only after validating the reseal completion response.",
    },
    AccountScopedWritePolicyChangedResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Settings and credential writers use this response to choose the next Account encryption write policy.",
    },
    AccountSecurityGetResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Account security and reauthentication use its exact encryption mode, credential revision and password parameters.",
    },
    AccountSecurityRouteErrorV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Account recovery and reauthentication refusals are decisions, including their declared reasons.",
    },
    AccountSignInForOtherComputerOutputSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Sign-in handoff to a different computer.',
    },
    AccountSignInNotFoundSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Sign-in lookup denial.',
    },
    AccountSignInsRevokeOutputSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Result of revoking account sign-in access.',
    },
    ActionApprovalRequestCreatedResultSchema: {
        file: 'packages/protocol/src/actions/actionApprovalRequestCreatedResultV1.ts',
        reason: "Workspace Sync uses the exact approval receipt to distinguish approval from a conflict settlement or an accepted operation.",
    },
    ActionFailureCauseV1Schema: {
        file: 'packages/protocol/src/actions/actionFailureCauseV1.ts',
        reason: "The other-computer sign-in refusal supplies the typed failure ending requester credential acquisition.",
    },
    AdmittedSessionBrowserPolicyV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionBrowserAccessV1.ts',
        reason: 'Browser access restrictions enforced by the computer.',
    },
    AgentSignInPrepareResponseSchema: {
        file: 'packages/protocol/src/daemon/agentSignIn.ts',
        reason: 'Agent sign-in challenge or denial.',
    },
    AgentSignInStatusResponseSchema: {
        file: 'packages/protocol/src/daemon/agentSignIn.ts',
        reason: 'Agent sign-in state and credential handoff.',
    },
    ArtifactAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccountEncryptionMigrationV1.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ArtifactBlobAccountEncryptionStageV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactBinaryV1.ts',
        reason: "Returns the staged blob receipt used in Account encryption migration.",
    },
    ArtifactDocumentV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactActionsV1.ts',
        reason: "The document owner distinguishes Account and Team access.",
        parts: ['$.owner'],
    },
    AutomationDefinitionDetailSchema: {
        file: 'packages/protocol/src/automations/automationApiV3.ts',
        reason: "Retired-trigger history belongs to the Run record.",
    },
    AutomationV3RunDetailSchema: {
        file: 'packages/protocol/src/automations/automationApiV3.ts',
        reason: "The detail excludes private reply-context data.",
    },
    BackupVaultPreviewConsentSchema: {
        file: 'packages/protocol/src/auth/hostedTermsAcceptance.ts',
        reason: "Carries the proof of consent for opening a backup vault.",
    },
    ConnectedAccountAttemptResponseSchema: {
        file: 'packages/protocol/src/connect/connectedAccountDaemonRpcV1.ts',
        reason: "The daemon OAuth reader rejects malformed sign-in states with extra callback or secret data.",
    },
    ConnectedAccountDaemonControlResponseSchema: {
        file: 'packages/protocol/src/connect/connectedAccountDaemonRpcV1.ts',
        reason: "The response settles authenticated configuration CAS and exposes admitted credential custody.",
    },
    DaemonProviderModelProjectionResponseV1Schema: {
        file: 'packages/protocol/src/rpc/providers.ts',
        reason: "The Machine reads source authority, authorization and request policy from this projection.",
    },
    DeploymentPublishPrepareResultV1Schema: {
        file: 'packages/protocol/src/deployments/deploymentPublishPreparationV1.ts',
        reason: "Publish preparation identifies the Account or Team that owns the Project.",
        parts: ['$.project.newProject.owner', '$.project.owner'],
    },
    DiscussionAccountEncryptionInventoryV1Schema: {
        file: 'packages/protocol/src/discussions/accountEncryptionMigration.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ExternalActionExecutionAuthorizationV1Schema: {
        file: 'packages/protocol/src/actions/externalActionApi.ts',
        reason: "Carries an execution token and its authentication and target binding.",
    },
    ExternalActionExecutionAuthorizationVerifyResponseV1Schema: {
        file: 'packages/protocol/src/actions/externalActionApi.ts',
        reason: 'Execution authorization for an external caller.',
    },
    ExternalOAuthFinalizeAuthSuccessResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: 'Sign-in credentials issued by OAuth finalization.',
    },
    ExternalOAuthFinalizeConnectSuccessResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "The App reads a replacement Account token from the external identity connection completion.",
    },
    ExternalOAuthParamsResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "Account-service and Team sign-in read purpose-bound endpoint and admission data; the old catch-all URL must not accept a broken qualified response.",
    },
    ExternalSessionStatusGetResponseSchema: {
        file: 'packages/protocol/src/sessions/external/daemonRpcV1.ts',
        reason: "The Machine reads takeover capabilities and source boundary from this status.",
        parts: ['$.externalAgent'],
    },
    ExternalSessionTranscriptRefreshReadAfterResponseV1Schema: {
        file: 'packages/protocol/src/sessions/external/secureRefreshV1.ts',
        reason: "The requester verifies the exact Session, Machine and source custody binding.",
    },
    GetSessionFollowResponseSchema: {
        file: 'packages/protocol/src/sessions/follow/api.ts',
        reason: "The stored Follow one-shot choice and delivery witness remain exact inside the answer.",
        parts: ['$.follow.once', '$.follow.onceDelivery'],
    },
    GuestCliIdentityV1Schema: {
        file: 'packages/protocol/src/features/payload/capabilities/guestCliIdentityV1.ts',
        reason: "Selects the trusted guest CLI identity and installation payload.",
    },
    HomeDeviceApprovalListV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns pending sign-in and device approval requests.",
        parts: ['$[]'],
    },
    HomeLoginAssertionResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns a Home sign-in assertion.",
    },
    HomeLoginRedemptionResultV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns redeemed sign-in credentials or the required device approval.",
    },
    KeyChallengeV2IssueResponseSchema: {
        file: 'packages/protocol/src/auth/keyChallenge.ts',
        reason: "Sign-in and Account recovery consume the challenge and its audience.",
    },
    ListAccountSessionFollowsResponseV1Schema: {
        file: 'packages/protocol/src/sessions/follow/api.ts',
        reason: "The stored Follow one-shot choice and delivery witness remain exact inside the answer.",
        parts: ['$.follows[].once', '$.follows[].onceDelivery'],
    },
    LocalServicePreviewNativeDirectAccessV1Schema: {
        file: 'packages/protocol/src/local/services/preview/nativeDirect.ts',
        reason: "Carries a signed direct-access grant and its destination.",
    },
    LocalServicePreviewServerAccessV1Schema: {
        file: 'packages/protocol/src/local/services/preview/nativeDirect.ts',
        reason: "Carries an expiring access URL for the private preview.",
    },
    LocalServiceTemporaryPreviewAdmissionV1Schema: {
        file: 'packages/protocol/src/local/services/public/v1.ts',
        reason: "Binds temporary access to the admitted preview owner and destination.",
    },
    MachineAdmissionVerifyResponseV1Schema: {
        file: 'packages/protocol/src/machines/machineAccessV1.ts',
        reason: 'Access decision for admission to a Machine.',
    },
    MachineContentKeyTransitionResultV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "Returns key basis and Machine key material for the transition.",
    },
    MachineContentKeyTransitionSnapshotV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "Returns the Account recipient and Machine keys for the transition.",
    },
    MachineLiveStreamRelayEnvelopeV1Schema: {
        file: 'packages/protocol/src/machines/peer/mediation/stream/v1.ts',
        reason: "The relay validates the submitted Machine stream envelope before forwarding it.",
    },
    MachinePublishedRowV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "The failing field is in the enrolled managed Machine identity; its custom read rejects invalid references.",
        parts: ['$.managedMachineRef'],
    },
    MachinePublishedRowWireV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "The failing field is in the enrolled managed Machine identity.",
        parts: ['$.managedMachineRef'],
    },
    MachineReadBatchResponseV1Schema: {
        file: 'packages/protocol/src/machines/machineReadBatchV1.ts',
        reason: "The failing field is in the enrolled managed Machine identity; the batch already has an answer reader.",
        parts: ['$.results[].machine.managedMachineRef'],
    },
    MachineRegistrationReplacementResultSchema: {
        file: 'packages/protocol/src/machines/identity/machineReplacement.ts',
        reason: "The installed Machine uses the result to reconcile a previous Machine identity.",
    },
    ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ManagedMachinePresetOwedRecipientCensusesV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Encryption inventory and recipient bindings for managed presets.',
    },
    ManagedMachinePresetRecipientCensusResultV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Recipient bindings for a managed Machine preset.',
    },
    ManagedMachineSignInOccurrencesV1Schema: {
        file: 'packages/protocol/src/machines/managed/actionsV1.ts',
        reason: 'Sign-in grant bindings for a managed Machine.',
    },
    MessageActionDurableResolutionV1Schema: {
        file: 'packages/protocol/src/sessions/messages/messageActionReferenceV1.ts',
        reason: 'The durable lookup determines whether the referenced message is available to the requester and excludes decrypted text and SDK policy.',
    },
    NativeAuthEmailAcceptedResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Email verification and password reset use a shared exact response to avoid exposing Account existence.",
    },
    NativeEmailPasswordErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Native login chooses the sign-in provider through this typed refusal.",
    },
    NativeEmailPasswordLoginResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: 'Credentials issued by email and password sign-in.',
    },
    NativeEmailPasswordPreloginResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Selects the password sign-in KDF and purpose.",
    },
    NativeEmailPasswordProvisionResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: 'Credentials issued when provisioning an account.',
    },
    NativeEmailPasswordUnlockResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Carries the wrapped recovery secret and unlock challenges.",
    },
    NativeEmailVerifyPreviewResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "The sign-in App chooses a continuation from the inspected one-time email verification bearer.",
    },
    NativePasswordResetPreviewResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "The password recovery App uses this exact response to establish that the submitted bearer is valid.",
    },
    PasswordMutationPreparationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Carries the target credential or password mutation challenge.",
    },
    PeerTcpTunnelRelayEnvelopeSchema: {
        file: 'packages/protocol/src/machines/peer/mediation/tunnel/relay.ts',
        reason: "The relay validates the submitted tunnel envelope before forwarding it.",
    },
    PlainPasswordResetSubmitResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The sign-in recovery endpoint reports password reset completion under its exact contract.",
    },
    PluginAccountDataEraseServerErrorV1Schema: {
        file: 'packages/protocol/src/plugins/data/accountEraseV1.ts',
        reason: "The live route exposes the present-user authority decision.",
    },
    PluginAvailabilityCollectionWritersClaimActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: "Returns the exact preparation bindings used to admit Collection writers.",
    },
    PluginAvailabilityIntentReadActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: "The host uses stored writable contracts, Project scope and manifest declarations to admit plugin work.",
        additiveParts: ['$.declarationBodies[].manifest.contributes'],
        // Manifest admission withdraws an unsupported renderer before the host can use it.
        omittableRows: ['$.declarationBodies[].manifest.contributes.ui.renderers[]'],
    },
    PluginAvailabilityIntentSetActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: "The returned intent contains the writable contracts and Project scope enforced by the host.",
    },
    PluginAvailabilityPackageAssetReadActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: "The reader verifies a package asset using the descriptor and integrity binding.",
    },
    PluginAvailabilityReleaseReadActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: "Immutable release lookup excludes intent and Marketplace authority.",
        additiveParts: ['$.facts.normalizedManifest.contributes'],
    },
    PluginPermissionGrantListActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/permissions/grants.ts',
        reason: "Returns permission grants and the pending requests that identify their authority and scope.",
    },
    PluginWebhookEndpointCredentialConfigureResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/endpointV1.ts',
        reason: "Can return a generated endpoint credential.",
    },
    PluginWebhookEndpointCredentialRotateResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/endpointV1.ts',
        reason: "Can return a generated replacement endpoint credential.",
    },
    PluginWebhookEndpointEnsureResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/endpointV1.ts',
        reason: "Can return a generated endpoint credential.",
    },
    PluginWebhookEndpointReadResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/endpointV1.ts',
        reason: "Carries webhook verifier keys, event permissions and sender policy.",
    },
    PluginWebhookEndpointRoutingPolicyUpdateResultV1Schema: {
        file: 'packages/protocol/src/plugins/webhooks/endpointV1.ts',
        reason: "Returns policy applied by the endpoint when admitting senders.",
    },
    PrivateLabelRecipientCensusResponseV1Schema: {
        file: 'packages/protocol/src/crypto/privateLabelRecipientCensusV1.ts',
        reason: 'Recipients of a private label key.',
    },
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        reason: "Carries the signed withdrawal receipt for provisioning authority.",
    },
    PrivateProvisionBrokerPublicKeyV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        reason: "Carries the broker public key for sealing provisioning material.",
    },
    ProfileRowReadWithTransferV1Schema: {
        file: 'packages/protocol/src/profiles/profileRecordSchemaV1.ts',
        reason: "The transfer control includes the envelope and inventory used in Profile transfer.",
        parts: ['$.transferControl'],
    },
    ProjectAccountRowAuthoringSessionResponseV1Schema: {
        file: 'packages/protocol/src/projects/projectAccountRowsV1.ts',
        reason: "The Account row content must exactly match the declared plaintext or encrypted envelope.",
        parts: ['$.row.content'],
    },
    ProjectAccountRowMutationResponseV1Schema: {
        file: 'packages/protocol/src/projects/projectAccountRowsV1.ts',
        reason: "The Account row content must exactly match the declared plaintext or encrypted envelope.",
        parts: ['$.rows[].content'],
    },
    ProjectSourcesFailureV1Schema: {
        file: 'packages/protocol/src/projects/sources/projectSourceV1.ts',
        reason: "The conflict reports the current Project Source owner.",
        parts: ['$.current.owner'],
    },
    ProjectSourcesReadBatchOutputV1Schema: {
        file: 'packages/protocol/src/projects/sources/projectSourceV1.ts',
        reason: "The Project Source owner binds the records to an Account or Team.",
        parts: ['$.results[].result.source.owner'],
    },
    ProviderBrokerAccountAdmissionResponseV2Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Provider broker access admission.',
    },
    ProviderBrokerAccountOpenResponseV2Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderBrokerActionOpenResponseV3Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderBrokerModelCatalogAuthorizationResponseV1Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Provider model catalog access authorization.',
    },
    ProviderBrokerOpenResponseV1Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderBrokerQuotaOpenResponseV4Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderBrokerWatcherOpenResponseV1Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderBrokerWatcherRefreshResponseV1Schema: {
        file: 'packages/protocol/src/providers/brokerRouteGrantV1.ts',
        reason: 'Carries a signed provider route grant.',
    },
    ProviderResetConfirmationRequiredSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "The external identity flow uses the typed custody-loss count to choose the confirmation step.",
    },
    QualifiedConnectedAccountRefreshLeaseResponseV4Schema: {
        file: 'packages/protocol/src/connect/qualifiedConnectedAccountsV4.ts',
        reason: "The requester uses the lease owner, expiry and credential revision to determine refresh authority.",
    },
    RequesterSignInRenewalsResponseV1Schema: {
        file: 'packages/protocol/src/deployments/machineSessionSecretGrantV1.ts',
        reason: 'Renewal results for requester sign-in grants.',
    },
    ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema: {
        file: 'packages/protocol/src/reviews/comments/content.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    RunnerBrokerReadinessResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/readinessV1.ts',
        reason: "Carries the requester, target and credential selection binding checked by the runner.",
    },
    SavedSecretResourceEnvelopeCensusResponseV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretCatalogV1.ts',
        reason: 'Recipients of a wrapped secret key.',
    },
    SavedSecretResourceEnvelopeRepairOutputV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretResourceActionsV1.ts',
        reason: "Returns saved-secret envelope state from an encryption repair.",
    },
    ScheduledMediaWorkerRecipientSchema: {
        file: 'packages/protocol/src/artifacts/scheduledMediaKeyHandoff.ts',
        reason: 'Public key used to wrap the scheduled media key.',
    },
    ScmLogListResponseSchema: {
        file: 'packages/protocol/src/scm/index.ts',
        reason: "Commit identity and range authority are consumed for deployment triggers, pull requests and review evidence.",
    },
    SessionDataKeyEnvelopePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/sessionDataKeyEnvelopes.ts',
        reason: 'Session data key envelopes and recipient bindings.',
    },
    SessionFollowObserveAccountSourceRoutesBatchResponseV1Schema: {
        file: 'packages/protocol/src/sessions/follow/sessionFollowTransportV1.ts',
        reason: "Each observation carries source prefix and receiver evaluation used by Follow admission.",
    },
    SessionFollowObserveAccountSourceRoutesResponseV1Schema: {
        file: 'packages/protocol/src/sessions/follow/sessionFollowTransportV1.ts',
        reason: "Source-route observation carries the receiver evaluation and admitted source prefix.",
    },
    SessionFollowRuleErrorResponseV1Schema: {
        file: 'packages/protocol/src/sessions/follow/sessionFollowRuleV1.ts',
        reason: "Account encryption migration uses the refusal to distinguish its inventory and Account-mode errors.",
    },
    SessionInputRefusalDispositionV1Schema: {
        file: 'packages/protocol/src/sessions/messages/sessionInputResultV1.ts',
        reason: 'The disposition settles a proven pre-effect refusal for the exact Pending input.',
    },
    SessionMessageV1Schema: {
        file: 'packages/protocol/src/sessions/messages/sessionMessagesPageV1.ts',
        reason: "The Follow relation is part of the stored input admission receipt.",
        parts: ['$.inputAdmissionReceipt.followRelations[]'],
    },
    SessionOrganizationAccountEncryptionMigrationInventorySchema: {
        file: 'packages/protocol/src/sessions/organization/accountEncryptionMigrationInventory.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    SessionPublicLinkCreateActionResultV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionAccessActionsV1.ts',
        reason: "Can carry the bearer URL with the Session's public access settings.",
    },
    SessionReadBatchResponseV1Schema: {
        file: 'packages/protocol/src/sessions/read/sessionReadBatchV1.ts',
        reason: "The Follow relation is part of the input admission receipt on question corrections.",
        parts: ['$.results[].questionCorrections[].inputAdmissionReceipt.followRelations[]'],
    },
    SessionReadStateSetResultV1Schema: {
        file: 'packages/protocol/src/sessions/readState/actions.ts',
        reason: "The stored Follow one-shot choice and delivery witness remain exact inside the answer.",
        parts: ['$.viewer.follow.once', '$.viewer.follow.onceDelivery'],
    },
    SessionRunnerRuntimeStateV1Schema: {
        file: 'packages/protocol/src/sessions/control/sessionRunnerRuntimeV1.ts',
        reason: "Runner lifecycle settles process ownership and a planned restart through this state.",
    },
    SessionSecretGrantResultV1Schema: {
        file: 'packages/protocol/src/deployments/machineSessionSecretGrantV1.ts',
        reason: 'Admission and grant material for Session secrets.',
    },
    SessionViewerProjectionV1AnswerSchema: {
        file: 'packages/protocol/src/sessions/personal/viewer.ts',
        reason: "The stored Follow one-shot choice and delivery witness remain exact inside the answer.",
        parts: ['$.follow.once', '$.follow.onceDelivery'],
    },
    SetSessionFollowResponseSchema: {
        file: 'packages/protocol/src/sessions/follow/api.ts',
        reason: "The stored Follow one-shot choice and delivery witness remain exact inside the answer.",
        parts: ['$.follow.once', '$.follow.onceDelivery'],
    },
    SharedSavedSecretPromoteOutputV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretResourceActionsV1.ts',
        reason: "The approval executor requires an exact promotion receipt before settling it as executed, including when malformed bytes carry plaintext.",
    },
    TeamArtifactCreateRecipientsResponseV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccessV1.ts',
        reason: 'Recipient bindings for Team Artifact encryption.',
    },
    TeamCredentialDirectMaterialCensusOutputV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialCensusV1.ts',
        reason: 'Recipients of direct Team credential material.',
    },
    TeamCredentialDirectMaterialMineResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialV1.ts',
        reason: 'Credential material and its recipient bindings.',
    },
    TeamCredentialDirectMaterialPreparationResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialV1.ts',
        reason: "Returns the recipients and source binding used to seal a Team credential.",
    },
    TeamInvitationPostAuthContinuationV1Schema: {
        file: 'packages/protocol/src/teams/invitation.ts',
        reason: "The invitation continuation is shared with the exact accept input and is used during sign-in.",
    },
    TeamLabelEnvelopeWorkV1Schema: {
        file: 'packages/protocol/src/teams/groupLabel.ts',
        reason: 'Recipient bindings for private Team labels.',
    },
    TeamSummaryV1Schema: {
        file: 'packages/protocol/src/teams/projections.ts',
        reason: "Restricted Machine Workflow startup consumes this Team identity, which is also a batch input.",
    },
    UsageSessionEvidenceResponseSchema: {
        file: 'packages/protocol/src/usage/usageSessionEvidence.ts',
        reason: "The Follow relation is part of the input admission receipt on question corrections.",
        parts: ['$.results[].questionCorrections[].inputAdmissionReceipt.followRelations[]'],
    },
    UserRecipientEnvelopeResponseSchema: {
        file: 'packages/protocol/src/social/friends.ts',
        reason: 'Readiness controls whether the reader can obtain recipient envelope material.',
        parts: ['$.user.recipientEnvelopeReadiness'],
    },
    V2SessionByIdNotFoundExactSchema: {
        file: 'packages/protocol/src/sessions/control/contract.ts',
        reason: "The App must confirm a transcript write against an exact absence before reconciling local transcript state.",
    },
    WorkspaceExecutionConfigListResponseV1Schema: {
        file: 'packages/protocol/src/workspaces/workspaceExecutionConfigRowV1.ts',
        reason: "The Account encryption migration reader must distinguish a complete empty census from an incomplete result.",
    },
    WorkspaceSyncTargetBootstrapPrepareResultV1Schema: {
        file: 'packages/protocol/src/sessions/control/handoff/workspaceSyncSchemas.ts',
        reason: "The target preparation receipt carries owner bindings and policy and baseline digests.",
    },
};
