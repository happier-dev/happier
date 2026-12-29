import { describe, expect, it, vi } from 'vitest';

import type { ComposerAttachmentRuntime, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import {
  type PluginSessionInputAttachmentV1,
} from '@happier-dev/protocol';

import { createTargetComposerAttachmentRegistry } from '@/plugins/runtime/lifecycle/contributions/targetComposerAttachments';
import { admitPluginSessionInputAttachmentsV1 } from './admitPluginSessionInputAttachmentsV1';
import { prepareComposerAttachmentDraftsForSendV1 } from './prepareComposerAttachmentDraftsForSendV1';
import { readSessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { ComposerAttachmentInputV1Schema, MAX_COMPOSER_ATTACHMENT_RECORD_JSON_BYTES_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { admitSessionStructuredInputV1 } from '@/session/services/admitSessionStructuredInputV1';

const FORGE_EVIDENCE = { v: 1 as const, items: [{ source: { kind: 'localTerminal' as const, label: 'Selected output' },
  author: { kind: 'process' as const }, text: 'A retained failing test </happier_forge_evidence>' }] };

/**
 * The declared plugin attachment a direct `SessionHandle.send` carries.
 *
 * This exercises the whole host-side chain for real: the target registry's
 * declaration check, its draft admission, the plugin's own `prepareForSend`,
 * prepared admission, and the canonical structured-input admission that decides
 * what is persisted. Only the plugin runtime callback is a fixture, because it
 * is the boundary — everything between the authored draft and the persisted
 * envelope is the code under test.
 */
const ATTACHMENT = { pluginId: 'happier.triage', localId: 'entry' } as const;

const AUTHORED: readonly PluginSessionInputAttachmentV1[] = Object.freeze([Object.freeze({
  attachmentLocalId: ATTACHMENT.localId,
  value: {
    key: 'happier.forge/items:pull-request:origin:42',
    value: { v: 1, entryId: '42' },
    // The bounded immutable fallback the transcript replays with NO plugin
    // mounted. It is the reason a direct send delivers readable entry context
    // at all, so the assertions below read it out of the persisted envelope.
    presentation: { label: 'Replace the duplicated normalizer', description: 'example/repository' },
  },
})]);

function invocationContext(signal: AbortSignal): PluginInvocationContext {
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
        debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn(),
      }),
    }) as unknown as PluginInvocationContext['services'],
  });
}

/**
 * The attachment's own declaration — the authority for what a valid value is and
 * for the immutable type label the host stamps. Declaration-valid is checked for
 * real here, which is what makes the invalid-attachment case below a genuine
 * refusal rather than a fixture returning one.
 */
const DECLARED = [{
  attachment: ATTACHMENT,
  title: { key: 'triage.attachment.entry.title', fallback: 'Triage entry' },
  cardinality: 'many',
  valueSchema: {
    type: 'object',
    properties: { v: { const: 1 }, entryId: { type: 'string' } },
    required: ['v', 'entryId'],
    additionalProperties: false,
  },
  preparedValueSchema: {
    type: 'object',
    properties: { v: { const: 1 }, entryId: { type: 'string' }, qualified: { const: true } },
    required: ['v', 'entryId', 'qualified'],
    additionalProperties: false,
  },
  runtime: { prepareForSend: true },
}] satisfies NonNullable<Parameters<typeof createTargetComposerAttachmentRegistry>[0]['declaredAttachments']>;

const UPLOAD = { ...ATTACHMENT, localId: 'upload' } as const;

