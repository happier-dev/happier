import { afterEach, describe, expect, it, vi } from "vitest";

describe("W73 protocol cold-import AJV & actionSpecs cut contracts", () => {
  afterEach(() => {
    vi.doUnmock("./plugins/actions/jsonSchemaValidation.js");
    vi.doUnmock("./plugins/actions/jsonSchemaCompiler.js");
    vi.doUnmock("./plugins/contributions/voiceProviders.js");
    vi.doUnmock("./machines/managed/managedMachineV1.js");
    vi.doUnmock("./actions/actionSpecs.js");
    vi.doUnmock("./actions/actionCatalog.js");
    vi.doUnmock("./deployments/deploymentBackupRestoreV1.js");
    vi.doUnmock("ajv");
    vi.resetModules();
  });

  it("imports sessionVoicePreferenceV1Schema & providerSettings with 0 AJV and 0 voiceProviders and preserves read/write parity", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("Must not load ajv"); });
    vi.doMock("./plugins/actions/jsonSchemaValidation.js", () => { throw new Error("Must not load jsonSchemaValidation"); });
    vi.doMock("./plugins/contributions/voiceProviders.js", () => { throw new Error("Must not load voiceProviders"); });

    const [prefSchemaMod, providerSettingsMod] = await Promise.all([
      import("./sessions/instructions/sessionVoicePreferenceV1Schema.js"),
      import("./voice/realtime/providerSettings.js"),
    ]);

    expect(providerSettingsMod.VoiceProviderSettingsPresentationPathSchema.safeParse("voice.id").success).toBe(true);
    expect(providerSettingsMod.VoiceProviderSettingsPresentationPathSchema.safeParse("__proto__.bad").success).toBe(false);
    expect(providerSettingsMod.VoiceCredentialSlotIdSchema.safeParse("api_key").success).toBe(true);

    const sample = {
      providerContributionId: "happier.voice.builtin/local-neural",
      settingFieldPath: "voiceId",
      value: "af_heart",
      displayName: "Heart",
    };
    const written = prefSchemaMod.writeSessionVoicePreferenceV1ToMetadata({ existing: 1 } as Record<string, unknown>, sample);
    expect(written).toEqual({ existing: 1, work: { voicePreference: sample } });
    expect(prefSchemaMod.readSessionVoicePreferenceV1((written.work as { voicePreference: unknown }).voicePreference)).toEqual(sample);
    expect(prefSchemaMod.writeSessionVoicePreferenceV1ToMetadata(written, null)).toEqual({ existing: 1, work: {} });
  }, 30_000);

  it("imports sessionCreationCorrespondenceV1 & sessions/fork with 0 AJV and 0 managedMachineV1", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("Must not load ajv"); });
    vi.doMock("./plugins/actions/jsonSchemaValidation.js", () => { throw new Error("Must not load jsonSchemaValidation"); });
    vi.doMock("./machines/managed/managedMachineV1.js", () => { throw new Error("Must not load managedMachineV1"); });

    const [corrMod, forkMod] = await Promise.all([
      import("./sessions/creation/sessionCreationCorrespondenceV1.js"),
      import("./sessions/fork.js"),
    ]);

    expect(corrMod.readSessionCreationCorrespondence(null)).toBeNull();
    expect(forkMod.requiresReplayForSessionForkWorkspace({ forkWorkspace: "source" }, {})).toBe(false);
    expect(forkMod.requiresReplayForSessionForkWorkspace({ forkWorkspace: "source" }, { sessionDirectoryV1: { v: 1, kind: "managed" } })).toBe(true);
  }, 30_000);

  it("imports voice/actions, execution/runs/streaming, and voice/outputEvents with 0 actionSpecs & 0 AJV at module load", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("Must not load ajv"); });
    vi.doMock("./actions/actionSpecs.js", () => { throw new Error("Must not eagerly load actionSpecs"); });
    vi.doMock("./actions/actionCatalog.js", () => { throw new Error("Must not eagerly load actionCatalog"); });

    const [voiceActionsMod, streamingMod, outputEventsMod] = await Promise.all([
      import("./voice/actions.js"),
      import("./execution/runs/streaming.js"),
      import("./voice/outputEvents.js"),
    ]);

    expect(voiceActionsMod.VOICE_ACTION_FUNCTION_NAME).toBe("happier_voice_action");
    expect(voiceActionsMod.getVoiceActionFunctionTool().name).toBe("happier_voice_action");
    expect(streamingMod.ExecutionRunTurnStreamEventDeltaSchema.safeParse({ t: "delta", textDelta: "hi" }).success).toBe(true);
    expect(outputEventsMod.createVoiceAgentOutputTurnV1("turn-1").turnId).toBe("turn-1");
  }, 30_000);

  it("lazily validates VoiceAssistantActionSchema and decodeVoiceAssistantActions with exact catalog semantics", async () => {
    vi.resetModules();
    const voiceActionsMod = await import("./voice/actions.js");
    const decoded = voiceActionsMod.decodeVoiceAssistantActions([
      { t: "sendSessionMessage", args: { sessionTitle: null, message: "Continue." } },
    ], "Ok.");
    expect(decoded).toEqual({
      assistantText: "Ok.",
      actions: [{ t: "sendSessionMessage", args: { sessionTitle: null, message: "Continue." } }],
    });
    expect(voiceActionsMod.VoiceAssistantActionSchema.safeParse({
      t: "sendSessionMessage",
      args: { sessionTitle: null, message: "Continue." },
    }).success).toBe(true);
    expect(voiceActionsMod.VoiceAssistantActionSchema.safeParse({
      t: "not_a_real_voice_action",
      args: {},
    }).success).toBe(false);
  }, 60_000);

  it("imports managedDependencyV1 and automationSubjectV1 with 0 AJV and 0 managedMachineV1/deploymentBackupRestoreV1", async () => {
    vi.resetModules();
    vi.doMock("ajv", () => { throw new Error("Must not load ajv"); });
    vi.doMock("./plugins/actions/jsonSchemaValidation.js", () => { throw new Error("Must not load jsonSchemaValidation"); });
    vi.doMock("./machines/managed/managedMachineV1.js", () => { throw new Error("Must not load managedMachineV1"); });
    vi.doMock("./deployments/deploymentBackupRestoreV1.js", () => { throw new Error("Must not load deploymentBackupRestoreV1"); });

    const [managedDepMod, automationSubjectMod, addressMod] = await Promise.all([
      import("./machines/managed/managedDependencyV1.js"),
      import("./automations/automationSubjectV1.js"),
      import("./actions/operations/addressV1.js"),
    ]);

    expect(managedDepMod.ManagedResourceDispositionV1Schema.safeParse({
      managedId: "m1",
      expectedIntentRevision: 1,
      expectedAllocation: "bound",
      opaquePreset: true,
      responsibility: "manual",
    }).success).toBe(true);
    expect(automationSubjectMod.AutomationDatabaseSubjectV1Schema.safeParse({
      kind: "database",
      serverId: "srv-1",
      target: { kind: "environment", environmentId: "env-1", service: "postgres" },
    }).success).toBe(true);
    expect(addressMod.ActionOperationAddressV1ProtocolSchema.safeParse({
      serverId: "srv-1",
      machineId: "mach-1",
      operationId: "op-1",
    }).success).toBe(true);
  }, 30_000);
});
