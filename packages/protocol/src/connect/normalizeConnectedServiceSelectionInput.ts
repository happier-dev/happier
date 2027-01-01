import { isRecord } from '../inputs/inputRecords.js';
import { parseConnectedServicesLaunchAuth } from './resolveConnectedServicesLaunchAuthV1.js';
import {
    ConnectedServiceAuthGroupIdSchema,
    ConnectedServiceBindingsV2IngressSchema,
    ConnectedServiceBindingsV2Schema,
    ConnectedServiceProfileIdSchema,
    readBuiltInLegacyConnectedAccountServiceKeyIngress,
    type ConnectedServiceBindingSelectionV2,
    type ConnectedServiceBindingsV2,
    type ConnectedAccountServiceKey,
} from './connectedServiceBindings.js';

/**
 * Agent-friendly connected-services selection normalizer — the ONE boundary that turns the simple
 * forms an agent naturally reaches for into canonical V2 bindings. This is
 * the canonical contract shared with remote-dev (kept aligned; see F4).
 *
 * Accepted input (any of):
 *  - `undefined` → no explicit selection; launch admission decides attached
 *    inheritance or independent Account defaults, rather than this normalizer.
 *  - `"native"` / `null` → explicitly suppress all connected-service inheritance for this run.
 *  - a string token, or an array of string tokens, each one of:
 *      - `"<serviceId>"`                     → the NAMED service's account default. This is an
 *                                              explicit per-service intent: it is REPRESENTED in
 *                                              {@link NormalizeConnectedServiceSelectionResult.defaultServiceIds},
 *                                              never silently dropped. Resolving it to a concrete
 *                                              binding requires account settings, so it happens in a
 *                                              settings-aware consumer (see the run-start policy below).
 *      - `"<serviceId>:<profileId>"`         → pin the run to that connected profile. `profileId` may
 *                                              itself contain `:` (e.g. `work:us`); the entire suffix
 *                                              after the service prefix is preserved.
 *      - `"<serviceId>:profile:<profileId>"` → pin the run to that connected profile (explicit).
 *      - `"<serviceId>:group:<groupId>"`     → bind to that account pool/group (auto-rotates when the
 *                                              pool has autoSwitch enabled). Group ids are strict and
 *                                              never contain `:`.
 *      - `"cs:<serviceId>:profile:<profileId>"` or `"cs:<serviceId>:group:<groupId>"` → the same explicit pins.
 *      - `"<serviceId>:native"`              → opt out for that service; use its native auth.
 *  - a full `{ v: 2, bindingsByServiceId: { ... } }` object (the canonical power form).
 *
 * Malformed input is rejected with a typed error naming the valid forms — never silently dropped.
 * The result carries `bindings` (explicit pins) alongside `defaultServiceIds` (services asking for
 * their stored account default). The three previously-conflated states — "no selection supplied",
 * "a named service wants its account default", and "no explicit binding" — are now distinct.
 */

export type NormalizeConnectedServiceSelectionResult =
    | Readonly<{
        ok: true;
        bindings: ConnectedServiceBindingsV2 | null | undefined;
        /** Services whose bare token requested their stored account default (explicit per-service intent). */
        defaultServiceIds: readonly ConnectedAccountServiceKey[];
    }>
    | Readonly<{ ok: false; error: string }>;

export type NormalizeConnectedServiceSelectionForRunStartResult =
    | Readonly<{ ok: true; bindings: ConnectedServiceBindingsV2 | null | undefined }>
    | Readonly<{ ok: false; error: string }>;

export const CONNECTED_SERVICE_SELECTION_VALID_FORMS =
    'Valid forms: "native" (use no connected services), "<serviceId>" (account default), "<serviceId>:<profileId>", '
    + '"<serviceId>:profile:<profileId>", "<serviceId>:group:<groupId>", "<serviceId>:native", '
    + '"cs:<serviceId>:profile:<id>", "cs:<serviceId>:group:<id>", '
    + 'an array of those, or a full { v: 2, bindingsByServiceId: {...} } object. '
    + 'serviceId is e.g. "openai-codex".';

function invalid(reason: string): Readonly<{ ok: false; error: string }> {
    return { ok: false, error: `${reason} ${CONNECTED_SERVICE_SELECTION_VALID_FORMS}` };
}

type SelectionVariant =
    | Readonly<{ kind: 'default' }>
    | Readonly<{ kind: 'binding'; binding: ConnectedServiceBindingSelectionV2 }>;

