import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { mergeAbortSignals } from '../abortSignals.js';
import { mapWithConcurrency } from '../async/mapWithConcurrency.js';
import { HappierStructuredInputV1Schema, type StructuredImageInputV1 } from '../services/sessions.js';
import type { AgentSessionInputFilesService, AgentSessionVerifiedImageInput } from './context.js';
import type { AgentSessionProviderBinding } from './session.js';

export type AgentModelImageInput = NonNullable<AgentSessionProviderBinding['model']['capabilities']>['imageInput'];

type AgentImageAdmission = Readonly<{ acceptsImageInput?: boolean; modelImageInput?: AgentModelImageInput }>;

type VerifiedAgentImage = AgentSessionVerifiedImageInput & Readonly<{ base64: string }>;

const VERIFIED_AGENT_INPUT_IMAGE_CONCURRENCY = 4;

export type AgentInputImageUnavailableSendResult = {
  status: 'rejected';
  retryable: false;
  diagnostic: {
    code: 'browser_media_unavailable';
    message: string;
    severity: 'error';
    details?: { failureCause: NonNullable<SessionRuntimeIssueV1['failureCause']> };
  };
};

export class AgentInputImageUnavailableError extends Error {
  readonly code: AgentInputImageUnavailableSendResult['diagnostic']['code'] = 'browser_media_unavailable';
  readonly retryable: AgentInputImageUnavailableSendResult['retryable'] = false;

  constructor(private readonly unavailableFor: 'attachment' | 'model' = 'attachment') {
    super(unavailableFor === 'model'
      ? 'The selected model does not accept image attachments.'
      : 'The Session image attachment could not be verified.');
    this.name = 'AgentInputImageUnavailableError';
  }

  toSendResult(): AgentInputImageUnavailableSendResult {
    return {
      status: 'rejected',
      retryable: this.retryable,
      diagnostic: {
        code: this.code, message: this.message, severity: 'error',
        ...(this.unavailableFor === 'model' ? { details: { failureCause: {
          phase: 'turn_start', failureReason: 'unknown', code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE, retryable: false,
        } } } : {}),
      },
    };
  }
}

/** Other Agent-specific structured payloads may omit the shared image envelope. */
export function readAgentInputImageReferences(value: unknown): readonly StructuredImageInputV1[] | null {
  if (!value || typeof value !== 'object' || !('imageInputs' in value)) return [];
  const parsed = HappierStructuredInputV1Schema.safeParse(value);
  return parsed.success ? parsed.data.imageInputs ?? [] : null;
}

async function resolveVerifiedAgentInputImage(
  image: StructuredImageInputV1,
  inputFiles: AgentSessionInputFilesService,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<VerifiedAgentImage> {
  const verified = await inputFiles.readVerifiedImage(image, options);
  if (!verified) throw new AgentInputImageUnavailableError();
  const prefix = `data:${verified.mimeType};base64,`;
  if (!verified.url.startsWith(prefix)) throw new AgentInputImageUnavailableError();
  return { ...verified, base64: verified.url.slice(prefix.length) };
}

export function assertAgentModelAcceptsImageInput(
  images: readonly StructuredImageInputV1[] | null | undefined,
  options?: AgentImageAdmission,
): void {
  if (images?.length && (options?.acceptsImageInput === false || options?.modelImageInput === 'unsupported')) {
    throw new AgentInputImageUnavailableError('model');
  }
}

/** Resolve the entire attachment batch before the Agent can submit a prompt. */
export async function resolveVerifiedAgentInputImages(
  images: readonly StructuredImageInputV1[] | null | undefined,
  inputFiles: AgentSessionInputFilesService | undefined,
  options?: AgentImageAdmission & Readonly<{ signal?: AbortSignal }>,
): Promise<readonly VerifiedAgentImage[]> {
  if (images === null) throw new AgentInputImageUnavailableError();
  assertAgentModelAcceptsImageInput(images, options);
  if (!images?.length) return [];
  if (typeof inputFiles?.readVerifiedImage !== 'function') {
    throw new AgentInputImageUnavailableError();
  }
  options?.signal?.throwIfAborted();
  if (images.length === 1) {
    return [await resolveVerifiedAgentInputImage(images[0]!, inputFiles, options)];
  }
  const batchAbort = new AbortController();
  const merged = mergeAbortSignals([options?.signal, batchAbort.signal]);
  const readOptions = options ? { ...options, signal: merged.signal } : { signal: merged.signal };
  let firstFailure: unknown;
  let hasFirstFailure = false;
  try {
    return await mapWithConcurrency(
      images,
      VERIFIED_AGENT_INPUT_IMAGE_CONCURRENCY,
      async (image) => {
        try {
          return await resolveVerifiedAgentInputImage(image, inputFiles, readOptions);
        } catch (error) {
          if (!hasFirstFailure) {
            hasFirstFailure = true;
            firstFailure = error;
            batchAbort.abort(error);
          }
          throw error;
        }
      },
      { signal: merged.signal },
    );
  } catch (error) {
    if (hasFirstFailure) throw firstFailure;
    throw error;
  } finally {
    merged.dispose();
  }
}
