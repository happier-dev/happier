import { describe, expect, it } from "vitest";
import { createCoderClient, coderWorkspaceName } from "./nativeClient.js";
import type { CoderResource } from "./schemas.js";

describe("W60-P4 machine-coder power() poll cost contract", () => {
  it("waits before the first buildObservation poll when POST /builds returns an in-progress build", async () => {
    const managedId = "managed-coder-p4";
    const workspaceName = coderWorkspaceName(managedId);
    const resource: CoderResource = {
      workspaceId: "ws-1", ownerId: "u-1", ownerName: "alice", workspaceName,
      organizationId: "org", templateId: "tpl", agentName: "main", managedId,
    };
    let status: "running" | "stopping" | "stopped" = "running";
    let jobStatus: "pending" | "running" | "succeeded" = "succeeded";
    const requests: Array<{ method: string; path: string }> = [];
    let waits = 0;

    const makeBuild = (id = "b-stop", transition = "stop") => ({
      id, workspace_id: resource.workspaceId, template_version_id: "ver-1",
      transition, status, job: { status: jobStatus },
      resources: [{ agents: [{ id: "a-1", name: "main", status: "connected", directory: "/home/coder" }] }],
    });
    const makeWorkspace = () => ({
      id: resource.workspaceId, owner_id: resource.ownerId, owner_name: resource.ownerName,
      organization_id: "org", template_id: "tpl", name: workspaceName, dormant_at: null,
      latest_build: makeBuild(status === "running" ? "b-start" : "b-stop", status === "running" ? "start" : "stop"),
    });

    const client = createCoderClient({
      signal: new AbortController().signal,
      observedAt: 1000,
      waitForObservation: async () => {
        waits++;
        status = "stopped";
        jobStatus = "succeeded";
      },
      request: async (path, init) => {
        const method = init?.method ?? "GET";
        requests.push({ method, path });
        if (path === "/api/v2/users/me") return Response.json({ id: "u-1", username: "alice" });
        if (method === "POST" && path === "/api/v2/workspaces/ws-1/builds") {
          status = "stopping";
          jobStatus = "running";
          return Response.json(makeBuild("b-stop", "stop"), { status: 201 });
        }
        if (path === "/api/v2/workspacebuilds/b-stop") return Response.json(makeBuild("b-stop", "stop"));
        if (path.startsWith("/api/v2/workspaces/ws-1")) return Response.json(makeWorkspace());
        throw new Error(`Unexpected: ${method} ${path}`);
      },
    });

    const res = await client.power(resource, "stop");
    expect(res).toEqual({ kind: "confirmed" });
    expect(waits).toBe(1);
    // BEFORE: 2 GET /workspacebuilds/b-stop (immediate wasted poll + post-wait poll); AFTER: 1!
    expect(requests.filter(r => r.path === "/api/v2/workspacebuilds/b-stop")).toHaveLength(1);
  });
});
