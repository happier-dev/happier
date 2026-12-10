import { describe, expect, it, vi } from "vitest";
import { ActionIdSchema } from "@happier-dev/protocol/actions/actionIds";
import { PublicActionIdSchema, SignedRootActionIdSchema } from "@happier-dev/protocol/actions/actionSpecs";

vi.mock("@/app/auth/externalActionExecutionAuthorization", () => ({
  isOriginalAccountExecutionAction: vi.fn(() => true),
  isOriginalTerminalExecutionAction: vi.fn(() => true),
  readExternalActionSessionProposalSurface: vi.fn(() => undefined),
}));

import { readExternalActionRequestPrincipal } from "./requestPrincipal";

describe("W79 readExternalActionRequestPrincipal cost contract", () => {
  it("resolves account and api_token principals without running Zod safeParse per request", () => {
    const signedSpy = vi.spyOn(SignedRootActionIdSchema, "safeParse");
    const actionSpy = vi.spyOn(ActionIdSchema, "safeParse");
    const publicSpy = vi.spyOn(PublicActionIdSchema, "safeParse");

    const accountReq = {
      userId: "user_1",
      authTokenKind: "account",
      authTokenLegacy: false,
      authTokenEpoch: 1,
      authAuthority: "present_user",
    } as any;
    const accountPrincipal = readExternalActionRequestPrincipal(accountReq, "session.message.send");
    expect(accountPrincipal).not.toBeNull();
    expect(accountPrincipal).not.toBe("present_user_required");

    const apiReq = {
      userId: "user_1",
      authTokenKind: "api_token",
      authAuthority: "account_automation",
      apiTokenPrincipal: {
        accountId: "user_1",
        principalId: "prin_1",
        credentialId: "cred_1",
        grant: { v: 1, scopes: ["actions"] },
        authority: "account_automation",
      },
    } as any;
    const apiPrincipal = readExternalActionRequestPrincipal(apiReq, "session.message.send");
    expect(apiPrincipal).not.toBeNull();

    expect(signedSpy.mock.calls.length).toBe(0);
    expect(actionSpy.mock.calls.length).toBe(0);
    expect(publicSpy.mock.calls.length).toBe(0);

    signedSpy.mockRestore();
    actionSpy.mockRestore();
    publicSpy.mockRestore();
  });
});