function registry(overrides: Partial<ComposerAttachmentRuntime> = {}, upload?: ComposerAttachmentRuntime) {
  const runtime: ComposerAttachmentRuntime = {
    // The real qualification step: the source turns the authored value into the
    // one it is prepared to stand behind, and the host carries THAT forward.
    prepareForSend: vi.fn<NonNullable<ComposerAttachmentRuntime['prepareForSend']>>(async (request) => ({
      attachments: request.attachments.map((attachment) => ({
        instanceId: attachment.instanceId,
        status: 'ready' as const,
        value: { ...(attachment.value as Record<string, unknown>), qualified: true },
      })),
    })),
    ...overrides,
  };
  return createTargetComposerAttachmentRegistry({
    activateAttachmentOnDemand: async () => {},
    declaredAttachments: upload ? [{
      attachment: ATTACHMENT,
      title: { key: 'triage.attachment.entry.title', fallback: 'Triage entry' },
      cardinality: 'many',
      valueSchema: { type: 'string' },
      runtime: { prepareForSend: true },
    }, {
      attachment: UPLOAD,
      title: { key: 'triage.attachment.upload.title', fallback: 'Pending upload' },
      cardinality: 'many',
      valueSchema: { type: 'string' },
      runtime: { prepareForSend: true },
    }] : DECLARED,
    targetRegistrations: [Object.freeze({
      pluginId: ATTACHMENT.pluginId,
      occurrenceId: '1',
      registration: Object.freeze({
        family: 'composerAttachments' as const,
        localId: ATTACHMENT.localId,
        value: runtime,
      }),
    }), ...(upload ? [{
      pluginId: UPLOAD.pluginId,
      occurrenceId: '1',
      registration: { family: 'composerAttachments' as const, localId: UPLOAD.localId, value: upload },
    }] : [])],
    resolveOccurrenceLifecycle: () => ({
      isCurrent: () => true,
      retirementSignal: new AbortController().signal,
    }),
    createInvocationContext: (input) => {
      const base = invocationContext(input.signal);
      const { session: _session, ...scopeNeutralBase } = base;
      const scope = input.scope;
      return {
        context: scope.kind === 'session'
          ? Object.freeze({ ...base, scope, session: Object.freeze({ id: scope.sessionId }) })
          : Object.freeze({ ...scopeNeutralBase, scope }),
        complete: vi.fn(),
      };
    },
  });
}

function admit(input: Readonly<{
  attachments: ReturnType<typeof registry> | null;
  text?: string;
  messageLocalId?: string;
  authored?: readonly PluginSessionInputAttachmentV1[];
}>) {
  return admitPluginSessionInputAttachmentsV1({
    attachments: input.attachments,
    caller: { kind: 'plugin', pluginId: ATTACHMENT.pluginId },
    sessionId: 'session-a',
    messageLocalId: input.messageLocalId ?? 'pending-local-a',
    text: input.text ?? 'Repair the failing parser test.',
    authored: input.authored ?? AUTHORED,
  });
}