type TokenParse =
    | Readonly<{ ok: true; serviceId: ConnectedAccountServiceKey; variant: SelectionVariant }>
    | Readonly<{ ok: false; error: string }>;

function parseSelectionToken(rawToken: string): TokenParse {
    let token = rawToken.trim();
    if (!token) return invalid('Empty connected-services selection.');
    if (token.startsWith('cs:')) {
        try {
            const intent = parseConnectedServicesLaunchAuth(token);
            if (intent.kind !== 'connected' || !intent.serviceId || !intent.selection) {
                return invalid(`"${token}" must name a service and a profile or group.`);
            }
            token = `${intent.serviceId}:${intent.selection}:${intent.id}`;
        } catch {
            return invalid(`Invalid connected-services selection "${token}".`);
        }
    }

    // Preserve the ENTIRE remaining suffix as the value: only the service prefix and an optional
    // recognised kind keyword are consumed. profileId legally contains ':' — group ids never do.
    const parts = token.split(':');
    const serviceIdRaw = (parts[0] ?? '').trim();
    const serviceId = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceIdRaw);
    if (!serviceId) {
        return invalid(`Unknown connected service id "${serviceIdRaw}".`);
    }

    // "<serviceId>" → the named service's account default (explicit per-service intent).
    if (parts.length === 1) {
        return { ok: true, serviceId, variant: { kind: 'default' } };
    }

    const kindOrProfile = (parts[1] ?? '').trim();

    if (parts.length === 2) {
        if (kindOrProfile === 'native') {
            return { ok: true, serviceId, variant: { kind: 'binding', binding: { source: 'native' } } };
        }
        if (kindOrProfile === 'group') return invalid(`"${serviceId}:group" is missing a group id.`);
        if (kindOrProfile === 'profile') return invalid(`"${serviceId}:profile" is missing a profile id.`);
        // "<serviceId>:<profileId>"
        const profileParsed = ConnectedServiceProfileIdSchema.safeParse(kindOrProfile);
        if (!profileParsed.success) return invalid(`Invalid profile id "${kindOrProfile}".`);
        return {
            ok: true,
            serviceId,
            variant: { kind: 'binding', binding: { source: 'connected', selection: 'profile', profileId: profileParsed.data } },
        };
    }

    // parts.length >= 3
    if (kindOrProfile === 'group') {
        // Group ids are strict and never contain ':' — exactly one value segment is allowed.
        if (parts.length > 3) return invalid(`Invalid group id "${parts.slice(2).join(':')}" (group ids cannot contain ":").`);
        const groupValue = (parts[2] ?? '').trim();
        const groupParsed = ConnectedServiceAuthGroupIdSchema.safeParse(groupValue);
        if (!groupParsed.success) return invalid(`Invalid group id "${groupValue}".`);
        return {
            ok: true,
            serviceId,
            variant: { kind: 'binding', binding: { source: 'connected', selection: 'group', groupId: groupParsed.data } },
        };
    }

    // Either an explicit "<serviceId>:profile:<profileId>" or a colon-bearing shorthand
    // "<serviceId>:<profileId>" — in both cases the whole remaining suffix is the profile id.
    const profileValue = kindOrProfile === 'profile' ? parts.slice(2).join(':') : parts.slice(1).join(':');
    const profileParsed = ConnectedServiceProfileIdSchema.safeParse(profileValue);
    if (!profileParsed.success) return invalid(`Invalid profile id "${profileValue}".`);
    return {
        ok: true,
        serviceId,
        variant: { kind: 'binding', binding: { source: 'connected', selection: 'profile', profileId: profileParsed.data } },
    };
}

