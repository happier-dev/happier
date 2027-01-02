import * as React from 'react';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { resolveSessionAccessPrincipals } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { sharePrincipalKey } from './sharePrincipalPresentation';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import { getTeamGroup } from '@/sync/ops/teams/teamGroupOperations';
import { openTeamGroupNameProjection } from '@/sync/ops/teams/teamGroupLabels';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { projectSessionAccessPrincipal } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** Names already acknowledged by the resource's authorized sharing read, scoped to its confirmation. */
export const SharePrincipalNamesContext = React.createContext<Readonly<{
  serverId: string | null;
  names: ReadonlyMap<string, string>;
}> | null>(null);

/**
 * Display names for exact principals, keyed by `sharePrincipalKey`, through the existing authorized
 * resolver. A Group reads with its Team ("Design, Acme"). An unresolved or unavailable identity is
 * absent: a name never grants access, so the caller keeps its own fallback.
 */
export async function readSharePrincipalNames(
  subjects: readonly PrincipalRefV1[],
  scope: ServerAccountScope,
  signal?: AbortSignal,
  isCurrent?: () => boolean,
): Promise<ReadonlyMap<string, string>> {
  if (subjects.length === 0) return NO_NAMES;
  const uniqueSubjects: PrincipalRefV1[] = [];
  const seenSubjectKeys = new Set<string>();
  for (const subject of subjects) {
    const key = sharePrincipalKey(subject);
    if (seenSubjectKeys.has(key)) continue;
    seenSubjectKeys.add(key);
    uniqueSubjects.push(subject);
  }
  try {
    const principals = await resolveSessionAccessPrincipals({
      scope,
      subjects: uniqueSubjects,
      availability: 'available',
      signal,
      isCurrent,
    });
    const privateLabelClient = principals.some((principal) => principal.kind === 'group')
      ? createPrivateLabelClient(scope)
      : null;
    const openedGroupNames = await Promise.all(
      principals.map((principal) =>
        principal.kind === 'group'
          ? openTeamGroupNameProjection({
              client: privateLabelClient!,
              groupId: principal.groupId,
              name: principal.name,
              signal,
            })
          : Promise.resolve(undefined),
      ),
    );
    const names = new Map<string, string>();
    for (let index = 0; index < principals.length; index += 1) {
      const principal = principals[index]!;
      const openedGroupDisplayName = openedGroupNames[index];
      const identified = principal.kind === 'group' ? openedGroupDisplayName?.trim()
        : principal.kind === 'team' ? principal.name?.trim()
          : formatAccountDisplayName(principal);
      if (!identified) continue;
      const presentation = projectSessionAccessPrincipal(principal, { accountId: scope.accountId }, openedGroupDisplayName);
      names.set(
        presentation.key,
        principal.kind === 'group'
          ? presentation.accessibilityLabel
          : presentation.displayName,
      );
    }
    return names;
  } catch {
    return NO_NAMES;
  }
}

/** One exact read per mounted principal set and credential lifetime, with no directory scan or render-driven refresh. */
export function useSharePrincipalNames(
  subjects: readonly PrincipalRefV1[] | null,
  serverId: string | null,
  acknowledged: ReadonlyMap<string, string> = NO_NAMES,
): Readonly<{
  names: ReadonlyMap<string, string> | null;
  resolving: boolean;
}> {
  const remaining: PrincipalRefV1[] = [];
  const seenKeys = new Set<string>();
  if (subjects) {
    for (const subject of subjects) {
      const principalKey = sharePrincipalKey(subject);
      if (acknowledged.has(principalKey) || seenKeys.has(principalKey)) continue;
      seenKeys.add(principalKey);
      remaining.push(subject);
    }
  }
  const key = remaining.length > 0 ? JSON.stringify([...seenKeys]) : null;
  const reading = useScopedSharingRead(key, serverId,
    (scope, signal, isCurrent) => readSharePrincipalNames(remaining, scope, signal, isCurrent));
  const names = React.useMemo(() => {
    if (acknowledged.size === 0) return reading.value;
    return reading.value === null ? acknowledged : new Map([...reading.value, ...acknowledged]);
  }, [acknowledged, reading.value]);
  return { names, resolving: reading.resolving };
}

/** Exact sharing projections share one credential-bound read and retirement lifecycle. */
export function useScopedSharingRead<T>(
  key: string | null,
  serverId: string | null,
  read: (scope: ServerAccountScope, signal: AbortSignal, isCurrent: () => boolean, lifetime: ServerAccountScopeLifetime) => Promise<T>,
): Readonly<{ value: T | null; resolving: boolean; failure: { error: unknown } | null; retry(): void }> {
  const { binding, resolution } = useServerCredentialAccountScopeBinding(key === null ? null : serverId);
  // A reader captures the current operands, but only their stable key starts a new read.
  const currentRead = React.useRef(read);
  currentRead.current = read;
  const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
  const request = React.useMemo(() => ({ binding, key, attempt }), [binding, key, attempt]);
  const [reading, setReading] = React.useState<Readonly<{
    request: typeof request;
    result: { value: T } | { error: unknown };
  }> | null>(null);
  React.useEffect(() => {
    if (!binding || key === null) return;
    const abort = new AbortController();
    const retirement = binding.onRetire(() => abort.abort());
    void currentRead.current(
      binding.scope,
      abort.signal,
      binding.isCurrent,
      binding,
    ).then((value) => {
      if (!abort.signal.aborted && binding.isCurrent())
        setReading({ request, result: { value } });
    }, (error: unknown) => {
      if (!abort.signal.aborted && binding.isCurrent())
        setReading({ request, result: { error } });
    });
    return () => {
      abort.abort();
      retirement.dispose();
    };
  }, [binding, key, request]);
  const current = reading?.request === request && binding?.isCurrent() ? reading : null;
  return {
    value: current && 'value' in current.result ? current.result.value : null,
    failure: current && 'error' in current.result ? current.result : null,
    retry,
    resolving:
      key !== null &&
      (resolution.kind === 'resolving' ||
        (binding !== null && current === null)),
  };
}

export async function readShareGroupGuests(viewers: readonly PrincipalRefV1[], scope: ServerAccountScope, signal?: AbortSignal) {
    const groups = new Map(viewers.flatMap(viewer => viewer.kind === 'group' ? [[sharePrincipalKey(viewer), viewer] as const] : []));
    const facts = await Promise.all([...groups].map(async ([key, group]) => {
        const outcome = await getTeamGroup({
            scope, address: { serverId: scope.serverId, teamId: group.teamId }, groupId: group.groupId, signal,
        }).catch(() => undefined);
        return [key, outcome?.kind === 'succeeded' ? outcome.value.hasGuests : undefined] as const;
    }));
    return new Map(facts);
}
