import dotenv from "dotenv";
import { execSync } from "node:child_process";
import { parseDevFullArgs } from "./dev.fullArgs";
import { pathToFileURL } from "node:url";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    dotenv.config({ path: '.env.dev', quiet: true });

    const args = parseDevFullArgs(process.argv.slice(2), process.env);
    process.env.PORT = String(args.port);

    if (args.killPort) {
        try {
            execSync(
                `sh -c 'pids="$(lsof -ti tcp:${args.port} -sTCP:LISTEN 2>/dev/null || true)"; if [ -n "$pids" ]; then kill -9 $pids; fi'`,
                { stdio: 'inherit' }
            );
        } catch {
            // ignore: nothing to kill / lsof missing / permission issues
        }
    }

    await import('../sources/main');
}