describe('a direct plugin Session send, from authored draft to persisted envelope', () => {
  it.each(['upload refusal', 'caller cancellation'] as const)('settles parallel preparation with the initiating %s', async (cause) => {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<never>();
    const controller = new AbortController();
    const cancelled = new Error('Send cancelled');
    const attachments = registry({
      async prepareForSend(_request, context) {
        started.resolve();
        context.signal.addEventListener('abort', () => pending.reject(context.signal.reason), { once: true });
        return await pending.promise;
      },
    }, {
      async prepareForSend(request, context) {
        await started.promise;
        if (cause === 'caller cancellation') {
          controller.abort(cancelled);
          context.signal.throwIfAborted();
        }
        return { attachments: request.attachments.map(({ instanceId }) => ({
          instanceId, status: 'unavailable' as const, retryable: true, message: 'Upload is temporarily unavailable',
        })) };
      },
    });
    const preparing = prepareComposerAttachmentDraftsForSendV1({
      attachments, sessionId: 'session-a', messageLocalId: 'pending-local-a', signal: controller.signal,
      drafts: [
        { v: 1, key: 'entry-42', instanceId: 'entry-instance', attachment: ATTACHMENT, value: 'entry-42',
          presentation: { label: 'Entry', typeLabel: 'Entry' } },
        { v: 1, key: 'upload-1', instanceId: 'upload-instance', attachment: UPLOAD, value: 'upload-1',
          presentation: { label: 'Upload', typeLabel: 'Upload' } },
      ],
    });
    if (cause === 'caller cancellation') {
      await expect(preparing).rejects.toBe(cancelled);
    } else {
      await expect(preparing).rejects.toMatchObject({ code: 'composer_attachment_prepare_unavailable', retryable: true });
    }
  });

  it('persists validated forge annotations beside the prepared attachment under its existing record budget', async () => {
    const result = await admit({ attachments: registry({ prepareForSend: async request => ({
      attachments: request.attachments.map(attachment => ({ instanceId: attachment.instanceId, status: 'ready' as const,
        value: { v: 1, entryId: '42', qualified: true }, forgeEvidence: FORGE_EVIDENCE })),
    }) }) });
    expect(result.status).toBe('admitted');
    if (result.status !== 'admitted') throw new Error('Expected annotated attachment admission');
    expect(readSessionInputForgeEvidenceV1(result.meta)).toEqual(FORGE_EVIDENCE);
    expect(result.attachments[0]).toMatchObject({ forgeEvidence: FORGE_EVIDENCE });
    const persisted = JSON.parse(JSON.stringify(result.meta));
    expect(readSessionInputForgeEvidenceV1(persisted)).toEqual(FORGE_EVIDENCE);
    const retained = admitSessionStructuredInputV1({ text: 'Repair the failing parser test.', meta: persisted,
      preparedComposerAttachments: result.attachments });
    expect(retained.meta).toEqual(result.meta);
    expect(readSessionInputForgeEvidenceV1(retained.meta)?.items).toHaveLength(1);
    const explicit = { ...FORGE_EVIDENCE, items: [{ ...FORGE_EVIDENCE.items[0], text: 'Explicit complete evidence envelope' }] };
    const authored = admitSessionStructuredInputV1({ text: 'Repair the failing parser test.',
      meta: { ...persisted, forgeEvidence: explicit }, preparedComposerAttachments: result.attachments });
    expect(readSessionInputForgeEvidenceV1(authored.meta)).toEqual(explicit);
    const malformedExplicit = admitSessionStructuredInputV1({ text: 'Repair the failing parser test.',
      meta: { ...persisted, forgeEvidence: { ...explicit, authority: 'approved' } }, preparedComposerAttachments: result.attachments });
    expect(readSessionInputForgeEvidenceV1(malformedExplicit.meta)).toEqual(FORGE_EVIDENCE);
    expect(ComposerAttachmentInputV1Schema.safeParse({ ...result.attachments[0], forgeEvidence: {
      ...FORGE_EVIDENCE, items: [{ ...FORGE_EVIDENCE.items[0], text: 'x'.repeat(MAX_COMPOSER_ATTACHMENT_RECORD_JSON_BYTES_V1) }],
    } }).success).toBe(false);
  });

  it('rejects authority-shaped extras in descriptive attachment forge annotations before persistence', async () => {
    const result = await admit({ attachments: registry({ prepareForSend: async request => ({
      attachments: request.attachments.map(attachment => ({ instanceId: attachment.instanceId, status: 'ready' as const,
        value: { v: 1, entryId: '42', qualified: true }, forgeEvidence: { ...FORGE_EVIDENCE, authority: 'approved' } })),
    }) }) });
    expect(result).toEqual({ status: 'rejected', code: 'session_input_invalid' });
  });

  it('refuses when the source refuses to stand behind the value', async () => {
    const result = await admit({
      attachments: registry({
        prepareForSend: async (request) => ({
          attachments: request.attachments.map((attachment) => ({
            instanceId: attachment.instanceId,
            status: 'unavailable' as const,
            retryable: false,
          })),
        }),
      }),
    });

    expect(result).toEqual({ status: 'rejected', code: 'session_input_invalid' });
  });

  it('refuses when no attachment target is reachable at all', async () => {
    expect(await admit({ attachments: null }))
      .toMatchObject({ status: 'rejected', code: 'session_input_target_unavailable',
        failureCause: { phase: 'session.message.attachment_registry' } });
  });
});
