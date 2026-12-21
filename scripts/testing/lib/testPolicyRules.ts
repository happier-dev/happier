import { findDeprecatedImportMatches } from '../migrations/lib/deprecatedImportRules.ts';
import { type EnforcementMode, type InventoryFile } from '../migrations/lib/migrationTypes.ts';
import {
  countActiveServerSnapshotEmptyMemoReads,
  countActiveServerSnapshotRefInitializerReads,
  countActiveServerSnapshotStateInitializerReads,
  countDirectDetachedSpawnCalls,
  countDisabledE2eTimeouts,
  countRawNulBytes,
  isCanonicalTestSpawnHelperPath,
  isTestPolicyFile,
  stripStringsAndComments,
} from './testPolicySurface.ts';
import { collectInlineMockFamilyStats, type InlineMockFamilyName } from '../../../apps/ui/tools/migrations/inlineMockClassifier.ts';
import internalModuleMockBaseline from './internalModuleMockBaseline.json' with { type: 'json' };
import { collectInternalModuleMockInventory, type InternalModuleMockPackage } from './internalModuleMocks.ts';
import rawUiStyleBaseline from './rawUiStyleBaseline.json' with { type: 'json' };
import { rawUiStyleFindings, type RawUiStyleBaseline } from './rawUiStyleLiterals.ts';

export interface PolicyFinding {
  ruleId: string;
  mode: EnforcementMode;
  filePath: string;
  message: string;
  occurrences?: number;
}

export interface PolicyFindingReport {
  findings: readonly PolicyFinding[];
  internalModuleMocks: readonly InternalModuleMockPackage[];
}

function hasPattern(content: string, pattern: RegExp): boolean {
  return pattern.test(content);
}

function isUiTestPolicyFile(filePath: string): boolean {
  return isTestPolicyFile(filePath) && filePath.startsWith('apps/ui/sources/');
}

function isProviderProbeTestFile(filePath: string): boolean {
  return filePath.startsWith('packages/tests/suites/agents/') || filePath.includes('.realProbe.');
}

function summarizeInlineMockFamilies(
  familyStats: ReturnType<typeof collectInlineMockFamilyStats>,
  selector: (stats: ReturnType<typeof collectInlineMockFamilyStats>[InlineMockFamilyName]) => number,
): string {
  const families = (Object.keys(familyStats) as InlineMockFamilyName[])
    .map((family) => [family, selector(familyStats[family])] as const)
    .filter(([, count]) => count > 0)
    .map(([family, count]) => `${family}=${count}`);

  return families.join(', ');
}

