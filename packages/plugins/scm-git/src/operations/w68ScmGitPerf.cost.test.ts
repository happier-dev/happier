import { afterEach, describe, expect, it, vi } from "vitest";
import {
  runWithBackendRuntimeServices,
  type BackendCommandRunInput,
  type BackendCommandRunResult,
  type BackendRuntimeServices,
} from "@happier-dev/plugin-sdk/scm/backend";
import { readPullRequestTemplate } from "./pullRequestTemplate.js";
import { getGitWorktreesEnrichment } from "../repository.js";
import { gitBlameFile } from "./readOperations.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ok = (stdout = ""): BackendCommandRunResult => ({
  success: true,
  exitCode: 0,
  stdout,
  stderr: "",
});

describe("W68-PLUGINS-CHAN-P7 scm-git performance cost contracts", () => {
  it("readPullRequestTemplate overlaps .github and docs ls-tree probes", async () => {
    const baseOid = "a".repeat(40);
    const githubOid = "b".repeat(40);
    const docsOid = "c".repeat(40);
    const blobOid = "d".repeat(40);
    let inFlight = 0;
    let maxInFlight = 0;

    const services: BackendRuntimeServices = {
      runCommand: async (input: BackendCommandRunInput): Promise<BackendCommandRunResult> => {
        if (input.args[0] === "rev-parse") return ok(`${baseOid}\n`);
        if (input.args[0] === "ls-tree" && input.args[2] === baseOid) {
          return ok(`040000 tree ${githubOid}\t.github\x00040000 tree ${docsOid}\tdocs\x00`);
        }
        if (input.args[0] === "ls-tree" && (input.args[2] === githubOid || input.args[2] === docsOid)) {
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          await new Promise((resolve) => setTimeout(resolve, 15));
          inFlight -= 1;
          if (input.args[2] === githubOid) {
            return ok(`100644 blob ${blobOid}\tPULL_REQUEST_TEMPLATE.md\x00`);
          }
          return ok("");
        }
        if (input.args[0] === "cat-file") return ok("## Summary\n");
        return ok("");
      },
    };

    const result = await runWithBackendRuntimeServices(services, () =>
      readPullRequestTemplate({ cwd: "/repo", base: "main", providerKind: "github" }),
    );

    expect(result).toEqual({ kind: "ready", body: "## Summary\n" });
    // On HEAD: .github and docs ls-tree run serially (maxInFlight === 1).
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });

  it("getGitWorktreesEnrichment reuses resolved repoRoot identity and worktree list instead of re-spawning per worktree", async () => {
    const repoRoot = "/repo";
    const linked = Array.from({ length: 6 }, (_, i) => `/repo-wt-${i}`);
    const allPaths = [repoRoot, ...linked];
    const worktreePorcelain = [
      `worktree ${repoRoot}\x00HEAD ${"1".repeat(40)}\x00branch refs/heads/main\x00\x00`,
      ...linked.map((wt, i) => `worktree ${wt}\x00HEAD ${"2".repeat(40)}\x00branch refs/heads/feat-${i}\x00\x00`),
    ].join("");

    let repoRootRevParseCount = 0;
    let worktreeListCount = 0;

    const services: BackendRuntimeServices = {
      repositoryFileSystem: {
        lstat: async (p: string) => ({
          isFile: () => p.endsWith("/.git"),
          isDirectory: () => !p.endsWith("/.git"),
          isSymbolicLink: () => false,
          size: 32,
        }),
        realpath: async (p: string) => p,
        readFile: async (p: string) => {
          if (p.endsWith("/.git") && p !== `${repoRoot}/.git`) {
            const idx = linked.findIndex((wt) => p === `${wt}/.git`);
            return Buffer.from(`gitdir: ${repoRoot}/.git/worktrees/wt-${idx}\n`);
          }
          throw Object.assign(new Error("EISDIR"), { code: "EISDIR" });
        },
        writeFile: async () => {},
        mkdir: async () => undefined,
        readdir: async () => [],
        unlink: async () => {},
        rm: async () => {},
        rename: async () => {},
      } as unknown as NonNullable<BackendRuntimeServices["repositoryFileSystem"]>,
      runCommand: async (input: BackendCommandRunInput): Promise<BackendCommandRunResult> => {
        if (input.args[0] === "worktree" && input.args[1] === "list") {
          worktreeListCount += 1;
          return ok(worktreePorcelain);
        }
        if (input.args[0] === "rev-parse" && input.args.includes("--git-common-dir")) {
          if (input.cwd === repoRoot) {
            repoRootRevParseCount += 1;
            return ok(`${repoRoot}/.git\x00${repoRoot}/.git\x00${repoRoot}\x00`);
          }
          const idx = linked.indexOf(input.cwd);
          return ok(`${repoRoot}/.git/worktrees/wt-${idx}\x00${repoRoot}/.git\x00${input.cwd}\x00`);
        }
        return ok("");
      },
    };

    const response = await runWithBackendRuntimeServices(services, () =>
      getGitWorktreesEnrichment({
        context: {
          cwd: repoRoot,
          projectKey: "proj",
          detection: { isRepo: true, rootPath: repoRoot, mode: ".git" },
        },
        request: { worktreePaths: allPaths },
      }),
    );

    expect(response.success).toBe(true);
    // On HEAD: inspectGitCheckoutIdentity({ cwd: repoRoot }) runs 1 + 7 = 8 times!
    expect(repoRootRevParseCount).toBeLessThanOrEqual(2);
    expect(worktreeListCount).toBeLessThanOrEqual(2);
  });

  it("gitBlameFile reuses module-level TextDecoder across calls", async () => {
    const OrigDecoder = globalThis.TextDecoder;
    let decoderCalls = 0;
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const services: BackendRuntimeServices = {
      repositoryFileSystem: {
        lstat: async () => ({ isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: 12 }),
        realpath: async (p: string) => p,
        readFile: async () => Buffer.alloc(0),
        writeFile: async () => {},
        mkdir: async () => undefined,
        readdir: async () => [],
        unlink: async () => {},
        rm: async () => {},
        rename: async () => {},
      } as unknown as NonNullable<BackendRuntimeServices["repositoryFileSystem"]>,
      runCommand: async (): Promise<BackendCommandRunResult> => ok(""),
      runCommandStreaming: async (): Promise<BackendCommandRunResult> => ok(""),
    };

    await runWithBackendRuntimeServices(services, async () => {
      for (let i = 0; i < 8; i += 1) {
        const res = await gitBlameFile({
          context: { cwd: "/repo", projectKey: "p", detection: { isRepo: true, rootPath: "/repo", mode: ".git" } },
          request: { path: "README.md" },
        });
        expect(res, JSON.stringify(res)).toMatchObject({ success: true });
      }
    });

    // On HEAD: constructs 8 TextDecoder instances.
    expect(decoderCalls).toBe(0);
  });
});
