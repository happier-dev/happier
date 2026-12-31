import axios from "axios";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';

import { createAccountServerPatIntrospector } from "./accountServerPatIntrospector";

const PAT = `hap_v1_2c67deea-5ae7-4706-9ad6-b5b992df1cba_${"A".repeat(43)}`;
const CREDENTIAL_ID = "2c67deea-5ae7-4706-9ad6-b5b992df1cba";
const SERVER_BASE_URL = "https://account.example.test/";

describe("createAccountServerPatIntrospector", () => {
    const post = vi.spyOn(axios, "post");

    beforeEach(() => {
        post.mockReset();
        post.mockImplementation(() => { throw new Error("Unconfigured PAT transport fixture"); });
    });

    afterAll(() => post.mockRestore());

    it("rejects malformed PATs locally instead of presenting introspection as unavailable", async () => {
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });

        await expect(introspect(`hap_v1_${"x".repeat(2_000)}`)).resolves.toEqual({ ok: false, code: "invalid_token" });
        expect(post).not.toHaveBeenCalled();
    });

    it("uses the daemon's existing Account connection to request only the minimal verified PAT principal", async () => {
        let serverBaseUrl = SERVER_BASE_URL;
        post.mockResolvedValue({
            status: 200,
            data: {
                accountId: "account-a",
                principalId: "account-a",
                credentialId: CREDENTIAL_ID,
                expiresAt: "2030-08-22T12:01:00.000Z",
                authority: "account_automation",
                grant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'] },
                parentTokenId: null,
                embedConfig: null,
            },
        });
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token",
            get serverBaseUrl() { return serverBaseUrl; } });

        await expect(introspect(PAT)).resolves.toEqual({
            ok: true,
            accountId: "account-a",
            principalId: "account-a",
            credentialId: CREDENTIAL_ID,
            expiresAt: new Date("2030-08-22T12:01:00.000Z"),
            parentTokenId: null,
            authority: "account_automation",
            grant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['default'] },
        });

        expect(post).toHaveBeenCalledWith(
            "https://account.example.test/v1/auth/api-tokens/introspect",
            { token: PAT },
            expect.objectContaining({
                headers: {
                    Authorization: "Bearer daemon-connection-token",
                    "Content-Type": "application/json",
                },
                timeout: 15_000,
                validateStatus: expect.any(Function),
            }),
        );
        expect(String(post.mock.calls[0]?.[0])).not.toContain(PAT);
        serverBaseUrl = 'http://127.0.0.1:43361';
        await expect(introspect(PAT)).resolves.toMatchObject({ ok: true, accountId: 'account-a' });
        expect(post.mock.calls.at(-1)?.[0]).toBe(`${serverBaseUrl}/v1/auth/api-tokens/introspect`);
    });

    it("accepts invalid_token only from the strict authenticated-subject failure envelope", async () => {
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });
        post.mockResolvedValueOnce({ status: 401, data: { error: "invalid_token" } });
        post.mockResolvedValueOnce({ status: 401, data: { error: "authentication_failed" } });
        post.mockResolvedValueOnce({ status: 401, data: { error: "invalid_token", detail: "connection rejected" } });

        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "invalid_token" });
        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
    });

    it("treats unavailable or malformed server responses as auth_unavailable", async () => {
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });
        post.mockResolvedValueOnce({ status: 503, data: { error: "upstream_error" } });
        post.mockResolvedValueOnce({ status: 200, data: { accountId: "missing-required-fields" } });
        post.mockResolvedValueOnce({
            status: 200,
            data: {
                accountId: "account-a",
                principalId: "different-account",
                credentialId: CREDENTIAL_ID,
                expiresAt: null,
                authority: "account_automation",
            },
        });

        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
    });

    it("degrades safely when a supported older Account server does not yet expose introspection", async () => {
        post.mockResolvedValue({ status: 404, data: { error: "not_found" } });
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });

        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
    });

    it("maps a connection timeout to auth_unavailable", async () => {
        post.mockRejectedValue(new Error("timeout"));
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });

        await expect(introspect(PAT)).resolves.toEqual({ ok: false, code: "auth_unavailable" });
    });

    it("preserves a caller cancellation instead of presenting it as an authentication failure", async () => {
        const controller = new AbortController();
        const cancelled = new DOMException("Stopped", "AbortError");
        post.mockImplementation(async () => {
            controller.abort(cancelled);
            throw cancelled;
        });
        const introspect = createAccountServerPatIntrospector({ daemonConnectionToken: "daemon-connection-token", serverBaseUrl: SERVER_BASE_URL });

        await expect(introspect(PAT, controller.signal)).rejects.toBe(cancelled);
    });
});
