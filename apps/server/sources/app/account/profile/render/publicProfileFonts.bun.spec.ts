import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { stagePublicProfileAssets } from "../../../../../scripts/buildPublicProfileRenderer.mjs";
import { reportPdfScriptFixtures, reportPdfScriptInput } from "../../../reports/reportPdfScriptFixtures";
import { expectReportPdfScript } from "../../../reports/reportPdfScriptReadback";
import { PUBLIC_PROFILE_FONT_FILES } from "./publicProfileFonts";

function resolveBunExecutable(): string | null {
    const explicit = String(process.env.HAPPIER_TEST_BUN_EXECUTABLE ?? "").trim();
    if (explicit) return explicit;
    const result = spawnSync(process.platform === "win32" ? "where" : "which", ["bun"], { encoding: "utf8" });
    if (result.status !== 0) return null;
    return String(result.stdout ?? "").split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? null;
}

const bunExecutable = resolveBunExecutable();
const runtimeIt = bunExecutable ? it : it.skip;

async function runCompiledProbe(lines: readonly string[]): Promise<Record<string, unknown>> {
    const tempDir = await mkdtemp(join(tmpdir(), "happier-public-profile-fonts-bun-"));
    try {
        const probePath = join(tempDir, "probe.ts");
        await writeFile(probePath, lines.join("\n"), "utf8");
        const executable = join(tempDir, process.platform === "win32" ? "probe.exe" : "probe");
        await promisify(execFile)(bunExecutable!, ["build", "--compile", probePath, "--outfile", executable], { cwd: tempDir });
        await stagePublicProfileAssets({ outDir: tempDir });
        const { stdout } = await promisify(execFile)(executable, [], { cwd: tmpdir() });
        return JSON.parse(stdout.trim().split(/\r?\n/u).at(-1) ?? "{}") as Record<string, unknown>;
    } finally {
        await rm(tempDir, { recursive: true, force: true });
    }
}

describe("public profile fonts in a Bun-compiled server executable", () => {
    // A compiled executable's import.meta.url is Bun's virtual /$bunfs root, so module-relative
    // and source-tree font paths do not exist there. The payload stages the faces beside the
    // executable, through the same staging owner as the esbuild runtime.
    runtimeIt("reads every shipped face from the assets staged beside the executable", async () => {
        const ownerPath = fileURLToPath(new URL("./publicProfileFonts.ts", import.meta.url));
        const result = await runCompiledProbe([
            `import { PUBLIC_PROFILE_FONT_FILES, readPublicProfileFont } from ${JSON.stringify(ownerPath)};`,
            "const read: string[] = [];",
            "for (const face of Object.keys(PUBLIC_PROFILE_FONT_FILES) as (keyof typeof PUBLIC_PROFILE_FONT_FILES)[]) {",
            "  try { if ((await readPublicProfileFont(face)).bytes.length > 0) read.push(face); } catch {}",
            "}",
            "console.log(JSON.stringify({ read }));",
        ]);
        expect(result.read).toHaveLength(Object.keys(PUBLIC_PROFILE_FONT_FILES).length);
    }, 120_000);

    // pdfkit 0.21 reads data files beside its own modules, which a bundled Home does not have.
    runtimeIt("draws a report PDF with the staged faces", async () => {
        const rendererPath = fileURLToPath(new URL("../../../reports/reportPdfRenderer.ts", import.meta.url));
        const result = await runCompiledProbe([
            `import { renderReportPdf } from ${JSON.stringify(rendererPath)};`,
            "const { bytes } = await renderReportPdf({ asOf: '2026-12-21T08:00:00.000Z', markup: '<h1>Отчёт 株式会社 上海</h1>' });",
            "console.log(JSON.stringify({ head: new TextDecoder().decode(bytes.subarray(0, 5)) }));",
        ]);
        expect(result.head).toBe("%PDF-");
    }, 120_000);
    runtimeIt("shapes report scripts with the staged fonts", async () => {
        const rendererPath = fileURLToPath(new URL("../../../reports/reportPdfRenderer.ts", import.meta.url));
        const result = await runCompiledProbe([
            `import { renderReportPdf } from ${JSON.stringify(rendererPath)};`,
            `const inputs = ${JSON.stringify(reportPdfScriptFixtures.map(reportPdfScriptInput))};`,
            "const files = [];",
            "for (const input of inputs) files.push(Buffer.from((await renderReportPdf(input)).bytes).toString('base64'));",
            "console.log(JSON.stringify({ files }));",
        ]);
        expect(Array.isArray(result.files)).toBe(true);
        const files = result.files as string[];
        expect(files).toHaveLength(reportPdfScriptFixtures.length);
        for (const [index, fixture] of reportPdfScriptFixtures.entries()) {
            await expectReportPdfScript(new Uint8Array(Buffer.from(files[index]!, "base64")), fixture);
        }
    }, 120_000);

});
