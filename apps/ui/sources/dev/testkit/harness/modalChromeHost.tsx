import * as React from 'react';

import { Text } from '@/components/ui/text/Text';
import { mergeChromeConfig } from '@/modal/components/customModalChrome';
import type {
  CustomModalChromeConfig,
  CustomModalInjectedProps,
} from '@/modal/types';

/**
 * Hosts a modal's content the way `CustomModal` does for its chrome: published chrome merges into the last one and
 * the frame draws its subtitle, head slot, aside and footer, so a test can press a flow sheet's footer actions and read its head.
 * `onChrome` sees every merged chrome, for tests that follow the title across steps.
 */
export function ModalChromeHost(
  props: Readonly<{
    children: (
      setChrome: NonNullable<CustomModalInjectedProps['setChrome']>,
    ) => React.ReactNode;
    onChrome?: (chrome: CustomModalChromeConfig | null) => void;
  }>,
) {
  const [chrome, setChromeState] =
    React.useState<CustomModalChromeConfig | null>(null);
  const onChromeRef = React.useRef(props.onChrome);
  onChromeRef.current = props.onChrome;
  const setChrome = React.useCallback(
    (next: CustomModalChromeConfig | null) => {
      setChromeState((previous) => {
        const merged = mergeChromeConfig(previous, next);
        onChromeRef.current?.(merged);
        return merged;
      });
    },
    [],
  );
  // As in CustomModal: publishing chrome does not re-enter the content that published it.
  const { children } = props;
  const content = React.useMemo(
    () => children(setChrome),
    [children, setChrome],
  );
  const card = chrome?.kind === 'card' ? chrome : null;
  return (
    <>
      {content}
      {card?.headerTop ?? null}
      {card?.aside ?? null}
      {card?.subtitle ? (
        <Text testID={card.subtitleTestID}>{card.subtitle}</Text>
      ) : null}
      {card?.footer ?? null}
    </>
  );
}
