import { pathToFileURL } from 'node:url';

import { collectFileInventory } from './migrations/lib/collectFileInventory.ts';
import { runValidateExtensionImportBoundaries } from './migrations/validateExtensionImportBoundaries.ts';
import { collectPolicyFindings, type PolicyFinding } from './lib/testPolicyRules.ts';
import committedBaseline from './lib/testPolicyBaseline.json' with { type: 'json' };
import { type InventoryFile } from './migrations/lib/migrationTypes.ts';
import { formatExtensionImportBoundaryViolation, type ValidateExtensionImportBoundariesResult } from './migrations/lib/extensionImportBoundaries.ts';

interface BaselineFinding {
  ruleId: string;
  filePath: string;
  signature: string;
}

function baselineKey({ ruleId, filePath, signature }: BaselineFinding): string {
  return JSON.stringify([ruleId, filePath, signature]);
}

function sourceSignature({ message, occurrences = 1 }: PolicyFinding): string {
  return occurrences === 1 ? message : `${message} (${occurrences} occurrences)`;
}

export interface PolicyReport {
  enforcedFindings: readonly PolicyFinding[];
  reportOnlyFindings: readonly PolicyFinding[];
  internalModuleMocks: ReturnType<typeof collectPolicyFindings>['internalModuleMocks'];
}

export interface TestPolicyReport {
  policy: PolicyReport;
  extensionImportBoundaries: ValidateExtensionImportBoundariesResult;
  matchedBaselineCount: number;
  staleBaseline: readonly BaselineFinding[];
  exitCode: number;
}

export function collectPolicyReport(files: readonly InventoryFile[]): PolicyReport {
  const { findings, internalModuleMocks } = collectPolicyFindings(files);
  return {
    enforcedFindings: findings.filter((finding) => finding.mode === 'enforce'),
    reportOnlyFindings: findings.filter((finding) => finding.mode === 'report-only'),
    internalModuleMocks,
  };
}

export function resolvePolicyExitCode(report: PolicyReport): number {
  return report.enforcedFindings.length > 0 ? 1 : 0;
}

export function resolveTestPolicyExitCode(report: PolicyReport, extensionImportBoundaries: ValidateExtensionImportBoundariesResult): number {
  return resolvePolicyExitCode(report) === 1 || !extensionImportBoundaries.ok ? 1 : 0;
}

function printPolicyReport(report: PolicyReport, includeAdvisory: boolean): void {
  for (const entry of report.internalModuleMocks) {
    console.log(`${entry.packagePath}: ${entry.count} internal-module vi.mock call(s) in ${entry.files.length} file(s).`);
    if (includeAdvisory) {
      for (const file of entry.files) console.log(`- ${file.filePath}: ${file.count}`);
    }
  }
  if (report.enforcedFindings.length === 0 && (!includeAdvisory || report.reportOnlyFindings.length === 0)) {
    console.log('test:policy passed: no new enforced source findings.');
    return;
  }

  if (report.enforcedFindings.length > 0) {
    console.error(`test:policy found ${report.enforcedFindings.length} new enforced issue(s):`);
    for (const finding of report.enforcedFindings) {
      console.error(`- ${finding.filePath} [${finding.ruleId}]: ${sourceSignature(finding)}`);
    }
  }

  if (includeAdvisory && report.reportOnlyFindings.length > 0) {
    console.log(`test:policy report-only findings: ${report.reportOnlyFindings.length}`);
    for (const finding of report.reportOnlyFindings) {
      console.log(`- ${finding.filePath}: ${finding.message}`);
    }
  }
}

function printExtensionImportBoundaryReport(result: ValidateExtensionImportBoundariesResult): void {
  if (result.ok) {
    console.log('test:policy production import boundaries: OK.');
    return;
  }

  console.error(`test:policy new production import boundary violations: ${result.errors.length}`);
  for (const error of result.errors) {
    console.error(`- ${error}`);
  }
}

export async function runTestPolicy(options?: { rootDir?: string; baseline?: readonly BaselineFinding[] }): Promise<TestPolicyReport> {
  const rootDir = options?.rootDir ?? process.cwd();
  const baseline = options?.baseline ?? committedBaseline;
  const remaining = Map.groupBy(baseline, baselineKey);
  // Consume each entry once so an additional identical finding still fails.
  const isNew = (finding: BaselineFinding): boolean => !remaining.get(baselineKey(finding))?.pop();
  const files = collectFileInventory({
    rootDir,
    include: /(?:\.[cm]?[jt]sx?$|^package\.json$)/u,
  });
  const source = collectPolicyReport(files.filter(({ filePath }) => !filePath.endsWith('/package.json')));
  const policy = {
    ...source,
    enforcedFindings: source.enforcedFindings.filter((finding) => isNew({ ...finding, signature: sourceSignature(finding) })),
  };
  const extensionReport = runValidateExtensionImportBoundaries({ rootDir, inventory: files });
  const violations = extensionReport.violations.filter(({ kind, filePath, specifier }) => kind === 'fsl-dependency' || isNew({
    ruleId: `extension-import:${kind}`,
    filePath,
    signature: specifier,
  }));
  const extensionImportBoundaries = {
    ok: violations.length === 0,
    errors: violations.map(formatExtensionImportBoundaryViolation),
    violations,
  };
  const staleBaseline = [...remaining.values()].flat();

  return {
    policy,
    extensionImportBoundaries,
    matchedBaselineCount: baseline.length - staleBaseline.length,
    staleBaseline,
    exitCode: resolveTestPolicyExitCode(policy, extensionImportBoundaries),
  };
}

export async function main(): Promise<void> {
  const report = await runTestPolicy();
  const includeAdvisory = process.argv.includes('--report-only');
  printPolicyReport(report.policy, includeAdvisory);
  printExtensionImportBoundaryReport(report.extensionImportBoundaries);
  console.log(`test:policy baseline: ${report.matchedBaselineCount} matched, ${report.staleBaseline.length} stale.`);
  if (includeAdvisory && report.staleBaseline.length > 0) {
    console.log('Remove these resolved findings from scripts/testing/lib/testPolicyBaseline.json:');
    for (const finding of report.staleBaseline) console.log(`- ${JSON.stringify(finding)}`);
  }
  process.exitCode = report.exitCode;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main();
}
