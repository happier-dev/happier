import { describe, expect, it, vi } from 'vitest';

import type {
  ComposerAttachmentRuntime,
  PluginInvocationContext,
  PluginScopedInvocationContextV1,
} from '@happier-dev/plugin-sdk';
import type {
  ComposerAttachmentDraftV1,
  ComposerAttachmentInputV1,
  ComposerAttachmentMessageAcceptedV1,
  ComposerAttachmentPrepareRequestV1,
  ComposerAttachmentPrepareResultV1,
  ComposerAttachmentResolveRequestV1,
  ComposerAttachmentResolveRequestV2,
  ComposerAttachmentResolveResultV1,
} from '@happier-dev/protocol';

import {
  createTargetComposerAttachmentRegistry,
  type TargetComposerAttachmentInvocationContextFactory,
} from './targetComposerAttachments';
import { createContributionRegistrationHost } from '../../api/registrationRightsHost';

const ATTACHMENT = { pluginId: 'acme.issues', localId: 'issue-context' } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function invocationContext(
  signal = new AbortController().signal,
  diagnostic: ReturnType<typeof vi.fn> = vi.fn(),
): PluginInvocationContext {
  return Object.freeze({
    plugin: Object.freeze({ id: ATTACHMENT.pluginId, version: '1.0.0' }),
    contribution: Object.freeze({
      id: ATTACHMENT.localId,
      qualifiedId: `${ATTACHMENT.pluginId}/composerAttachments/${ATTACHMENT.localId}`,
    }),
    surface: 'cli',
    invokedAtMs: 1,
    signal,
    services: Object.freeze({
      logger: Object.freeze({
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        diagnostic,
      }),
    }) as unknown as PluginInvocationContext['services'],
  });
}

function scopedInvocationContext(
  signal = new AbortController().signal,
  diagnostic: ReturnType<typeof vi.fn> = vi.fn(),
): PluginScopedInvocationContextV1 {
  return Object.freeze({
    ...invocationContext(signal, diagnostic),
    scope: Object.freeze({ kind: 'session' as const, sessionId: 'session-1' }),
    session: Object.freeze({ id: 'session-1' }),
  });
}

function fixture(
  overrides: Partial<ComposerAttachmentRuntime> = {},
) {
  const retirement = new AbortController();
  let current = true;
  const diagnostic = vi.fn();
  const completedContexts: ReturnType<typeof vi.fn>[] = [];
  const createInvocationContext = vi.fn((input: Readonly<{
    attachment: Readonly<{ pluginId: string; localId: string }>;
    occurrenceId: string;
    scope:
      | Readonly<{ kind: 'session'; sessionId: string }>
      | Readonly<{ kind: 'execution_run'; executionRunId: string }>;
    signal: AbortSignal;
    isCurrent(): boolean;
  }>) => {
    const complete = vi.fn();
    completedContexts.push(complete);
    const base = invocationContext(input.signal, diagnostic);
    const { session: _session, ...scopeNeutralBase } = base;
    const scope = input.scope;
    const context: PluginScopedInvocationContextV1 = scope.kind === 'session'
      ? Object.freeze({ ...base, scope, session: Object.freeze({ id: scope.sessionId }) })
      : Object.freeze({ ...scopeNeutralBase, scope });
    return Object.freeze({
      context,
      complete,
    });
  });
  const runtime: ComposerAttachmentRuntime = {
    prepareForSend: vi.fn(async (request) => ({
      attachments: [...request.attachments].reverse().map((attachment) => ({
        instanceId: attachment.instanceId,
        status: 'ready' as const,
        value: { ...attachment.value, prepared: true },
      })),
    })),
    resolveForDispatch: vi.fn(async (request) => ({
      attachments: [...request.attachments].reverse().map((attachment) => ({
        instanceId: attachment.instanceId,
        status: 'ready' as const,
        context: `Context for ${attachment.key}`,
      })),
    })),
    afterMessageAccepted: vi.fn(async () => {}),
    ...overrides,
  };
  const registrationHost = createContributionRegistrationHost({
    pluginId: ATTACHMENT.pluginId,
    occurrenceId: '7',
    rights: [{ family: 'composerAttachments', localId: ATTACHMENT.localId, target: { realm: 'daemon' } }],
    isOccurrenceCurrent: () => current,
  });
  registrationHost.api.composerAttachments.register(ATTACHMENT.localId, runtime);
  const registration = registrationHost.commit()[0];
  if (registration?.family !== 'composerAttachments') throw new Error('Expected Composer attachment registration');
  const entry = Object.freeze({
    pluginId: ATTACHMENT.pluginId,
    occurrenceId: '7',
    registration,
  });
  const registry = createTargetComposerAttachmentRegistry({
    activateAttachmentOnDemand: async () => {},
    targetRegistrations: [entry],
    resolveOccurrenceLifecycle: () => ({
      isCurrent: () => current,
      retirementSignal: retirement.signal,
    }),
    createInvocationContext,
  });
  return {
    registry,
    runtime,
    diagnostic,
    createInvocationContext,
    completedContexts,
    retire: () => { current = false; retirement.abort(new Error('retired')); },
  };
}

