import { mergeAbortSignals } from '../abortSignals.js';
import { mapWithConcurrency } from '../async/mapWithConcurrency.js';
import { HappierStructuredInputV1Schema, type StructuredImageInputV1 } from '../services/sessions.js';
import type { AgentSessionInputFilesService, AgentSessionVerifiedImageInput } from './context.js';

type VerifiedAgentImage = AgentSessionVerifiedImageInput & Readonly<{ base64: string }>;

const VERIFIED_AGENT_INPUT_IMAGE_CONCURRENCY = 4;

export type AgentInputImageUnavailableSendResult = {
  status: 'rejected';
  retryable: false;
  diagnostic: {
    code: 'browser_media_unavailable';
    message: string;
    severity: 'error';
  };
};

export class AgentInputImageUnavailableError extends Error {
  readonly code: AgentInputImageUnavailableSendResult['diagnostic']['code'] = 'browser_media_unavailable';
  readonly retryable: AgentInputImageUnavailableSendResult['retryable'] = false;

  constructor(cause: 'attachment' | 'model' = 'attachment') {
    super(cause === 'model'
      ? 'The selected model does not accept image attachments.'
      : 'The Session image attachment could not be verified.');
    this.name = 'AgentInputImageUnavailableError';
  }

  toSendResult(): AgentInputImageUnavailableSendResult {
    return {
      status: 'rejected',
      retryable: this.retryable,
      diagnostic: { code: this.code, message: this.message, severity: 'error' },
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
  options?: Readonly<{ signal?: AbortSignal; acceptsImageInput?: boolean }>,
): Promise<VerifiedAgentImage> {
  const verified = await inputFiles.readVerifiedImage(image, options);
  if (!verified) throw new AgentInputImageUnavailableError();
  const prefix = `data:${verified.mimeType};base64,`;
  if (!verified.url.startsWith(prefix)) throw new AgentInputImageUnavailableError();
  return { ...verified, base64: verified.url.slice(prefix.length) };
}

/** Resolve the entire attachment batch before the Agent can submit a prompt. */
export async function resolveVerifiedAgentInputImages(
  images: readonly StructuredImageInputV1[] | null | undefined,
  inputFiles: AgentSessionInputFilesService | undefined,
  options?: Readonly<{ signal?: AbortSignal; acceptsImageInput?: boolean }>,
): Promise<readonly VerifiedAgentImage[]> {
  if (images === null) throw new AgentInputImageUnavailableError();
  if (images?.length && options?.acceptsImageInput === false) {
    throw new AgentInputImageUnavailableError('model');
  }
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
