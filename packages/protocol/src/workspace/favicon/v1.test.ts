import { describe, expect, it } from 'vitest';

import { RPC_METHODS } from '../../rpc/index.js';
import {
  WorkspaceFaviconResolveRequestV1Schema,
  WorkspaceFaviconResolveResponseV1Schema,
} from './v1.js';

describe('workspace favicon protocol v1', () => {
  it('defines the machine RPC method used to resolve workspace favicons', () => {
    expect(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE).toBe('workspace.favicon.resolve');
  });

  const foundIcon = {
    success: true,
    found: true,
    relativePath: 'public/favicon.svg',
    mimeType: 'image/svg+xml',
    contentBase64: 'PHN2Zy8+',
    sizeBytes: 6,
  };

  it('preserves signed, zero, and absent modification times', () => {
    expect(WorkspaceFaviconResolveResponseV1Schema.parse(foundIcon)).toEqual(foundIcon);
    for (const modifiedMs of [-1.25, 0, 1.25]) {
      const response = { ...foundIcon, modifiedMs };
      expect(WorkspaceFaviconResolveResponseV1Schema.parse(response)).toEqual(response);
    }
  });

  it('rejects non-finite modification times and negative sizes', () => {
    for (const modifiedMs of [NaN, Infinity, -Infinity]) {
      expect(WorkspaceFaviconResolveResponseV1Schema.safeParse({ ...foundIcon, modifiedMs }).success).toBe(false);
    }
    expect(WorkspaceFaviconResolveResponseV1Schema.safeParse({ ...foundIcon, sizeBytes: -1 }).success).toBe(false);
  });

  it('accepts found, missing, and error resolver responses', () => {
    expect(WorkspaceFaviconResolveRequestV1Schema.parse({
      workspacePath: '/repo',
    })).toEqual({ workspacePath: '/repo' });

    expect(WorkspaceFaviconResolveResponseV1Schema.parse({
      success: true,
      found: true,
      relativePath: 'public/favicon.svg',
      mimeType: 'image/svg+xml',
      contentBase64: 'PHN2Zy8+',
      sizeBytes: 6,
      modifiedMs: 42,
    })).toMatchObject({
      success: true,
      found: true,
      relativePath: 'public/favicon.svg',
    });

    expect(WorkspaceFaviconResolveResponseV1Schema.parse({
      success: true,
      found: false,
    })).toEqual({ success: true, found: false });

    expect(WorkspaceFaviconResolveResponseV1Schema.parse({
      success: false,
      errorCode: 'INVALID_WORKSPACE_PATH',
      error: 'Workspace path is not allowed',
    })).toMatchObject({
      success: false,
      errorCode: 'INVALID_WORKSPACE_PATH',
    });
  });
});
