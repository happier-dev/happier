import { HappierStructuredInputV1Schema, type StructuredImageInputV1 } from '../services/sessions.js';
import type { AgentSessionInputFilesService, AgentSessionVerifiedImageInput } from './context.js';

type VerifiedAgentImage = AgentSessionVerifiedImageInput & Readonly<{ base64: string }>;

export class AgentInputImageUnavailableError extends Error {
  readonly code: 'browser_media_unavailable' = 'browser_media_unavailable';
  readonly retryable: false = false;

  constructor() {
    super('The Session image attachment could not be verified.');
    this.name = 'AgentInputImageUnavailableError';
  }
}

/** Other Agent-specific structured payloads may omit the shared image envelope. */
export function readAgentInputImageReferences(value: unknown): readonly StructuredImageInputV1[] | null {
  if (!value || typeof value !== 'object' || !('imageInputs' in value)) return [];
  const parsed = HappierStructuredInputV1Schema.safeParse(value);
  return parsed.success ? parsed.data.imageInputs ?? [] : null;
}

/** Resolve the entire attachment batch before the Agent can submit a prompt. */
export async function resolveVerifiedAgentInputImages(
  images: readonly StructuredImageInputV1[] | null | undefined,
  inputFiles: AgentSessionInputFilesService | undefined,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<readonly VerifiedAgentImage[]> {
  if (images === null) throw new AgentInputImageUnavailableError();
  const resolved: VerifiedAgentImage[] = [];
  for (const image of images ?? []) {
    const verified = await inputFiles?.readVerifiedImage(image, options);
    if (!verified) throw new AgentInputImageUnavailableError();
    const prefix = `data:${verified.mimeType};base64,`;
    if (!verified.url.startsWith(prefix)) throw new AgentInputImageUnavailableError();
    resolved.push({ ...verified, base64: verified.url.slice(prefix.length) });
  }
  return resolved;
}