function shouldReportUiTreeWalk(file: InventoryFile, codeText: string): boolean {
  if (!isUiTestPolicyFile(file.filePath)) {
    return false;
  }

  const usesCanonicalHarness = (
    file.content.includes('@/dev/testkit') ||
    hasPattern(codeText, /\brenderScreen\(/) ||
    hasPattern(codeText, /\bstandardCleanup\(/)
  );
  if (!usesCanonicalHarness) {
    return false;
  }

  return hasPattern(
    codeText,
    /\.root\.(?:findAllByType|findByType|findAllByProps|findByProps|findAll|find)\(|\.props\.onPress\(|findAllByType\((?:'|")Pressable|findByType\((?:'|")Pressable/,
  );
}

export function collectPolicyFindings(
  files: readonly InventoryFile[],
  options?: { internalModuleMockBaseline?: Readonly<Record<string, number>>; rawUiStyleBaseline?: RawUiStyleBaseline },
): PolicyFindingReport {
  const findings: PolicyFinding[] = [];
  findings.push(...rawUiStyleFindings(files, options?.rawUiStyleBaseline ?? rawUiStyleBaseline));
  const internalModuleMocks = collectInternalModuleMockInventory(files);
  const baseline: Readonly<Record<string, number>> = options?.internalModuleMockBaseline ?? internalModuleMockBaseline;
  for (const entry of internalModuleMocks) {
    for (const file of entry.files) {
      const allowed = baseline[file.filePath] ?? 0;
      if (file.count > allowed) {
        findings.push({
          ruleId: 'no-new-internal-module-mocks',
          mode: 'enforce',
          filePath: file.filePath,
          message: `${file.count} internal-module vi.mock call(s), baseline ${allowed}; replace internal mocks with composed tests.`,
        });
      }
    }
  }

  for (const file of files) {
    const testFile = isTestPolicyFile(file.filePath);
    const disabledTimeouts = testFile ? countDisabledE2eTimeouts(file.filePath, file.content) : 0;
    if (disabledTimeouts) {
      findings.push({
        ruleId: 'no-disabled-e2e-timeout',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Keep the suite timeout so a stalled test releases its worker.',
        occurrences: disabledTimeouts,
      });
    }
    const codeText = stripStringsAndComments(file.content);
    const detachedSpawnCount =
      testFile && !isCanonicalTestSpawnHelperPath(file.filePath)
        ? countDirectDetachedSpawnCalls(file.filePath, file.content)
        : 0;

    if (testFile && hasPattern(codeText, /\b(?:it|test|describe)\.only\s*\(/)) {
      findings.push({
        ruleId: 'no-exclusive-tests',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Focused tests are forbidden in committed test files.',
      });
    }

    if (testFile && hasPattern(codeText, /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/)) {
      findings.push({
        ruleId: 'no-skipped-or-todo-tests',
        mode: 'report-only',
        filePath: file.filePath,
        message: 'Skipped or todo tests are forbidden in committed test files.',
      });
    }

    const hiddenSkipCount = testFile
      ? codeText.match(/\b(?:const|let|var)\s+\w+\s*=\s*[^?\n]*\?\s*(?:it|test|describe)\s*:\s*(?:it|test|describe)\.skip\b/g)?.length ?? 0
      : 0;
    if (hiddenSkipCount > 0) {
      findings.push({
        ruleId: 'no-hidden-skip-alias',
        mode: isProviderProbeTestFile(file.filePath) ? 'report-only' : 'enforce',
        filePath: file.filePath,
        message: 'Hidden skip aliases are forbidden in test files.',
        occurrences: hiddenSkipCount,
      });
    }

    if (testFile && hasPattern(codeText, /\bconsole\.(?:log|warn|error|info)\s*\(/)) {
      findings.push({
        ruleId: 'no-console-in-tests',
        mode: 'report-only',
        filePath: file.filePath,
        message: 'Direct console logging is forbidden in test files.',
      });
    }

    if (detachedSpawnCount > 0) {
      findings.push({
        ruleId: 'no-raw-detached-background-test-spawn',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Detached background test processes must use the canonical test spawn helpers instead of raw child_process.spawn.',
        occurrences: detachedSpawnCount,
      });
    }

    const runtimeTestkitImportCount = testFile ? 0 : file.content.match(/@happier-dev\/tests\//g)?.length ?? 0;
    if (runtimeTestkitImportCount > 0) {
      findings.push({
        ruleId: 'no-testkit-imports-in-runtime',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Non-test source must not import @happier-dev/tests internals.',
        occurrences: runtimeTestkitImportCount,
      });
    }

    const rawNulByteCount = countRawNulBytes(file.content);
    if (rawNulByteCount > 0) {
      findings.push({
        ruleId: 'no-nul-byte-in-source',
        mode: 'enforce',
        filePath: file.filePath,
        occurrences: rawNulByteCount,
        message:
          'Source contains a raw NUL byte. Git then classifies the file as binary and recursive rg/grep skip it silently, '
          + 'so negative-requirement audits over this file return false negatives. Write the separator as the \\u0000 escape instead.',
      });
    }

    const uiSource = file.filePath.startsWith('apps/ui/sources/');
    const snapshotMemoReads = uiSource ? countActiveServerSnapshotEmptyMemoReads(file.filePath, file.content) : 0;
    if (snapshotMemoReads > 0) {
      findings.push({
        ruleId: 'no-active-server-snapshot-empty-memo',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Active server snapshots must not be captured in empty React useMemo dependencies; use useActiveServerSnapshot or include a reactive dependency.',
        occurrences: snapshotMemoReads,
      });
    }

    const snapshotStateReads = uiSource ? countActiveServerSnapshotStateInitializerReads(file.filePath, file.content) : 0;
    if (snapshotStateReads > 0) {
      findings.push({
        ruleId: 'no-active-server-snapshot-state-capture',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Active server snapshots must not be captured in React state initializers; use useActiveServerSnapshot or useSyncExternalStore.',
        occurrences: snapshotStateReads,
      });
    }

    const snapshotRefReads = uiSource ? countActiveServerSnapshotRefInitializerReads(file.filePath, file.content) : 0;
    if (snapshotRefReads > 0) {
      findings.push({
        ruleId: 'no-active-server-snapshot-ref-capture',
        mode: 'enforce',
        filePath: file.filePath,
        message: 'Active server snapshots must not be captured in React ref initializers; use useActiveServerSnapshot or capture inside the event that needs the current value.',
        occurrences: snapshotRefReads,
      });
    }

    if (isUiTestPolicyFile(file.filePath)) {
      const familyStats = collectInlineMockFamilyStats(file.content, { filePath: file.filePath });
      const totalInlineMocks = summarizeInlineMockFamilies(familyStats, (stats) => stats.total);
      const adHocInlineMocks = summarizeInlineMockFamilies(familyStats, (stats) => stats.adHoc);

      if (adHocInlineMocks.length > 0) {
        findings.push({
          ruleId: 'no-ui-ad-hoc-inline-mock-family',
          mode: 'enforce',
          filePath: file.filePath,
          message: `Ad hoc UI inline mock families must use the canonical testkit shape (${adHocInlineMocks}).`,
        });
      }

      if (totalInlineMocks.length > 0) {
        findings.push({
          ruleId: 'ui-inline-mock-family-report',
          mode: 'report-only',
          filePath: file.filePath,
          message: `UI inline mock families remain in this file (${totalInlineMocks}).`,
        });
      }

      if (shouldReportUiTreeWalk(file, codeText)) {
        findings.push({
          ruleId: 'no-direct-ui-tree-walk-when-harness-exists',
          mode: 'report-only',
          filePath: file.filePath,
          message: 'Direct UI tree walking should be removed once a canonical harness already exists in the file.',
        });
      }
    }

    for (const match of findDeprecatedImportMatches(file.filePath, file.content)) {
      findings.push({
        ruleId: match.rule.id,
        mode: match.rule.mode,
        filePath: file.filePath,
        message: `Deprecated import ${match.rule.from} should be replaced with ${match.rule.replacement ?? 'a canonical helper'}.`,
      });
    }
  }

  return { findings, internalModuleMocks };
}
