import { createHash } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_PERMISSION_RESPOND_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { ACTION_EXECUTE_TOOL_NAME } from "@happier-dev/protocol/actions/actionInvokeInput";
import { findActionSpec } from "@happier-dev/protocol/actions/actionSpecs";
import { MCP_PROTOCOL_VERSION_2025_11_25 } from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from "./remoteMcpTestWire";

// An authenticated Account has no custom tool exposure settings in these tests.
vi.mock("@/storage/db", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/storage/db")>(),
    db: { $queryRaw: async () => [{ encryptionMode: "plain", settings: null, encryptedSettings: null }] },
}));

const SKILL_URI = "skill://happier-sessions/SKILL.md";
let app: AppFastify;

beforeEach(async () => {
    const instance = Fastify({ logger: false });
    enableSchemaValidation(instance);
    app = instance.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.decorate("authenticate", async (request: FastifyRequest) => {
        Object.assign(request, { userId: "acct_skill", authTokenKind: "account", authAuthority: "present_user",
            authTokenLegacy: false, authTokenEpoch: 0 });
    });
    registerRemoteMcpRoutes(app);
    await app.ready();
});
afterEach(() => app.close());

async function call(method: string, params?: Record<string, unknown>, headers?: Record<string, string>) {
    const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", ...(headers ? { headers } : {}),
        payload: { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) } }));
    expect(response.statusCode, response.body).toBe(200);
    const envelope = readRemoteMcpTestResponse(response) as { result?: Record<string, any>; error?: unknown };
    expect(envelope.error).toBeUndefined();
    return envelope.result!;
}

describe("the Sessions Skill on the Home MCP address", () => {
    it("lets a connected assistant find, load and verify the Skill", async () => {
        expect((await call("server/discover")).capabilities).toMatchObject({
            tools: {}, resources: {}, extensions: { "io.modelcontextprotocol/skills": {} },
        });
        const { skills } = await call("skills/list");
        expect(skills).toHaveLength(1);
        expect(skills[0]).toMatchObject({ uri: SKILL_URI, frontmatter: { name: "happier-sessions" } });
        expect((await call("skills/get", { uri: SKILL_URI })).skill).toEqual(skills[0]);

        const { contents: [file] } = await call("resources/read", { uri: SKILL_URI });
        expect(skills[0].resources).toEqual([{ uri: SKILL_URI, size: Buffer.byteLength(file.text),
            digest: `sha256:${createHash("sha256").update(file.text).digest("hex")}` }]);
    });

    it("serves the Session guide rendered by the publisher", async () => {
        const publisher = new URL("../../../../../../../scripts/generateBuiltInPrompts.mjs", import.meta.url);
        const { renderSessionControlSkillFiles }: {
            renderSessionControlSkillFiles: () => Promise<ReadonlyArray<{ path: string; content: string }>>;
        } = await import(publisher.href);
        const files = await renderSessionControlSkillFiles();
        const generated = files.find((file) => file.path === "apps/server/sources/app/api/routes/mcp/remoteMcpSessionsSkill.ts");
        const serialized = generated?.content.match(/^export const REMOTE_MCP_SESSIONS_SKILL_MARKDOWN: string = (.+);$/mu)?.[1];
        expect(serialized).toBeDefined();

        const { contents: [file] } = await call("resources/read", { uri: SKILL_URI });
        expect(file.text).toBe(JSON.parse(serialized!));
    });

    it("names only tools and Actions that this address offers", async () => {
        const { contents: [file] } = await call("resources/read", { uri: SKILL_URI });
        const named = [...file.text.matchAll(/`([a-z]+(?:[._][a-z]+)+)`/gu)].map((match: RegExpMatchArray) => match[1]!);
        const permissionInstruction = file.text.split("\n").find((line: string) =>
            line.includes(`\`${SESSION_PERMISSION_RESPOND_ACTION_ID_V1}\``));
        expect(permissionInstruction).toContain(`\`${ACTION_EXECUTE_TOOL_NAME}\``);
        const actions = named.filter((name) => name.includes("."));
        expect(actions.length).toBeGreaterThan(8);
        const tools = new Set(named.filter((name) => /^(?:action|session)_/u.test(name) && name !== "action_outcome_unknown"));
        for (const action of actions) {
            const tool = findActionSpec(action)?.bindings?.mcpToolName;
            if (tool) {
                const { tools: discovered } = await call("tools/list", { query: tool });
                if (discovered.some((entry: { name: string }) => entry.name === tool)) continue;
            }

            // Malformed operands reach the Action's own validator without executing it.
            tools.add(ACTION_EXECUTE_TOOL_NAME);
            const result = await call("tools/call", {
                name: ACTION_EXECUTE_TOOL_NAME,
                arguments: { actionId: action, input: false },
            });
            expect(result.isError, action).toBe(true);
            expect(JSON.parse(result.content[0].text), action).toMatchObject({ errorCode: "invalid_parameters" });
        }
        for (const tool of tools) {
            const { tools: discovered } = await call("tools/list", { query: tool });
            expect(discovered, tool).toContainEqual(expect.objectContaining({ name: tool }));
        }
    });

    it("keeps answering clients of the earlier protocol version", async () => {
        const headers = { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 };
        const initialized = await call("initialize", { protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
            clientInfo: { name: "earlier", version: "1" }, capabilities: {} }, headers);
        expect(initialized.capabilities.tools).toBeDefined();
        expect((await call("tools/list", { limit: 1 }, headers)).tools).toHaveLength(1);
    });
});