const prepareRequest = {
  sessionId: 'session-1',
  localId: 'local-1',
  attachments: [
    { instanceId: 'attachment-1', key: 'issue', value: { issueId: '42' } },
    { instanceId: 'attachment-2', key: 'issue', value: { issueId: '43' } },
  ],
} satisfies ComposerAttachmentPrepareRequestV1;

const resolveRequest = {
  sessionId: 'session-1',
  localId: 'local-1',
  attachments: [
    { instanceId: 'attachment-1', key: 'issue', value: { issueId: '42', prepared: true } },
    { instanceId: 'attachment-2', key: 'issue', value: { issueId: '43', prepared: true } },
  ],
} satisfies ComposerAttachmentResolveRequestV1;

const acceptedEvent = {
  sessionId: 'session-1',
  localId: 'local-1',
  attachments: resolveRequest.attachments,
} satisfies ComposerAttachmentMessageAcceptedV1;

describe('target composer attachment registry', () => {
  it('preserves original runtime receivers through registration and every attachment phase', async () => {
    const receiver: ComposerAttachmentRuntime & { phase: string } = {
      phase: 'initial',
      async prepareForSend(request) {
        this.phase = 'prepared';
        return { attachments: request.attachments.map(attachment => ({
          instanceId: attachment.instanceId, status: 'ready', value: { phase: this.phase },
        })) };
      },
      async resolveForDispatch(request) {
        return { attachments: request.attachments.map(attachment => ({
          instanceId: attachment.instanceId, status: 'ready', context: `legacy:${this.phase}`,
        })) };
      },
      async resolveForDispatchV2(request) {
        return { attachments: request.attachments.map(attachment => ({
          instanceId: attachment.instanceId, status: 'ready', context: `scoped:${this.phase}`,
        })) };
      },
      async afterMessageAccepted() { this.phase = 'accepted'; },
    };
    const subject = fixture(receiver);
    const signal = new AbortController().signal;
    await expect(subject.registry.prepareForSend({ attachment: ATTACHMENT, request: prepareRequest, signal }))
      .resolves.toMatchObject({ attachments: prepareRequest.attachments.map(() => ({ value: { phase: 'prepared' } })) });
    await expect(subject.registry.resolveForDispatch({ attachment: ATTACHMENT, request: resolveRequest, signal }))
      .resolves.toMatchObject({ attachments: resolveRequest.attachments.map(() => ({ context: 'legacy:prepared' })) });
    const scopedRequest = { scope: { kind: 'execution_run', executionRunId: 'run-1' },
      localId: resolveRequest.localId, attachments: resolveRequest.attachments,
    } as const satisfies ComposerAttachmentResolveRequestV2;
    await expect(subject.registry.resolveForDispatch({ attachment: ATTACHMENT, request: scopedRequest, signal }))
      .resolves.toMatchObject({ attachments: resolveRequest.attachments.map(() => ({ context: 'scoped:prepared' })) });
    await subject.registry.afterMessageAccepted({ attachment: ATTACHMENT, event: acceptedEvent, signal });
    await expect(subject.registry.resolveForDispatch({ attachment: ATTACHMENT, request: resolveRequest, signal }))
      .resolves.toMatchObject({ attachments: resolveRequest.attachments.map(() => ({ context: 'legacy:accepted' })) });
  });

  it('keeps a retained attachment registration while still rejecting duplicate registrations', async () => {
    const runtime: ComposerAttachmentRuntime = {
      prepareForSend: async () => ({ attachments: [] }),
    };
    const registration = Object.freeze({
      pluginId: ATTACHMENT.pluginId,
      occurrenceId: '7',
      registration: Object.freeze({
        family: 'composerAttachments' as const,
        localId: ATTACHMENT.localId,
        value: runtime,
      }),
    });
    const lifecycle = () => ({
      isCurrent: () => true,
      retirementSignal: new AbortController().signal,
    });
    const createInvocationContext: TargetComposerAttachmentInvocationContextFactory = () => Object.freeze({
      context: scopedInvocationContext(),
      complete: () => {},
    });

    const retained = createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [registration],
      resolveOccurrenceLifecycle: lifecycle,
      createInvocationContext,
    });
    await expect(retained.supports({ attachment: ATTACHMENT, phase: 'prepareForSend' })).resolves.toBe(true);
    expect(() => createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [registration, registration],
      resolveOccurrenceLifecycle: lifecycle,
      createInvocationContext,
    })).toThrow(/more than once/i);
  });

  it('admits only an exact current phase and returns every prepared and resolved outcome in request order', async () => {
    const subject = fixture();
    const signal = new AbortController().signal;

    await expect(subject.registry.supports({
      attachment: ATTACHMENT,
      phase: 'prepareForSend',
    })).resolves.toBe(true);
    await expect(subject.registry.supports({
      attachment: { pluginId: ATTACHMENT.pluginId, localId: 'other' },
      phase: 'prepareForSend',
    })).resolves.toBe(false);
    await expect(subject.registry.prepareForSend({
      attachment: ATTACHMENT,
      request: prepareRequest,
      signal,
    })).resolves.toEqual({
      attachments: [
        { instanceId: 'attachment-1', status: 'ready', value: { issueId: '42', prepared: true } },
        { instanceId: 'attachment-2', status: 'ready', value: { issueId: '43', prepared: true } },
      ],
    });
    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal,
    })).resolves.toEqual({
      attachments: [
        { instanceId: 'attachment-1', status: 'ready', context: 'Context for issue' },
        { instanceId: 'attachment-2', status: 'ready', context: 'Context for issue' },
      ],
    });
    await expect(subject.registry.afterMessageAccepted({
      attachment: ATTACHMENT,
      event: acceptedEvent,
      signal,
    })).resolves.toBeUndefined();
    expect(subject.createInvocationContext).toHaveBeenCalledTimes(3);
    expect(subject.createInvocationContext).toHaveBeenNthCalledWith(1, expect.objectContaining({
      attachment: ATTACHMENT,
      occurrenceId: '7',
      scope: { kind: 'session', sessionId: 'session-1' },
      signal: expect.any(AbortSignal),
      isCurrent: expect.any(Function),
    }));
    expect(subject.completedContexts).toHaveLength(3);
    for (const complete of subject.completedContexts) {
      expect(complete).toHaveBeenCalledTimes(1);
    }
  });

  it('resolves a Session turn through a V2-only attachment registration', async () => {
    const resolveForDispatchV2 = vi.fn(async (
      request: ComposerAttachmentResolveRequestV2,
      context: PluginScopedInvocationContextV1,
    ) => {
      expect(request).toEqual({
        scope: { kind: 'session', sessionId: resolveRequest.sessionId },
        localId: resolveRequest.localId,
        attachments: resolveRequest.attachments,
      });
      expect(context.scope).toEqual(request.scope);
      return {
        attachments: request.attachments.map(({ instanceId }) => ({
          instanceId, status: 'ready' as const, context: 'Session context',
        })),
      };
    });
    const subject = fixture({ resolveForDispatch: undefined, resolveForDispatchV2 });

    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      attachments: resolveRequest.attachments.map(({ instanceId }) => ({
        instanceId, status: 'ready', context: 'Session context',
      })),
    });
  });

  it('classifies a throwing Session attachment callback as a non-retryable plugin failure', async () => {
    const subject = fixture({
      resolveForDispatch: undefined,
      resolveForDispatchV2: async () => {
        throw new Error('plugin-internal fixture detail');
      },
    });

    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({
      code: 'composer_attachment_callback_failed',
      retryable: false,
      message: 'Composer attachment dispatch callback failed',
    });
  });

  it('uses only the V2 callback for detached execution and exposes no fabricated Session', async () => {
    const resolveForDispatchV2 = vi.fn(async (
      request: ComposerAttachmentResolveRequestV2,
      context: PluginScopedInvocationContextV1,
    ) => {
      expect(request.scope).toEqual({ kind: 'execution_run', executionRunId: 'run-1' });
      expect(context.scope).toEqual(request.scope);
      expect('session' in context).toBe(false);
      return {
        attachments: request.attachments.map((attachment) => ({
          instanceId: attachment.instanceId,
          status: 'ready' as const,
          context: `Detached context for ${attachment.key}`,
        })),
      };
    });
    const subject = fixture({
      resolveForDispatch: undefined,
      resolveForDispatchV2,
    });
    const request = {
      scope: { kind: 'execution_run', executionRunId: 'run-1' },
      localId: 'local-1',
      attachments: resolveRequest.attachments,
    } as const satisfies ComposerAttachmentResolveRequestV2;

    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      attachments: [
        { instanceId: 'attachment-1', status: 'ready', context: 'Detached context for issue' },
        { instanceId: 'attachment-2', status: 'ready', context: 'Detached context for issue' },
      ],
    });
    expect(resolveForDispatchV2).toHaveBeenCalledOnce();
    const legacy = fixture({ resolveForDispatchV2: undefined });
    await expect(legacy.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'composer_attachment_callback_unavailable' });
    expect(legacy.runtime.resolveForDispatch).not.toHaveBeenCalled();
    expect(subject.createInvocationContext).toHaveBeenCalledWith(expect.objectContaining({
      scope: { kind: 'execution_run', executionRunId: 'run-1' },
    }));
  });

  it('surfaces a failed post-acceptance callback through the plugin diagnostic owner', async () => {
    const failure = new Error('fixture post-acceptance failure');
    const subject = fixture({
      afterMessageAccepted: vi.fn(async () => {
        throw failure;
      }),
    });

    await expect(subject.registry.afterMessageAccepted({
      attachment: ATTACHMENT,
      event: acceptedEvent,
      signal: new AbortController().signal,
    })).rejects.toBe(failure);
    expect(subject.diagnostic).toHaveBeenCalledWith({
      code: 'plugin_composer_attachment_after_message_accepted_failed',
      severity: 'error',
      message: 'Composer attachment post-acceptance callback failed',
    });
  });

  it('fails closed before invoking an attachment callback for malformed input or a missing phase', async () => {
    const subject = fixture({ resolveForDispatch: undefined });
    const signal = new AbortController().signal;

    await expect(subject.registry.supports({
      attachment: ATTACHMENT,
      phase: 'resolveForDispatch',
    })).resolves.toBe(false);
    await expect(subject.registry.prepareForSend({
      attachment: ATTACHMENT,
      request: {
        ...prepareRequest,
        attachments: [{ ...prepareRequest.attachments[0]!, forged: true }],
      } as unknown as ComposerAttachmentPrepareRequestV1,
      signal,
    })).rejects.toMatchObject({ code: 'composer_attachment_request_invalid' });
    expect(subject.runtime.prepareForSend).not.toHaveBeenCalled();
    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal,
    })).rejects.toMatchObject({ code: 'composer_attachment_callback_unavailable' });
  });

  it('activates a dormant attachment plugin on first callback demand and not again', async () => {
    const runtime: ComposerAttachmentRuntime = {
      resolveForDispatch: vi.fn(async (request: ComposerAttachmentResolveRequestV1) => ({
        attachments: request.attachments.map((attachment) => ({
          instanceId: attachment.instanceId,
          status: 'ready' as const,
          context: `Context for ${attachment.key}`,
        })),
      })),
    };
    // The generation-owned array activation publishes into: a dormant plugin
    // contributes no entry until its exact attachment is demanded.
    const targetRegistrations: Array<{
      pluginId: string;
      occurrenceId: string;
      registration: Readonly<{
        family: 'composerAttachments';
        localId: string;
        value: ComposerAttachmentRuntime;
      }>;
    }> = [];
    const activateAttachmentOnDemand = vi.fn(async () => {
      targetRegistrations.push({
        pluginId: ATTACHMENT.pluginId,
        occurrenceId: '7',
        registration: Object.freeze({
          family: 'composerAttachments' as const,
          localId: ATTACHMENT.localId,
          value: runtime,
        }),
      });
    });
    const registry = createTargetComposerAttachmentRegistry({
      targetRegistrations,
      declaredAttachments: [{
        attachment: ATTACHMENT,
        title: 'Issue context',
        cardinality: 'many',
        valueSchema: { type: 'object' },
        runtime: { resolveForDispatch: true },
      }],
      resolveOccurrenceLifecycle: () => ({
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
      }),
      createInvocationContext: () => ({
        context: scopedInvocationContext(),
        complete() {},
      }),
      activateAttachmentOnDemand,
    });

    expect(registry.requires({ attachment: ATTACHMENT, phase: 'resolveForDispatch' })).toBe(true);
    await expect(registry.supports({
      attachment: ATTACHMENT,
      phase: 'resolveForDispatch',
    })).resolves.toBe(true);
    expect(activateAttachmentOnDemand).toHaveBeenCalledTimes(1);
    expect(activateAttachmentOnDemand).toHaveBeenCalledWith(ATTACHMENT);

    await expect(registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal: new AbortController().signal,
    })).resolves.toEqual({
      attachments: [
        { instanceId: 'attachment-1', status: 'ready', context: 'Context for issue' },
        { instanceId: 'attachment-2', status: 'ready', context: 'Context for issue' },
      ],
    });
    // An activated attachment is reached directly: every staged draft must not
    // re-enter the registry-wide demand refresh on the send path.
    expect(activateAttachmentOnDemand).toHaveBeenCalledTimes(1);
  });

  it('derives direct-versus-required lifecycle behavior from the static declaration, not callback presence', async () => {
    const registry = createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [],
      declaredAttachments: [{
        attachment: ATTACHMENT,
        title: 'Issue context',
        cardinality: 'many',
        valueSchema: { type: 'object' },
        runtime: { prepareForSend: true },
      }],
      resolveOccurrenceLifecycle: () => ({
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
      }),
      createInvocationContext: () => ({
        context: scopedInvocationContext(),
        complete() {},
      }),
    });

    expect(registry.isDeclared(ATTACHMENT)).toBe(true);
    expect(registry.requires({ attachment: ATTACHMENT, phase: 'prepareForSend' })).toBe(true);
    expect(registry.requires({ attachment: ATTACHMENT, phase: 'resolveForDispatch' })).toBe(false);
    await expect(registry.supports({
      attachment: ATTACHMENT,
      phase: 'prepareForSend',
    })).resolves.toBe(false);
    expect(registry.isDeclared({ pluginId: ATTACHMENT.pluginId, localId: 'missing' })).toBe(false);
  });

  it('admits only declaration-valid values, enforces cardinality, and stamps the declaration title', () => {
    const declaredAttachments = [{
      attachment: ATTACHMENT,
      title: { key: 'attachment.issue.title', fallback: 'Issue context' },
      cardinality: 'one',
      valueSchema: {
        type: 'object',
        properties: { issueId: { type: 'string' } },
        required: ['issueId'],
        additionalProperties: false,
      },
      preparedValueSchema: {
        type: 'object',
        properties: {
          issueId: { type: 'string' },
          prepared: { const: true },
        },
        required: ['issueId', 'prepared'],
        additionalProperties: false,
      },
    }] satisfies NonNullable<Parameters<typeof createTargetComposerAttachmentRegistry>[0]['declaredAttachments']>;
    const registry = createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [],
      declaredAttachments,
      resolveOccurrenceLifecycle: () => ({
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
      }),
      createInvocationContext: () => ({
        context: scopedInvocationContext(),
        complete() {},
      }),
    });
    const draft = {
      v: 1,
      instanceId: 'issue-1',
      attachment: ATTACHMENT,
      key: 'issue-42',
      value: { issueId: '42' },
      presentation: { label: 'Issue #42', typeLabel: 'Contexte du problème' },
    } as const satisfies ComposerAttachmentInputV1;

    expect(registry.admit({ phase: 'draft', attachments: [draft] })).toEqual([{
      ...draft,
      presentation: { label: 'Issue #42', typeLabel: 'Issue context' },
    }]);
    expect(() => registry.admit({
      phase: 'draft',
      attachments: [{ ...draft, value: { issueId: 42 } }],
    })).toThrow(expect.objectContaining({ code: 'composer_attachment_value_invalid' }));
    expect(() => registry.admit({
      phase: 'draft',
      attachments: [draft, { ...draft, instanceId: 'issue-2', key: 'issue-43' }],
    })).toThrow(expect.objectContaining({ code: 'composer_attachment_cardinality_invalid' }));
    expect(() => registry.admit({
      phase: 'prepared',
      attachments: [{ ...draft, value: { issueId: '42' } }],
    })).toThrow(expect.objectContaining({ code: 'composer_attachment_value_invalid' }));
    expect(registry.admit({
      phase: 'prepared',
      attachments: [{
        ...draft,
        value: { issueId: '42', prepared: true },
        presentation: { label: 'Issue #42 (prepared)', typeLabel: 'Contexte du problème' },
      }],
    })).toEqual([{
      ...draft,
      value: { issueId: '42', prepared: true },
      presentation: { label: 'Issue #42 (prepared)', typeLabel: 'Issue context' },
    }]);
  });

  it('keeps a validated staged-media draft intact until the SessionMedia finalizer replaces it', () => {
    const registry = createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [],
      declaredAttachments: [{
        attachment: ATTACHMENT,
        title: 'Issue context',
        cardinality: 'many',
        valueSchema: { type: 'object' },
      }],
      resolveOccurrenceLifecycle: () => ({
        isCurrent: () => true,
        retirementSignal: new AbortController().signal,
      }),
      createInvocationContext: () => ({
        context: scopedInvocationContext(),
        complete() {},
      }),
    });
    const stagedDraft = {
      v: 1,
      instanceId: 'image-1',
      attachment: ATTACHMENT,
      key: 'image-42',
      value: { issueId: '42' },
      presentation: { label: 'Image #42', typeLabel: 'Forged label' },
      content: {
        kind: 'stagedMedia',
        handle: {
          v: 1,
          id: 'stage-image-42',
          executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
          owner: ATTACHMENT,
          mediaKind: 'image',
          mimeType: 'image/png',
          name: 'image-42.png',
          sizeBytes: 42,
          sha256: 'a'.repeat(64),
        },
      },
    } as const satisfies ComposerAttachmentDraftV1;

    expect(registry.admit({
      phase: 'draft',
      attachments: [stagedDraft],
    })).toEqual([{
      ...stagedDraft,
      presentation: { label: 'Image #42', typeLabel: 'Issue context' },
    }]);
  });

  it('fences a retired direct declaration before schema admission without requiring a callback registration', () => {
    let current = true;
    const registry = createTargetComposerAttachmentRegistry({
      activateAttachmentOnDemand: async () => {},
      targetRegistrations: [],
      declaredAttachments: [{
        attachment: ATTACHMENT,
        title: 'Issue context',
        cardinality: 'many',
        valueSchema: { type: 'object' },
      }],
      resolveOccurrenceLifecycle: () => ({
        isCurrent: () => current,
        retirementSignal: new AbortController().signal,
      }),
      createInvocationContext: () => ({
        context: scopedInvocationContext(),
        complete() {},
      }),
    });
    const draft = {
      v: 1,
      instanceId: 'issue-stale-1',
      attachment: ATTACHMENT,
      key: 'issue-stale-42',
      value: { issueId: '42' },
      presentation: { label: 'Issue #42', typeLabel: 'Forged label' },
    } as const satisfies ComposerAttachmentInputV1;

    current = false;

    expect(() => registry.admit({ phase: 'draft', attachments: [draft] })).toThrow(
      expect.objectContaining({ code: 'plugin_generation_stale' }),
    );
  });

  it('rejects a schema-valid result that is not exactly correlated to the requested attachment instances', async () => {
    const subject = fixture({
      resolveForDispatch: vi.fn(async () => ({
        attachments: [{ instanceId: 'attachment-other', status: 'ready' as const }],
      })),
    });

    await expect(subject.registry.resolveForDispatch({
      attachment: ATTACHMENT,
      request: resolveRequest,
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'composer_attachment_result_mismatch' });
  });

  it('cancels on retirement and fences a late attachment result', async () => {
    const pending = deferred<ComposerAttachmentPrepareResultV1>();
    let observedSignal: AbortSignal | undefined;
    const subject = fixture({
      prepareForSend: vi.fn(async (_request, context) => {
        observedSignal = context.signal;
        return await pending.promise;
      }),
    });
    const prepare = subject.registry.prepareForSend({
      attachment: ATTACHMENT,
      request: prepareRequest,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(subject.runtime.prepareForSend).toHaveBeenCalledTimes(1));
    subject.retire();
    pending.resolve({
      attachments: prepareRequest.attachments.map((attachment) => ({
        instanceId: attachment.instanceId,
        status: 'ready' as const,
        value: attachment.value,
      })),
    });

    await expect(prepare).rejects.toMatchObject({ code: 'plugin_generation_stale' });
    expect(observedSignal?.aborted).toBe(true);
  });

  it('returns the typed abort result without invoking or leaking an unhandled rejection when already aborted', async () => {
    const subject = fixture();
    const cancellation = new AbortController();
    const onUnhandledRejection = vi.fn();
    cancellation.abort(new Error('caller cancelled before invocation'));
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      await expect(subject.registry.prepareForSend({
        attachment: ATTACHMENT,
        request: prepareRequest,
        signal: cancellation.signal,
      })).rejects.toMatchObject({ code: 'composer_attachment_not_current' });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(subject.runtime.prepareForSend).not.toHaveBeenCalled();
      expect(subject.createInvocationContext).not.toHaveBeenCalled();
      expect(onUnhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('accepts current attachment preparation after the former callback cutoff', async () => {
    vi.useFakeTimers();
    try {
      let observedSignal: AbortSignal | undefined;
      const pending = deferred<ComposerAttachmentPrepareResultV1>();
      const subject = fixture({
        prepareForSend: vi.fn(async (_request, context) => {
          observedSignal = context.signal;
          return await pending.promise;
        }),
      });
      const prepare = subject.registry.prepareForSend({
        attachment: ATTACHMENT,
        request: prepareRequest,
        signal: new AbortController().signal,
      });
      const outcome = prepare.then((value) => ({ value }), (error: unknown) => ({ error }));
      // Reaching the attachment runtime is asynchronous: it may have to
      // activate a dormant plugin before the callback can be invoked.
      await vi.advanceTimersByTimeAsync(0);
      expect(subject.runtime.prepareForSend).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(5_001);
      const result: ComposerAttachmentPrepareResultV1 = { attachments: prepareRequest.attachments.map(({ instanceId, value }) => ({ instanceId, status: 'ready', value })) };
      pending.resolve(result);

      await expect(outcome).resolves.toEqual({ value: result });
      expect(observedSignal?.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles a slow post-acceptance callback once without replaying its effect', async () => {
    vi.useFakeTimers();
    try {
      const completion = deferred<void>();
      const accepted: string[] = [];
      const subject = fixture({ afterMessageAccepted: async (event) => {
        accepted.push(event.localId);
        await completion.promise;
      } });
      const operation = subject.registry.afterMessageAccepted({ attachment: ATTACHMENT, event: acceptedEvent, signal: new AbortController().signal });
      await vi.advanceTimersByTimeAsync(5_001);
      expect(accepted).toEqual([acceptedEvent.localId]);
      completion.resolve();
      await expect(operation).resolves.toBeUndefined();
      expect(accepted).toEqual([acceptedEvent.localId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers composer attachment schema compilation until admission and shares one validator when preparedValueSchema is omitted', async () => {
    const jsonSchemaValidation = await import('@happier-dev/protocol/plugins/actions/json-schema-validation');
    const compileSpy = vi.spyOn(jsonSchemaValidation, 'compilePluginJsonSchema');
    try {
      const registry = createTargetComposerAttachmentRegistry({
        activateAttachmentOnDemand: async () => {},
        targetRegistrations: [],
        declaredAttachments: [
          {
            attachment: ATTACHMENT,
            title: 'Issue',
            cardinality: 'many',
            valueSchema: {
              type: 'object',
              required: ['issueId'],
              properties: { issueId: { type: 'string' } },
              additionalProperties: false,
            },
          },
          {
            attachment: { pluginId: 'acme.other', localId: 'unused-attachment' },
            title: 'Unused',
            cardinality: 'one',
            valueSchema: {
              type: 'object',
              required: ['unusedId'],
              properties: { unusedId: { type: 'string' } },
              additionalProperties: false,
            },
          },
          {
            attachment: { pluginId: 'acme.broken', localId: 'bad-schema' },
            title: 'Broken',
            cardinality: 'one',
            valueSchema: { type: 'not-a-json-schema-type' as unknown as 'object' },
          },
        ],
        resolveOccurrenceLifecycle: () => ({
          isCurrent: () => true,
          retirementSignal: new AbortController().signal,
        }),
        createInvocationContext: () => Object.freeze({
          context: scopedInvocationContext(),
          complete: () => {},
        }),
      });

      expect(registry.isDeclared(ATTACHMENT)).toBe(true);
      expect(registry.requires({ attachment: ATTACHMENT, phase: 'prepareForSend' })).toBe(false);
      expect(compileSpy).toHaveBeenCalledTimes(0);

      const draft = {
        v: 1,
        attachment: ATTACHMENT,
        instanceId: 'att-1',
        key: 'issue-42',
        presentation: { typeLabel: 'Client label', label: '#42' },
        value: { issueId: '42' },
      } as const satisfies ComposerAttachmentInputV1;
      const admittedDraft = registry.admit({ phase: 'draft', attachments: [draft] });
      expect(admittedDraft[0]?.presentation.typeLabel).toBe('Issue');
      expect(compileSpy).toHaveBeenCalledTimes(1);

      // Re-admitting draft or prepared without a distinct preparedValueSchema reuses the compiled validator.
      registry.admit({ phase: 'draft', attachments: [draft] });
      registry.admit({ phase: 'prepared', attachments: [draft] });
      expect(compileSpy).toHaveBeenCalledTimes(1);

      // Invalid values still fail closed.
      expect(() => registry.admit({
        phase: 'draft',
        attachments: [{ ...draft, value: { issueId: 123 } }],
      })).toThrow(/does not satisfy its declared schema/i);

      // Uncompilable declared schema still fails closed on admission.
      expect(() => registry.admit({
        phase: 'draft',
        attachments: [{
          v: 1,
          attachment: { pluginId: 'acme.broken', localId: 'bad-schema' },
          instanceId: 'bad-1',
          key: 'bad-key',
          presentation: { typeLabel: 'Broken', label: 'bad' },
          value: {},
        }],
      })).toThrow(/invalid declaration/i);
    } finally {
      compileSpy.mockRestore();
    }
  });
});
