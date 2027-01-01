import { asRecord, normalizeString } from '../server/openCodeParsing';
import type { Metadata } from '@/api/types';

export const openCodeThinkingOptionId = 'reasoning_effort';

export function readExplicitOpenCodeModelId(modelId: string | undefined): string | undefined {
  const value = modelId?.trim();
  return value && value !== 'default' ? value : undefined;
}

type SessionModelOptions = NonNullable<
  NonNullable<NonNullable<Metadata['sessionModelsV1']>['availableModels']>[number]['modelOptions']
>;

function variantSupportsReasoningEffort(raw: unknown): boolean {
  const rec = asRecord(raw);
  if (!rec) return false;
  const reasoningEffort = normalizeString((rec as any).reasoningEffort);
  if (reasoningEffort) return true;
  // Some variants express thinking budget (e.g. Anthropic "thinking") instead of reasoningEffort.
  const thinking = (rec as any).thinking;
  if (thinking && typeof thinking === 'object' && !Array.isArray(thinking)) return true;
  return false;
}

function formatVariantName(raw: string): string {
  const id = raw.trim();
  const lower = id.toLowerCase();
  if (lower === 'low') return 'Low';
  if (lower === 'medium') return 'Medium';
  if (lower === 'high') return 'High';
  if (lower === 'max') return 'Max';
  if (lower === 'minimal') return 'Minimal';
  if (id.length === 0) return id;
  return id.slice(0, 1).toUpperCase() + id.slice(1);
}

function sortVariantIds(ids: ReadonlyArray<string>): string[] {
  const preferred = ['minimal', 'low', 'medium', 'high', 'max', 'xhigh'];
  const preferredIndex = new Map(preferred.map((v, idx) => [v, idx]));
  return [...ids].sort((a, b) => {
    const ai = preferredIndex.get(a.toLowerCase());
    const bi = preferredIndex.get(b.toLowerCase());
    if (ai !== undefined && bi !== undefined) return ai - bi;
    if (ai !== undefined) return -1;
    if (bi !== undefined) return 1;
    return a.localeCompare(b);
  });
}

export function buildOpenCodeThinkingModelOptionsFromVariants(
  variantsRaw: unknown,
  currentValueCandidate: string | null,
): SessionModelOptions | null {
  const variants = asRecord(variantsRaw);
  const variantIds = Array.isArray(variantsRaw)
    ? [...new Set(variantsRaw.flatMap((rawVariant) => {
        const variant = asRecord(rawVariant);
        const id = normalizeString(variant?.id);
        return id ? [id] : [];
      }))]
    : variants
      ? Object.keys(variants).filter((key) => variantSupportsReasoningEffort(variants[key]))
      : [];
  if (variantIds.length === 0) return null;

  const sorted = sortVariantIds(variantIds);
  const currentValue =
    currentValueCandidate && sorted.includes(currentValueCandidate)
      ? currentValueCandidate
      : sorted.includes('medium')
        ? 'medium'
        : sorted.includes('high')
          ? 'high'
          : sorted[0] ?? 'medium';

  return [{
    // Keep the id consistent across providers; OpenCode maps this to its provider-native `variant`.
    id: openCodeThinkingOptionId,
    name: 'Thinking',
    type: 'select',
    currentValue,
    options: sorted.map((id) => ({ value: id, name: formatVariantName(id) })),
  }];
}
