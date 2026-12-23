import { isHappierSessionTitleInstructionEchoV1 } from '../prompts/sessionTitleInstructionsV1.js';
import { ProviderSessionInfoV1Schema } from './providerSessionInfoV1.js';

/** Whether the Session already has a title that automatic initialization must preserve. */
export function hasSessionTitleInMetadata(sessionMetadata: unknown): boolean {
  const metadata = sessionMetadata && typeof sessionMetadata === 'object' && !Array.isArray(sessionMetadata)
    ? sessionMetadata as Record<string, unknown>
    : null;
  const summary = metadata?.summary;
  const summaryText = summary && typeof summary === 'object' && !Array.isArray(summary) && 'text' in summary
    ? summary.text
    : null;
  // A native preview could have filled summary.text before echo filtering was added.
  if (typeof summaryText === 'string' && summaryText.trim() && !isHappierSessionTitleInstructionEchoV1(summaryText)) return true;
  const legacyName = metadata?.name;
  return typeof legacyName === 'string' && legacyName.trim().length > 0;
}

/** Interpret a literal title directive in the first line of a new session's message. */
export function readFirstMessageTitle(text: string): { title: string; body: string } | null {
  const newline = text.indexOf('\n');
  const line = newline < 0 ? text : text.slice(0, newline);
  const title = /^TITLE:[ \t]+(.*)$/.exec(line.trimEnd())?.[1]?.trim();
  if (!title) return null;
  const body = newline < 0 ? '' : text.slice(newline + 1);
  return { title, body: body.trim() ? body : '' };
}

export function createSessionTitleMetadataUpdater(params: Readonly<{ title: string; updatedAt?: number }>) {
  const updatedAt = params.updatedAt ?? Date.now();
  return <T extends object>(metadata: T) => ({
    ...metadata,
    summary: { text: params.title, updatedAt },
  });
}

/** A first-input directive can replace the native preview, while an authored rename survives retry. */
export function createFirstMessageTitleMetadataUpdater(title: string, updatedAt = Date.now()) {
  const writeTitle = createSessionTitleMetadataUpdater({ title, updatedAt });
  return <T extends Readonly<{ summary?: { text: string; updatedAt?: number }; providerSessionInfoV1?: unknown }>>(metadata: T): T => {
    if (hasSessionTitleInMetadata(metadata)) {
      const provider = ProviderSessionInfoV1Schema.safeParse(metadata.providerSessionInfoV1);
      const summary = metadata.summary;
      if (!provider.success || !summary || summary.text !== provider.data.title
        || summary.updatedAt !== provider.data.observedAt) return metadata;
    }
    return writeTitle(metadata);
  };
}
