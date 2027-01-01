import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const explicitBun = String(process.env.HAPPIER_TEST_BUN_EXECUTABLE ?? "").trim();
const bunExecutable = explicitBun || (spawnSync("bun", ["--version"]).status === 0 ? "bun" : null);

// The packaged Home runs on Bun, where a name that only Node's built-in modules have stops the start.
(bunExecutable ? it : it.skip)("prepares Sentry in the packaged Home's runtime", () => {
    const stdout = execFileSync(bunExecutable!, ["--conditions=happier-source", "-e", [
        `import { initializeServerSentry, prepareServerSentryInstrumentation } from "./sources/app/monitoring/sentry.ts";`,
        `prepareServerSentryInstrumentation();`,
        `initializeServerSentry({});`,
        `console.log("prepared");`,
        `process.exit(0);`,
    ].join("\n")], {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        encoding: "utf8",
        env: { ...process.env, SENTRY_DSN: "", HAPPIER_SENTRY_DSN: "" },
    });
    expect(stdout.trim().split("\n").at(-1)).toBe("prepared");
}, 60_000);
