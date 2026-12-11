import * as React from 'react';
import type { PackAssetExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';

import { encodeBase64 } from '@/encryption/base64';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const EMPTY_ASSET_URIS: ReadonlyMap<string, string> = new Map();

/**
 * Opens exact pack-asset references (pack, asset and version) through the exact-asset reader under the
 * reader's Account lifetime, keyed by `packAssetKey`. A member that cannot be opened (denied, purged,
 * signed out) is absent, so its consumer keeps the authored `:label:`. Nothing is read while `refs` is
 * empty or the lifetime is missing, retired or `enabled` is false.
 */
export function useExactPackAssetUris(
  refs: readonly PackAssetExpressionRefV1[],
  accountLifetime: ServerAccountScopeLifetime | null | undefined,
  enabled = true,
): ReadonlyMap<string, string> {
  const [resolved, setResolved] =
    React.useState<ReadonlyMap<string, string>>(EMPTY_ASSET_URIS);
  const signature = React.useMemo(
    () => refs.map((ref) => packAssetKey(ref)).join('|'),
    [refs],
  );
  const refsRef = React.useRef(refs);
  refsRef.current = refs;
  React.useEffect(() => {
    const packRefs = refsRef.current;
    if (!enabled || !accountLifetime?.isCurrent() || packRefs.length === 0) {
      setResolved(EMPTY_ASSET_URIS);
      return;
    }
    const abort = new AbortController();
    const retire = accountLifetime.onRetire(() => {
      abort.abort();
      setResolved(EMPTY_ASSET_URIS);
    });
    void import('@/components/discussions/readDiscussionAssetMember')
      .then(async ({ readDiscussionAssetMembers }) => {
        if (abort.signal.aborted) return;
        const members = await readDiscussionAssetMembers(
          accountLifetime.scope,
          packRefs,
          abort.signal,
        );
        if (abort.signal.aborted) return;
        const next = new Map<string, string>();
        for (let i = 0; i < packRefs.length; i += 1) {
          const member = members[i];
          if (member) {
            next.set(
              packAssetKey(packRefs[i]!),
              `data:${member.mediaType};base64,${encodeBase64(member.bytes)}`,
            );
          }
        }
        setResolved(next.size > 0 ? next : EMPTY_ASSET_URIS);
      })
      .catch(() => {
        /* Denied or purged pack members stay on their authored label. */
      });
    return () => {
      abort.abort();
      retire.dispose();
    };
  }, [accountLifetime, enabled, signature]);
  return resolved;
}