function normalizeTokens(tokens: readonly string[]): NormalizeConnectedServiceSelectionResult {
    const bindingsByServiceId: Record<string, ConnectedServiceBindingSelectionV2> = {};
    const defaultServiceIds: ConnectedAccountServiceKey[] = [];
    const seen = new Set<string>();

    for (const rawToken of tokens) {
        const parsed = parseSelectionToken(rawToken);
        if (!parsed.ok) return parsed;
        // Duplicate detection runs on the parsed selection BEFORE resolution, so a bare token and an
        // explicit token for the same service (any order) are rejected rather than silently merged.
        if (seen.has(parsed.serviceId)) {
            return invalid(`Duplicate selection for service "${parsed.serviceId}".`);
        }
        seen.add(parsed.serviceId);
        if (parsed.variant.kind === 'default') {
            defaultServiceIds.push(parsed.serviceId);
            continue;
        }
        bindingsByServiceId[parsed.serviceId] = parsed.variant.binding;
    }

    let bindings: ConnectedServiceBindingsV2 | undefined;
    if (Object.keys(bindingsByServiceId).length > 0) {
        const parsed = ConnectedServiceBindingsV2Schema.safeParse({ v: 2, bindingsByServiceId });
        if (!parsed.success) return invalid('Invalid connected-services selection.');
        bindings = parsed.data;
    }
    return { ok: true, bindings, defaultServiceIds };
}

export function normalizeConnectedServiceSelectionInput(
    input: unknown,
): NormalizeConnectedServiceSelectionResult {
    if (input === undefined) {
        return { ok: true, bindings: undefined, defaultServiceIds: [] };
    }

    if (input === null) {
        return { ok: true, bindings: null, defaultServiceIds: [] };
    }

    if (typeof input === 'string') {
        if (input.trim() === 'native') {
            return { ok: true, bindings: null, defaultServiceIds: [] };
        }
        return normalizeTokens([input]);
    }

    if (Array.isArray(input)) {
        if (input.some((entry) => typeof entry !== 'string')) {
            return invalid('Connected-services array entries must be strings.');
        }
        return normalizeTokens(input as string[]);
    }

    if (typeof input === 'object') {
        // Canonical power form: a full bindings object.
        const canonical = ConnectedServiceBindingsV2IngressSchema.safeParse(input);
        if (canonical.success) {
            return { ok: true, bindings: canonical.data, defaultServiceIds: [] };
        }
        return invalid('Invalid connected-services object.');
    }

    return invalid('Unsupported connected-services selection type.');
}

/**
 * Boundary policy for run-start consumers (execution.run.start, subagents.delegate/plan, voice_agent.start,
 * the manual execution-run tool) that lack account settings and therefore cannot resolve a per-service
 * default to a concrete binding at this layer.
 *
 * - Explicit-only or empty selections pass through unchanged.
 * - A PURE per-service-default selection (bare tokens only) yields `bindings: undefined`, deferring to
 *   the downstream, settings-aware account-defaulting owner (the documented "account default" contract).
 * - A MIXED selection (a bare default token alongside explicit pins for other services) FAILS CLOSED:
 *   honoring the bare service's account default here would require a per-service default merge that this
 *   settings-less boundary cannot perform, and silently dropping it selected the wrong account (RO-F5).
 *   The caller is told to omit the field for all-defaults or to pin every service explicitly.
 */
export function normalizeConnectedServiceSelectionForRunStart(
    input: unknown,
): NormalizeConnectedServiceSelectionForRunStartResult {
    const normalized = normalizeConnectedServiceSelectionInput(input);
    if (!normalized.ok) return normalized;
    if (normalized.defaultServiceIds.length > 0 && normalized.bindings) {
        return invalid(
            `A bare service default token [${normalized.defaultServiceIds.join(', ')}] cannot be combined with `
            + 'explicit connected-service selections for other services in the same request.',
        );
    }
    return { ok: true, bindings: normalized.bindings };
}

/** Shared selected-target projection for start admission and its existing presentation. */
export function resolveFanoutConnectedServicesSelections(
  data: Readonly<Record<string, unknown>>,
  targetKeys: readonly string[],
) {
  const blanket = normalizeConnectedServiceSelectionInput(data.connectedServices);
  if (!blanket.ok) return { ok: false as const };
  const byTarget = data.connectedServicesByBackendTargetKey;
  if (byTarget !== undefined && !isRecord(byTarget)) return { ok: false as const };
  const selections = new Map<string, Readonly<{
    bindings: ConnectedServiceBindingsV2 | null | undefined;
    defaultServiceIds: readonly string[];
  }>>();
  // Normalize every selected target before starting any Run. Named service defaults
  // remain intent for the existing runtime default owner to merge under explicit pins.
  for (const key of targetKeys) {
    const raw = byTarget?.[key];
    const selection = raw === undefined ? blanket : normalizeConnectedServiceSelectionInput(raw);
    if (!selection.ok) return { ok: false as const };
    selections.set(key, selection);
  }
  return { ok: true as const, selections };
}
