import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    resetPublicServerUrlInferenceCacheForTests,
    resolveInferredPublicServerAccess,
} from "@/app/integrations/publicUrl/publicServerUrlInference";

/** Stands in for the `tailscale` command on this computer. The Home's own inference reads its answer. */
export async function createInferredTailscaleAddress() {
    const directory = await mkdtemp(join(tmpdir(), "happier-inferred-tailscale-"));
    const tailscaleBin = join(directory, "tailscale");
    const statusFile = join(directory, "serve-status.txt");
    await writeFile(tailscaleBin, `#!/usr/bin/env bash\n[[ "$1" == "serve" ]] && cat "${statusFile}"\nexit 0\n`, { mode: 0o755 });
    return {
        env: {
            HOME: directory, HAPPIER_TAILSCALE_BIN: tailscaleBin, HAPPIER_TAILSCALE_INFER_PUBLIC_URL: "1",
            HAPPIER_TAILSCALE_SERVE_STATUS_TIMEOUT_MS: "10000", PORT: "3005",
        },
        /** `tailscale serve` now offers this address, or none. */
        async infer(url: string | null): Promise<void> {
            await writeFile(statusFile, url ? `${url}\n|-- / proxy http://127.0.0.1:3005\n` : "No serve config\n");
            resetPublicServerUrlInferenceCacheForTests();
            const inferred = (await resolveInferredPublicServerAccess(process.env)).inferred?.url ?? null;
            if (inferred !== url) throw new Error(`Expected the Home to infer ${url}, got ${inferred}`);
        },
        async close(): Promise<void> {
            resetPublicServerUrlInferenceCacheForTests();
            await rm(directory, { recursive: true, force: true });
        },
    };
}
