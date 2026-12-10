import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');

describe('W75 CLI action runtime cold-import & structural equality contracts', () => {
  it('apps/cli/src/session/actions/controllerDeploymentDispatch.ts does not eagerly import @happier-dev/protocol/actions/actionSpecs', () => {
    const src = fs.readFileSync(
      path.resolve(REPO_ROOT, 'apps/cli/src/session/actions/controllerDeploymentDispatch.ts'),
      'utf8',
    )
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const eagerSpecs = /^\s*import\s+(?!type\b)[\s\S]*?from\s*["']@happier-dev\/protocol\/actions\/actionSpecs["']/gm;
    expect(eagerSpecs.test(src)).toBe(false);
  });

  for (const rel of [
    'apps/cli/src/session/actions/externalSessions/materializeAction.ts',
    'apps/cli/src/session/actions/externalSessions/materializeDefault.ts',
  ]) {
    it(`${rel} uses canonical structural equality instead of JSON.stringify(a) !== JSON.stringify(b)`, () => {
      const src = fs.readFileSync(path.resolve(REPO_ROOT, rel), 'utf8');
      expect(/JSON\.stringify\([^)]+\)\s*[!=]==?\s*JSON\.stringify\(/.test(src)).toBe(false);
    });
  }
});
