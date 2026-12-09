import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXTERNAL_SESSION_OPERATION_TIMELINES_V1,
  ExternalSessionOperationProgressV1Schema,
} from '@happier-dev/protocol';

import {
  findPromptSlashCommandRunAnywhere,
  makeHappierReplaySlashCommandsInert,
} from './sessions/replay/happierReplayPrompt.js';
import { isConnectedAccountRequestAuthMaterializationId } from './requestAuth/capabilityFile.js';
import { acceptsReleasedExternalSessionTranscriptCursor } from './resolveReleasedExternalSessionTranscriptCursorCompatibility.js';
import { writeExternalSessionOperationState } from './session/state/bindings/externalSessionOperation.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('W66-PKGS-SDK-MCP-P5 packages/agents cost contracts', () => {
  it('skips RegExp compilation when text has no slash and caches compiled RegExp across repeated command sets', () => {
    const OriginalRegExp = globalThis.RegExp;
    let regexpCtors = 0;
    const CountingRegExp = new Proxy(OriginalRegExp, {
      construct(target, args, newTarget) {
        regexpCtors += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    vi.stubGlobal('RegExp', CountingRegExp);

    const commands = ['login', 'logout', 'auth', 'clear', 'compact'] as const;
    for (let i = 0; i < 50; i += 1) {
      expect(findPromptSlashCommandRunAnywhere(`plain user message number ${i}`, commands)).toBeNull();
      expect(makeHappierReplaySlashCommandsInert(`plain replay seed ${i}`, commands)).toBe(`plain replay seed ${i}`);
    }
    expect(regexpCtors).toBe(0);

    for (let i = 0; i < 50; i += 1) {
      expect(findPromptSlashCommandRunAnywhere(`please run /login now ${i}`, commands)).toBe('login');
      expect(makeHappierReplaySlashCommandsInert(`history: /logout and /clear`, commands)).toBe('history: /\u2060logout and /\u2060clear');
      expect(findPromptSlashCommandRunAnywhere(`path /usr/local/bin/login`, commands)).toBeNull();
    }
    expect(regexpCtors).toBeLessThanOrEqual(1);
  });

  it('reuses TextEncoder in capabilityFile and TextDecoder in transcript cursor compatibility', () => {
    const OriginalTextEncoder = globalThis.TextEncoder;
    const OriginalTextDecoder = globalThis.TextDecoder;
    let encoderCtors = 0;
    let decoderCtors = 0;
    class CountingTextEncoder extends OriginalTextEncoder {
      constructor() { super(); encoderCtors += 1; }
    }
    class CountingTextDecoder extends OriginalTextDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) { super(...args); decoderCtors += 1; }
    }
    vi.stubGlobal('TextEncoder', CountingTextEncoder);
    vi.stubGlobal('TextDecoder', CountingTextDecoder);

    const cursor = Buffer.from(JSON.stringify({ v: 1, kind: 'legacy' }), 'utf8').toString('base64url');
    for (let i = 0; i < 30; i += 1) {
      expect(isConnectedAccountRequestAuthMaterializationId(`mat-${i}`)).toBe(true);
      acceptsReleasedExternalSessionTranscriptCursor({ agentId: 'codex', cursor });
    }
    expect(encoderCtors).toBe(0);
    expect(decoderCtors).toBe(0);
  });

  it('avoids JSON.stringify serialization in writeExternalSessionOperationState equality checks', () => {
    const makeOp = (importedItemCount = 1) => ({
      v: 1 as const,
      progress: ExternalSessionOperationProgressV1Schema.parse({
        v: 1,
        operationId: 'operation-1',
        revision: 2,
        request: {
          plan: 'materialize',
          targetStorageMode: 'external-linked',
          targetRuntimeMode: null,
        },
        status: 'running',
        phase: 'importing',
        timeline: EXTERNAL_SESSION_OPERATION_TIMELINES_V1.materialize,
        updatedAtMs: 1_700_000_000_002,
        priorStableStorage: { state: 'machine_only' },
        currentStorageState: 'machine_only',
        checkpoint: {
          sourcePagesRead: 1,
          stagedItemCount: 2,
          importedItemCount,
          requiredItemFailures: {
            total: 0,
            record: 0,
            media: 0,
            conversion: 0,
            diagnosticsTruncated: false,
          },
        },
        fence: { kind: 'none' },
      }),
    });
    const baseMetadata = writeExternalSessionOperationState({}, makeOp(1));
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    for (let i = 0; i < 30; i += 1) {
      const next = writeExternalSessionOperationState(baseMetadata, makeOp(1));
      expect(next).toBe(baseMetadata);
    }
    // BEFORE: 60 JSON.stringify calls. AFTER: 0.
    expect(stringifySpy.mock.calls.length).toBe(0);

    // Conflict still throws accurately when same revision has different checkpoint data.
    expect(() => writeExternalSessionOperationState(baseMetadata, makeOp(99)))
      .toThrow('external_session_operation_projection_conflict');
  });
});
