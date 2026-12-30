import { isUnattributedUsageAgentId } from '@happier-dev/protocol/usage/usageFormatting';

import { normalizeBundledAgentRoutingId } from './agentRoutingIdentity.js';
import { BUNDLED_AGENT_PRESENTATION } from './generated/bundledAgentPresentation.js';

export type BundledAgentPresentation = Readonly<{
    name: string;
    identityColor: Readonly<{ light: string; dark: string }> | null;
}>;

export function readBundledAgentPresentation(agentId: string): BundledAgentPresentation | null {
    return Object.hasOwn(BUNDLED_AGENT_PRESENTATION, agentId) ? BUNDLED_AGENT_PRESENTATION[agentId]! : null;
}

/** Declared catalog presentation, including contributed Agent containers. */
export function readConcreteAgentPresentation(agentId: string): BundledAgentPresentation | null {
    return readBundledAgentPresentation(agentId);
}

/** Readable fallback for an open Agent id when no admitted catalog title exists. */
export function formatAgentLikeIdForDisplay(id: string | null | undefined): string {
    const trimmed = String(id ?? '').trim();
    if (!trimmed) return 'Unknown Backend';
    const presentation = readBundledAgentPresentation(trimmed);
    if (presentation) return presentation.name;
    const tokens = trimmed
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[.\-_\s]+/)
        .map(token => token.trim())
        .filter(Boolean);
    return tokens.length > 0
        ? tokens.map(token => token.charAt(0).toUpperCase() + token.slice(1)).join(' ')
        : 'Unknown Backend';
}

/** Shared neutral for an Agent without an admitted identity hue, or a folded Other series. */
export function getNeutralAgentIdentityColor(theme: Readonly<{ dark: boolean }>): string {
    return theme.dark ? '#6C625D' : '#A3A3A8';
}

/**
 * Hues for named Agents the catalog draws without an identity hue (USAGE-ACCEPT 1121 #2). They sit in the gaps
 * between the catalog's Agent hues (orange, blue, green, indigo, pink) and stay clear of amber and rose, which mean
 * "needs you" and "failed"; a leading hue-less Agent must not read as Pi's pink. Light steps are deep enough for
 * white paper; dark steps lift for the dark card.
 */
const AGENT_DISPLAY_FALLBACK_HUES: readonly Readonly<{ light: string; dark: string }>[] = [
    { light: '#6f8f1a', dark: '#9bb540' }, // olive
    { light: '#9a5f33', dark: '#c08a5c' }, // umber
    { light: '#0e8fa3', dark: '#3cb3c6' }, // cyan
    { light: '#8e4585', dark: '#b67aac' }, // plum (darker and greyer than Pi's pink)
    { light: '#7d3fb0', dark: '#c48ae8' }, // violet
];

function agentDisplayFallbackSlot(agentId: string): number {
    let hash = 0;
    for (let index = 0; index < agentId.length; index += 1) hash = (hash * 31 + agentId.charCodeAt(index)) >>> 0;
    return hash % AGENT_DISPLAY_FALLBACK_HUES.length;
}

/** One member of a surface's Agent population: its weight is its share of the surface, larger first. */
export type AgentDisplayPopulationMember = string | Readonly<{ agentId: string; weight: number | null }>;

/**
 * The colour every surface draws an Agent in: its identity hue when the catalog declares one, otherwise a fallback
 * hue handed out once in the population's rank order (largest weight first, id as tie-break), so the result never
 * depends on listing order. Qualified bundled spellings count as their routing id. Unattributed usage and an unranked unknown keep the neutral; once the fallback hues are
 * taken, the host's ramp (`overflow`, zero-based within the overflow Agents) colours the long tail.
 */
export function createAgentDisplayColors(input: Readonly<{
    dark: boolean;
    population: Iterable<AgentDisplayPopulationMember>;
    /** The admitted identity hue for this theme, or null. Defaults to the bundled catalog. */
    identityColor?: (agentId: string) => string | null;
    overflow: (index: number) => string;
}>): (agentId: string) => string {
    const mode = input.dark ? 'dark' : 'light';
    const neutral = getNeutralAgentIdentityColor(input);
    const identity = input.identityColor
        ?? ((agentId: string) => readConcreteAgentPresentation(agentId)?.identityColor?.[mode] ?? null);
    const weights = new Map<string, number>();
    for (const member of input.population) {
        const id = normalizeBundledAgentRoutingId(typeof member === 'string' ? member : member.agentId);
        const weight = typeof member === 'string' ? 0 : member.weight ?? 0;
        weights.set(id, Math.max(weights.get(id) ?? 0, weight));
    }
    const ranked = [...weights.keys()].sort((left, right) =>
        (weights.get(right)! - weights.get(left)!) || (left < right ? -1 : left > right ? 1 : 0));
    const assigned = new Map<string, string>();
    const taken = new Set<number>();
    let overflowIndex = 0;
    for (const id of ranked) {
        if (isUnattributedUsageAgentId(id)) continue;
        let color = identity(id);
        if (color === null) {
            let slot = agentDisplayFallbackSlot(id);
            while (taken.has(slot) && taken.size < AGENT_DISPLAY_FALLBACK_HUES.length) slot = (slot + 1) % AGENT_DISPLAY_FALLBACK_HUES.length;
            if (taken.has(slot)) color = input.overflow(overflowIndex++);
            else {
                taken.add(slot);
                color = AGENT_DISPLAY_FALLBACK_HUES[slot]![mode];
            }
        }
        assigned.set(id, color);
    }
    return (rawAgentId) => {
        const agentId = normalizeBundledAgentRoutingId(rawAgentId);
        const known = assigned.get(agentId);
        if (known !== undefined) return known;
        if (isUnattributedUsageAgentId(agentId)) return neutral;
        return identity(agentId) ?? AGENT_DISPLAY_FALLBACK_HUES[agentDisplayFallbackSlot(agentId)]![mode];
    };
}
