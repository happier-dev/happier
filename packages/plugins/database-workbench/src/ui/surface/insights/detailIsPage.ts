import * as React from 'react';

export type DetailIsPageChange = (isPage: boolean) => void;

/** Reports an opened item that is the page (a phone's push), so what stands above its list steps aside. */
export function useDetailIsPage(isPage: boolean, onChange: DetailIsPageChange | undefined): void {
  React.useLayoutEffect(() => {
    onChange?.(isPage);
    return () => onChange?.(false);
  }, [isPage, onChange]);
}
