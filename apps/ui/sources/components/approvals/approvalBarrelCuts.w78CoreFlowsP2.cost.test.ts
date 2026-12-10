import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const uiSources = resolve(here, '../..');

const UI_BARREL_CUT_FILES = [
  'components/approvals/ApprovalPreviewCard.tsx',
  'components/approvals/actionApprovalPresentation.ts',
  'components/approvals/approvalRequestTitle.ts',
  'components/approvals/actionApprovalContinuation.ts',
  'components/plugins/surfaces/accountActionPlacement.ts',
  'sync/ops/actions/projectActionDeps.ts',
] as const;

const RUNTIME_ACTION_EXECUTOR_IMPORT_RE = /^\s*import\s+(?!type\s)[^;]*from\s+['"]@happier-dev\/protocol\/actions\/actionExecutor['"]/m;

describe('UI approvals/actions W78 barrel-cut cost contracts', () => {
  it('has zero runtime imports of monolithic @happier-dev/protocol/actions/actionExecutor across all 6 UI modules', () => {
    const offenders = UI_BARREL_CUT_FILES.filter((rel) =>
      RUNTIME_ACTION_EXECUTOR_IMPORT_RE.test(readFileSync(resolve(uiSources, rel), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
