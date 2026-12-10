import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

const { spawnMock, requireJavaScriptRuntimeExecutableMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  requireJavaScriptRuntimeExecutableMock: vi.fn(async (): Promise<string> => {
    throw new Error("Node JS runtime must not be resolved for direct native rg launches");
  }),
}));

vi.mock("child_process", () => ({
  spawn: spawnMock,
}));

vi.mock("@/packagedRuntime/js/requireJavaScriptRuntimeExecutable", () => ({
  requireJavaScriptRuntimeExecutable: requireJavaScriptRuntimeExecutableMock,
}));

function mockSpawnSuccess(stdoutText = "src/a.ts\n") {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdin = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin, pid: 9001 });
  spawnMock.mockReturnValueOnce(child);
  return { child, stdout, stderr, stdin };
}

describe("ripgrep direct native execution cost contract", () => {
  afterEach(() => {
    spawnMock.mockReset();
    requireJavaScriptRuntimeExecutableMock.mockClear();
  });

  it("invokes packaged native rg directly for --files with 0 intermediate Node launcher spawns", async () => {
    const { child, stdout } = mockSpawnSuccess();
    const { run } = await import("./index");
    const pending = run(["--no-config", "--files", "--line-buffered"]);
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

    stdout.emit("data", Buffer.from("src/a.ts\n"));
    child.emit("close", 0);

    await expect(pending).resolves.toEqual({ exitCode: 0, stdout: "src/a.ts\n", stderr: "" });
    expect(requireJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();

    const [command, args, options] = spawnMock.mock.calls[0]!;
    expect(command).toMatch(/(?:^|[\\/])rg(?:\.exe)?$/);
    expect(command).not.toMatch(/node|bun|js-runtime/i);
    expect(args).toEqual(["--no-config", "--files", "--line-buffered"]);
    expect(args.join(" ")).not.toContain("ripgrep_launcher.cjs");
    expect(options).toMatchObject({ stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  });

  it("lifts -e and --regexp patterns onto stdin (--file -) directly on native rg when paths fit a single launch", async () => {
    const { child, stdout, stdin } = mockSpawnSuccess();
    const { run } = await import("./index");
    const pending = run(["--no-config", "-e", "alpha\\\\beta", "--regexp=gamma"], { paths: ["a.ts", "b.ts"] });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

    stdout.emit("data", Buffer.from("a.ts\n"));
    child.emit("close", 0);
    await expect(pending).resolves.toEqual({ exitCode: 0, stdout: "a.ts\n", stderr: "" });

    expect(requireJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();
    const [command, args] = spawnMock.mock.calls[0]!;
    expect(command).toMatch(/(?:^|[\\/])rg(?:\.exe)?$/);
    expect(args).toEqual(["--file", "-", "--no-config", "--", "a.ts", "b.ts"]);
    expect(stdin.read()?.toString("utf8")).toBe("alpha\\\\beta\ngamma\n");
  });
});
