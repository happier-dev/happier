import { describe, expect, it, vi } from "vitest";
import {
  decodeExternalActionResolvedTargetV1,
  encodeExternalActionResolvedTargetV1,
  isExternalActionAuthorizationBoundToEnvelope,
  computeExternalActionRequestEnvelopeDigestV1,
} from "./externalActionExecutionAuthorization.js";
import {
  prepareExternalActionResponseV2,
  openExternalActionResponseV2,
  sealExternalActionRequestV2,
} from "./externalActionEncryption.js";
import { StrictJsonValueSchema } from "../json/strictJsonValue.js";

describe("W79 external action wire cost contracts", () => {
  it("reuses hoisted TextEncoder/TextDecoder in encode/decodeExternalActionResolvedTargetV1", () => {
    const target = { kind: "machine" as const, machineId: "mach_1" };
    const encoded = encodeExternalActionResolvedTargetV1(target);
    expect(decodeExternalActionResolvedTargetV1(encoded)).toEqual(target);

    const encSpy = vi.spyOn(globalThis, "TextEncoder");
    const decSpy = vi.spyOn(globalThis, "TextDecoder");
    try {
      for (let i = 0; i < 4; i += 1) {
        const e = encodeExternalActionResolvedTargetV1(target);
        expect(decodeExternalActionResolvedTargetV1(e)).toEqual(target);
      }
      expect(encSpy).toHaveBeenCalledTimes(0);
      expect(decSpy).toHaveBeenCalledTimes(0);
    } finally {
      encSpy.mockRestore();
      decSpy.mockRestore();
    }
  });

  it("isExternalActionAuthorizationBoundToEnvelope compares targets directly without allocating TextEncoder", () => {
    const target = { kind: "session" as const, sessionId: "sess_1" };
    const envelope = { v: 1 as const, requestId: "req_1", target, input: { message: "hi" } };
    const binding: any = {
      actionId: "session.message.send",
      machineId: "mach_1",
      requestId: "req_1",
      target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    };
    expect(isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: "session.message.send", machineId: "mach_1", envelope })).toBe(true);

    const encSpy = vi.spyOn(globalThis, "TextEncoder");
    try {
      expect(isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: "session.message.send", machineId: "mach_1", envelope })).toBe(true);
      expect(encSpy).toHaveBeenCalledTimes(0);
    } finally {
      encSpy.mockRestore();
    }
  });

  it("prepareExternalActionResponseV2 avoids full-body TextEncoder.encode and openExternalActionResponseV2 avoids double strict-JSON validation", () => {
    const material = { type: "dataKey" as const, machineKey: new Uint8Array(32).fill(7) };
    const randomBytes = (n: number) => new Uint8Array(n).fill(3);
    const binding: any = {
      serverIdentityId: "srv_test_1",
      accountId: "acc_1",
      credentialId: "00000000-0000-4000-8000-000000000001",
      actionId: "session.message.send",
      requestId: "req_v2_1",
      target: { kind: "machine" as const, machineId: "mach_1" },
    };
    const req = sealExternalActionRequestV2({
      material,
      writePolicy: "invocation",
      randomBytes,
      binding,
      input: { message: "hello" },
      projectMachineRuntimeDemand: () => undefined,
    });

    const encProtoSpy = vi.spyOn(TextEncoder.prototype, "encode");
    const prepared = prepareExternalActionResponseV2({
      material,
      randomBytes,
      binding,
      request: req,
      executedMachineId: "mach_1",
      execution: { ok: true, result: { ok: true, items: Array.from({ length: 20 }, (_, i) => ({ id: `id_${i}`, text: "payload" })) } },
    });
    const encodedFullBody = encProtoSpy.mock.calls.some(([s]) => typeof s === "string" && s === prepared.body);
    encProtoSpy.mockRestore();
    expect(encodedFullBody).toBe(false);

    const strictSpy = vi.spyOn(StrictJsonValueSchema, "safeParse");
    const opened = openExternalActionResponseV2({
      envelope: prepared.response,
      binding,
      request: req,
      material,
    });
    const strictCalls = strictSpy.mock.calls.length;
    strictSpy.mockRestore();
    expect(opened).toMatchObject({ ok: true });
    expect(strictCalls).toBe(1);
  });
});
