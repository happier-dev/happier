import { describe, expect, it, vi } from "vitest";
import type { HttpRequest, HttpResponse } from "@happier-dev/plugin-sdk/http";
import { DOCKER_ACCOUNT_SERVICE } from "../machine/dockerAccount.js";
import { sandboxFixture, endpointCredentialFixture } from "./fixtures.js";
import { createCloudClient, type CloudContext } from "./nativeClient.js";

const resource = { sandboxName: sandboxFixture.name };
const launch = { imageRef: "ubuntu:24.04", cpus: 2, memoryMib: 4096, timeoutSeconds: 3600 };
const json = (value: unknown, status = 200) => ({
  status,
  body: new TextEncoder().encode(JSON.stringify(value)),
  headers: { "content-type": "application/json" },
});

function createFixture(options: { rejectEndpointOnce?: boolean } = {}) {
  const requests: HttpRequest[] = [];
  let rejectEndpoint = options.rejectEndpointOnce ?? false;
  const http = vi.fn(async (request: HttpRequest): Promise<HttpResponse> => {
    requests.push(request);
    const url = new URL(request.url);
    if (url.hostname === "hub.docker.com") return { ...json({ access_token: "mgmt-token" }), finalUrl: request.url };
    if (url.pathname.endsWith("/endpoint-credentials")) {
      return {
        ...json({
          ...endpointCredentialFixture,
          token: "scoped-token",
          permissions: JSON.parse(new TextDecoder().decode(request.body)).permissions,
          expireTime: new Date(Date.now() + 60_000).toISOString(),
        }),
        finalUrl: request.url,
      };
    }
    if (url.hostname === "sandbox.invalid") {
      if (rejectEndpoint) { rejectEndpoint = false; return { ...json({ code: "unauthenticated" }, 401), finalUrl: request.url }; }
      if (url.pathname.endsWith("/files/content")) return { status: 204, headers: {}, body: new Uint8Array(), finalUrl: request.url };
      return { ...json({ exitCode: 0, stdout: Buffer.from("ok\n").toString("base64"), stderr: "", incomplete: false }), finalUrl: request.url };
    }
    if (url.pathname.endsWith("/sandboxes") && request.method === "POST") {
      return { ...json({ ...sandboxFixture, core: { ...sandboxFixture.core, status: "running" } }, 201), finalUrl: request.url };
    }
    return { ...json({ ...sandboxFixture, core: { ...sandboxFixture.core, status: "running" } }), finalUrl: request.url };
  });
  const services = {
    http: { request: http },
    connectedAccounts: {
      getBinding: async () => ({ account: { service: DOCKER_ACCOUNT_SERVICE, accountId: "acc-1" } }),
      materialize: async () => ({ kind: "environment", env: { DOCKER_ID: "u", DOCKER_PAT: "p" } }),
    },
  } as unknown as CloudContext["services"];
  return { requests, client: createCloudClient({ signal: new AbortController().signal, invokedAtMs: 0, services }) };
}

describe("W60-P4 Docker Cloud endpoint metadata caching cost contract", () => {
  it("reuses validated endpoint metadata from acquire() across exec() and putFile() with 0 redundant GET /sandboxes/{id} RTTs", async () => {
    const h = createFixture();
    const acquired = await h.client.acquire(launch, "managed-1");
    expect(acquired).toMatchObject({ kind: "bound" });
    await h.client.exec({ resource, argv: ["true"] });
    await h.client.putFile(resource, "/tmp/a", new Uint8Array([1, 2, 3]), 0o600);
    const sandboxGets = h.requests.filter(r => r.method === "GET" && new URL(r.url).pathname.endsWith("/v1/" + resource.sandboxName));
    expect(sandboxGets).toHaveLength(0);
  });

  it("reuses validated endpoint metadata from inspect() and evicts on 401 refresh", async () => {
    const h = createFixture({ rejectEndpointOnce: true });
    await h.client.inspect(resource);
    await h.client.exec({ resource, argv: ["true"] });
    // 1 GET from inspect() + 1 GET after 401 eviction = 2 total (not 3).
    const sandboxGets = h.requests.filter(r => r.method === "GET" && new URL(r.url).pathname.endsWith("/v1/" + resource.sandboxName));
    expect(sandboxGets).toHaveLength(2);
  });
});
