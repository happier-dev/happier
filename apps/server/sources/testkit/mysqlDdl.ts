import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const requireFromHere = createRequire(import.meta.url);

// MySQL trigger DDL is unsupported by Prisma Client's prepared-statement protocol.
export async function executeMysqlDdl(sql: string): Promise<void> {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
        throw new Error("Missing DATABASE_URL for MySQL DDL");
    }
    const prismaCliPath =
        requireFromHere.resolve("prisma/build/index.js");
    await new Promise<void>((resolve, reject) => {
        const child = spawn(
            process.execPath,
            [
                prismaCliPath,
                "db",
                "execute",
                "--stdin",
                // Prisma 7 reads the URL from prisma.config.ts (DATABASE_URL), never a flag.
            ],
            {
                cwd: process.cwd(),
                env: process.env,
                stdio: ["pipe", "ignore", "pipe"],
            },
        );
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        child.on("error", reject);
        child.on("exit", (code) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(new Error(
                `Prisma MySQL DDL execution exited with code ${code}: ${stderr.trim()}`,
            ));
        });
        child.stdin.end(sql);
    });
}

