import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';
import {
  readAgentInputImageReferences,
  resolveVerifiedAgentInputImages,
  type AgentModelImageInput,
  type AgentSessionInputFilesService,
} from '@happier-dev/plugin-sdk/agents/runtime';

export async function buildAcpPromptContentBlocks(params: Readonly<{
  inputFiles: AgentSessionInputFilesService;
  text: string;
  structuredInput?: unknown;
  acceptsImageInput: boolean;
  modelImageInput?: AgentModelImageInput;
  signal?: AbortSignal;
}>): Promise<readonly ContentBlock[]> {
  const images = await resolveVerifiedAgentInputImages(
    readAgentInputImageReferences(params.structuredInput),
    params.inputFiles,
    { acceptsImageInput: params.acceptsImageInput, modelImageInput: params.modelImageInput, signal: params.signal },
  );
  const blocks: ContentBlock[] = [];
  if (params.text.length > 0) blocks.push({ type: 'text', text: params.text });
  for (const { base64, mimeType } of images) {
    blocks.push({ type: 'image', data: base64, mimeType });
  }
  return Object.freeze(blocks);
}
