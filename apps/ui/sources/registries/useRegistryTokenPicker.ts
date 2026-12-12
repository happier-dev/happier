import * as React from 'react';

import { useSavedSecretCatalogEntries } from '@/components/secrets/useSavedSecretCatalog';
import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * The one way a registry token is chosen (P4 F3/F4): a private Saved Secret from the picker, named back by its
 * label. The add form and a registry's detail both read it, so a token never has two pickers.
 */
export function useRegistryTokenPicker(scope?: ServerAccountScope) {
  const entries = useSavedSecretCatalogEntries(scope ? { scope } : undefined);
  const nameOf = React.useCallback(
    (secretRef: string | null): string | null =>
      secretRef === null
        ? null
        : entries.find((entry) => entry.ref === secretRef)?.name ?? null,
    [entries],
  );
  const pick = React.useCallback(
    (props: Readonly<{
      selectedId: string | null;
      includeNoneRow?: boolean;
      onSelectId: (secretRef: string | null) => void;
    }>) => {
      void presentConnectSheet({
        service: { kind: 'key', keyKind: 'token' },
        intent: 'link',
        ...(scope ? { scope } : {}),
        ...(props.selectedId ? { current: props.selectedId } : {}),
      }).then(result => {
        if (result.kind !== 'dismissed') props.onSelectId(result.secretRef);
      });
    },
    [scope],
  );
  return React.useMemo(() => ({ nameOf, pick }), [nameOf, pick]);
}
