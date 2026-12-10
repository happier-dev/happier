import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const targetFile = resolve(here, 'workflowApprovedOperation.ts');

const RUNTIME_ACTION_EXECUTOR_IMPORT_RE = /^\s*import\s+(?!type\s)[^;]*from\s+['"]@happier-dev\/protocol\/actions\/actionExecutor['"]/m;

describe('workflowApprovedOperation W78 cost contracts', () => {
  it('cuts direct monolithic @happier-dev/protocol/actions/actionExecutor runtime import and hoists StrictJsonRecordSchema out of per-step/per-call paths', () => {
    const source = readFileSync(targetFile, 'utf8');
    expect(RUNTIME_ACTION_EXECUTOR_IMPORT_RE.test(source)).toBe(false);
    const recordSchemaCompilations = source.match(/z\.record\(z\.string\(\),\s*StrictJsonValueSchema\)/g) ?? [];
    expect(recordSchemaCompilations.length).toBeLessThanOrEqual(1);
  });
});
