import { describe, expect, it } from "vitest";
import {
  HappierStructuredInputV1Schema,
  accountSettingsParse,
  buildComposerReferenceMentionPayloadV1,
} from "@happier-dev/protocol";
import { NotificationChannelRecordV1Schema } from "@happier-dev/protocol/account/settings/notificationChannelRecordV1";
import {
  buildProviderAccountUsageRecordId,
  ProviderAccountUsageSnapshotV1Schema,
} from "@happier-dev/protocol/connect/account-usage-primitives";
import { ExecutionRunConnectedServicesLaunchV1Schema } from "@happier-dev/protocol/daemon/executionRuns";
import { resolveStructuredInputProviderDispatchContext } from "@/agent/runtime/turns/resolveStructuredInputProviderContext";
import { createMemoryExternalTranscriptReader } from "@/daemon/memory/externalTranscriptSources";
import { runConnectedServiceRefreshTick } from "@/daemon/connectedServices/refresh/tick";
import { admitTeamDirectActionMaterialOrigins } from "@/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission";
import { rehydrateLiveExecutionRunTargets } from "@/daemon/connectedServices/runs/rehydrateExecutionRunTargets";
import { applyConnectedServiceAuthGroupGenerationToSessions } from "@/daemon/connectedServices/sessionAuthSwitch/applyAuthGroupGenerationToSessions";
import { buildConnectedServiceAuthGroupCommittedGenerationFact } from "@/daemon/connectedServices/sessionAuthSwitch/connectedServiceAuthSwitchOutcome";
import { dispatchConnectedServiceQuotaLifecycleNotificationAsync } from "@/daemon/connectedServices/notifications/dispatchConnectedServiceQuotaLifecycleNotification";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("W85 daemon, providers, and session runtime parallelism cost contracts", () => {
  it("T2: resolves composer references and attachment groups concurrently while preserving order", async () => {
    let activeRef = 0;
    let peakRef = 0;
    let activeAtt = 0;
    let peakAtt = 0;

    const mentions = Array.from({ length: 5 }, (_, i) => ({
      ...buildComposerReferenceMentionPayloadV1({
        reference: { pluginId: `happier.ref.${i}`, localId: "item" },
        candidate: { id: `cand-${i}`, label: `Cand ${i}` },
      }),
      token: `@ref-${i}`,
      start: i * 8,
      end: i * 8 + 6,
    }));

    const attachments = Array.from({ length: 4 }, (_, i) => ({
      v: 1 as const,
      instanceId: `inst-${i}`,
      attachment: { pluginId: `happier.att.${i}`, localId: "picker" },
      key: `key-${i}`,
      value: { id: i },
      presentation: { label: `Att ${i}`, typeLabel: "Item" },
    }));

    const controller = new AbortController();
    const res = await resolveStructuredInputProviderDispatchContext({
      structuredInput: HappierStructuredInputV1Schema.parse({
        v: 1,
        mentions,
        composerAttachments: attachments,
      }),
      composerReferences: {
        signal: controller.signal,
        resolve: async ({ candidateId }) => {
          activeRef += 1;
          peakRef = Math.max(peakRef, activeRef);
          try {
            await sleep(20);
            return { id: candidateId, label: `Label ${candidateId}`, context: `Ctx ${candidateId}` };
          } finally {
            activeRef -= 1;
          }
        },
      },
      composerAttachments: {
        scope: { kind: "session", sessionId: "sess-1" },
        localId: "msg-1",
        signal: controller.signal,
        resolve: async ({ request }) => {
          activeAtt += 1;
          peakAtt = Math.max(peakAtt, activeAtt);
          try {
            await sleep(20);
            return {
              attachments: request.attachments.map((a) => ({
                instanceId: a.instanceId,
                status: "ready" as const,
                data: { resolved: a.key },
              })),
            };
          } finally {
            activeAtt -= 1;
          }
        },
      },
    });

    expect((res.promptContext.references.composerReferences ?? []).map((e) => e.candidateId)).toEqual([
      "cand-0", "cand-1", "cand-2", "cand-3", "cand-4",
    ]);
    expect((res.promptContext.references.composerAttachments ?? []).map((e) => e.attachment.instanceId)).toEqual([
      "inst-0", "inst-1", "inst-2", "inst-3",
    ]);
    expect(peakRef).toBeGreaterThanOrEqual(4);
    expect(peakAtt).toBeGreaterThanOrEqual(4);
  });

  it("T3a: inventories external transcript sources and resolves link identities concurrently", async () => {
    let activeList = 0;
    let peakList = 0;
    let activeId = 0;
    let peakId = 0;

    const readerByAgent = new Map<string, any>();
    const descriptors = Array.from({ length: 4 }, (_, s) => {
      const agentId = `agent-${s}`;
      readerByAgent.set(agentId, {
        listCandidates: async () => {
          activeList += 1;
          peakList = Math.max(peakList, activeList);
          try {
            await sleep(20);
            return {
              ok: true as const,
              value: {
                candidates: Array.from({ length: 4 }, (_, c) => ({
                  remoteSessionId: `s${s}-c${c}`,
                  updatedAtMs: Date.now(),
                })),
              },
            };
          } finally {
            activeList -= 1;
          }
        },
        resolveLinkIdentity: async ({ remoteSessionId }: { remoteSessionId: string }) => {
          activeId += 1;
          peakId = Math.max(peakId, activeId);
          try {
            await sleep(15);
            return {
              ok: true as const,
              value: { remoteSessionId, source: { kind: "test", remoteSessionId } },
            };
          } finally {
            activeId -= 1;
          }
        },
      });
      return {
        agentId,
        sourceKey: `src-${s}`,
        source: { kind: "test", s },
        occurrenceId: `occ-${s}`,
      };
    });

    const controller = new AbortController();
    const sources = createMemoryExternalTranscriptReader({
      resolveReader: async (agentId) => readerByAgent.get(agentId) ?? null,
      onChange: () => {},
    });

    await sources.refresh(
      { sources: descriptors as any, configuredSourceKeys: [], changes: [] },
      {
        enabled: true,
        conversationSearch: {
          indexExternal: {
            enabled: true,
            agents: descriptors.map((d) => d.agentId),
            historyDays: 30,
          },
        },
      } as any,
      controller.signal,
    );

    await sources.inventory(controller.signal);
    expect(peakList).toBeGreaterThanOrEqual(4);
    expect(peakId).toBeGreaterThanOrEqual(8);
  });

  it("T5: runs connected-service binding refreshes concurrently in runConnectedServiceRefreshTick", async () => {
    let active = 0;
    let peak = 0;
    const targets = Array.from({ length: 5 }, (_, idx) => ({
      serviceId: "openai-codex" as const,
      profileId: `prof-${idx}`,
    }));

    await runConnectedServiceRefreshTick({
      now: () => 10_000,
      refreshWindowMs: 1_000,
      runtimeRegistry: { listRefreshTargets: () => [{} as any] },
      credentialHealthReprobeState: new Map(),
      scheduledHealthProbeAtByKey: new Map(),
      resolveBoundProfiles: () => targets,
      resolveOperationTransport: () => null,
      isOperationAvailable: () => true,
      maybeRefreshBinding: async () => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          await sleep(20);
          return { diagnostic: { expiresAt: 50_000 } } as any;
        } finally {
          active -= 1;
        }
      },
      prepareScheduledQualifiedHealth: () => ({ due: false, nextDeadline: () => null, settle: async () => {} }),
    });

    expect(peak).toBeGreaterThanOrEqual(4);
  });

  it("T6a: opens multiple team direct material origins concurrently in admitTeamDirectActionMaterialOrigins", async () => {
    let active = 0;
    let peak = 0;
    const origins = Array.from({ length: 5 }, (_, i) => ({
      resourceId: `res-${i}`,
      teamId: `team-${i}`,
      purpose: { consumer: { pluginId: "happier.test", localId: "act" }, purpose: `p-${i}` },
      disclosedMember: { service: { pluginId: "happier.svc", localId: "svc" }, accountId: `acc-${i}` },
    })) as any;

    const admitted = await admitTeamDirectActionMaterialOrigins({
      subject: { kind: "action_operation", operationId: "op-1", actionId: "act-1", pluginVersion: "1.0.0" } as any,
      origins,
      signal: new AbortController().signal,
      openTeamDirect: async (req: any) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          await sleep(20);
          return { ok: true as const, material: { resourceId: req.resourceId } } as any;
        } finally {
          active -= 1;
        }
      },
    });

    expect(admitted.map((o) => o.resourceId)).toEqual(["res-0", "res-1", "res-2", "res-3", "res-4"]);
    expect(peak).toBeGreaterThanOrEqual(4);
  });

  it("T7a: rehydrates terminal cleanup and live execution run markers concurrently", async () => {
    let activeCleanup = 0;
    let peakCleanup = 0;
    let activeLive = 0;
    let peakLive = 0;

    const terminalMarkers = Array.from({ length: 4 }, (_, i) => ({
      runId: `term-${i}`,
      pid: 1000 + i,
      happySessionId: `sess-t-${i}`,
      status: "completed" as const,
      finishedAtMs: 1000,
      executionRunConnectedServicesCleanupReceiptV1: { v: 1, root: `/tmp/t-${i}` },
    })) as any[];

    const liveMarkers = Array.from({ length: 4 }, (_, i) => ({
      runId: `live-${i}`,
      pid: 2000 + i,
      happySessionId: `sess-l-${i}`,
      status: "running" as const,
      executionRunConnectedServicesLaunchV1: ExecutionRunConnectedServicesLaunchV1Schema.parse({
        v: 1,
        activationId: `11111111-1111-4111-8111-11111111111${i}`,
        runKey: `live-${i}`,
        agentId: "codex",
        materializationKey: `live-${i}`,
        connectedServicesBindings: {
          v: 2,
          bindingsByServiceId: {
            "happier.agent.codex/openai-codex": { source: "connected", selection: "profile", profileId: "team" },
          },
        },
        connectedServiceSelectionsEnv: {
          HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
            kind: "profile",
            serviceId: "happier.agent.codex/openai-codex",
            profileId: "team",
          }]),
        },
        sessionDirectory: "/workspace",
        materializedRoot: `/managed/materialized/live-${i}/codex`,
      }),
    })) as any[];

    const res = await rehydrateLiveExecutionRunTargets({
      markers: [...terminalMarkers, ...liveMarkers],
      cleanupTerminal: async () => {
        activeCleanup += 1;
        peakCleanup = Math.max(peakCleanup, activeCleanup);
        try {
          await sleep(20);
          return true;
        } finally {
          activeCleanup -= 1;
        }
      },
      clearTerminalCleanupReceipt: async () => {},
      proveRunnerLive: async () => {
        activeLive += 1;
        peakLive = Math.max(peakLive, activeLive);
        try {
          await sleep(20);
          return true;
        } finally {
          activeLive -= 1;
        }
      },
      adopt: async () => true,
    });

    expect(res.inactiveRunIds).toEqual(["term-0", "term-1", "term-2", "term-3"]);
    expect(res.registeredRunIds).toEqual(["live-0", "live-1", "live-2", "live-3"]);
    expect(peakCleanup).toBeGreaterThanOrEqual(3);
    expect(peakLive).toBeGreaterThanOrEqual(3);
  });

  it("T7b: clears adopted generation for shared-owner sibling sessions concurrently", async () => {
    let activeSiblingClears = 0;
    let peakSiblingClears = 0;
    const committedGeneration = buildConnectedServiceAuthGroupCommittedGenerationFact({
      decisionId: "dec-w85",
      provenance: "manual",
      decisionCommittedTarget: {
        serviceId: "happier.agent.codex/openai-codex",
        groupId: "team",
        profileId: "next",
        generation: 7,
        credentialRevision: "csr_aaaaaaaaaaaaaaaaaaaaaa",
      },
    });
    const adopted = {
      ...committedGeneration.decisionCommittedTarget,
      proof: {
        status: "verified" as const,
        source: "test",
        credentialRevision: committedGeneration.decisionCommittedTarget.credentialRevision,
      },
    };

    const targets = Array.from({ length: 6 }, (_, i) => ({
      sessionId: `sess-${i}`,
      fromProfileId: "old",
      applicationScope: "shared_group_auth_surface" as const,
      applicationOwnerId: "shared-owner-1",
    }));

    const result = await applyConnectedServiceAuthGroupGenerationToSessions({
      committedGeneration,
      switchReason: "manual",
      executionAuthority: "fresh_user_action",
      targets,
      applyCommittedGeneration: async () => ({ reconciliationDisposition: "converged", errorCode: null, providerAdoptedTarget: adopted }),
      applySharedGenerationApplication: async () => ({ reconciliationDisposition: "converged", errorCode: null, providerAdoptedTarget: adopted }),
      verifySharedGenerationApplication: async () => adopted,
      clearAdoptedGeneration: async ({ sessionId }) => {
        if (sessionId !== "sess-0") {
          activeSiblingClears += 1;
          peakSiblingClears = Math.max(peakSiblingClears, activeSiblingClears);
        }
        try {
          await sleep(20);
        } finally {
          if (sessionId !== "sess-0") activeSiblingClears -= 1;
        }
      },
    });

    expect(result.ok).toBe(true);
    expect(result.appliedSessionCount).toBe(6);
    expect(peakSiblingClears).toBeGreaterThanOrEqual(4);
  });

  it("T7c: dispatches multiple observed quota lifecycle notifications concurrently", async () => {
    let activePush = 0;
    let peakPush = 0;
    const recordKey = { providerId: "test", accountSubjectId: "acc", subjectKind: "account" as const, quotaScope: "account" as const };
    const makeSnap = (observedAtMs: number, used: number) =>
      ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey),
        recordKey,
        providerId: "test",
        accountSubject: { kind: "providerSubject", id: "acc" },
        observedAtMs,
        fetchedAtMs: observedAtMs,
        staleAfterMs: 10_000,
        source: "providerHttp",
        confidence: "confirmed",
        meters: Array.from({ length: 4 }, (_, i) => ({
          meterId: `meter-${i}`,
          label: `Meter ${i}`,
          used,
          limit: 100,
          unit: "count",
          utilizationPct: used,
          resetsAt: 1000,
          resetAtMs: 1000,
          windowDurationMs: 1000,
          status: "ok",
          confidence: "exact",
        })),
      });

    await dispatchConnectedServiceQuotaLifecycleNotificationAsync({
      settings: accountSettingsParse({
        usageQuotaNotificationsV1: { depletion: true, almostOutRemainingFraction: 0.1, endingBeforeMs: 500 },
        attentionDeliveryPolicyV1: {
          channels: {
            expo_push: {
              enabled: true,
              previewBehavior: "include_preview",
              events: {
                connected_service_quota_blocked: { enabled: true },
                connected_service_quota_recovered: { enabled: true },
              },
            },
          },
        },
      }),
      notificationChannelCatalog: {
        status: "ready",
        revision: 1,
        diagnostics: [],
        channels: [NotificationChannelRecordV1Schema.parse({
          v: 1, id: "push", kind: "expo_push", enabled: true, topics: { connectedServiceUsage: true },
        })],
      },
      pluginNotifications: null,
      expoPushSender: {
        sendToAllDevicesAsync: async () => {
          activePush += 1;
          peakPush = Math.max(peakPush, activePush);
          try {
            await sleep(20);
            return true;
          } finally {
            activePush -= 1;
          }
        },
      } as any,
      nowMs: () => 600,
      dedupeWindowMs: 0,
      transition: {
        phase: "observed",
        serviceId: "happier.agent.codex/openai-codex",
        profileId: "prof-1",
        previous: makeSnap(100, 10),
        snapshot: makeSnap(600, 95),
      } as any,
    });

    expect(peakPush).toBeGreaterThanOrEqual(3);
  });
});
