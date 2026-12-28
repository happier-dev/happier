import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listDarwinPayloadMachOCode } from './scripts/pipeline/release/notarize-standalone-binary.mjs';
const [root, tool, cert] = process.argv.slice(2);
const report = [];
for (const name of readdirSync(root)) {
  const dir = join(root, name);
  if (!statSync(dir).isDirectory()) continue;
  for (const e of listDarwinPayloadMachOCode(dir)) {
    const t = Date.now();
    execFileSync(tool, ['sign', '--p12-file', cert, '--p12-password', 'trial', '--code-signature-flags', 'runtime',
      ...(e.requiresJitEntitlement ? ['--entitlements-xml-path', 'scripts/pipeline/release/bun-standalone.entitlements.plist'] : []), e.path], { stdio: 'inherit' });
    report.push({ payload: name, file: e.relativePath, jit: e.requiresJitEntitlement, ms: Date.now() - t });
  }
}
writeFileSync(join(root, 'report.json'), JSON.stringify(report, null, 1));
console.log(report);
