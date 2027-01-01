import * as React from 'react';

import type { DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { parsePluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';

/**
 * The page shown beside the Inbox list. A plugin page writes its own address while it opens (a Task's page adds the
 * list it stands in): that stays in the pane, because the App's address is the Inbox's. Closing the entry closes the
 * pane. Everything else the page opens leaves the Inbox for it.
 */
export function useInboxPanePage(pageRoute: string, onClose: () => void): Readonly<{ pathname: string; navigation: DestinationNavigation }> {
  const router = useRouter();
  const [settled, setSettled] = React.useState<Readonly<{ of: string; pathname: string }> | null>(null);
  const pathname = settled?.of === pageRoute ? settled.pathname : pageRoute;
  // Read when called: a new navigation would rebuild the page that is settling.
  const shown = React.useRef({ pageRoute, pathname, onClose });
  shown.current = { pageRoute, pathname, onClose };
  const navigation = React.useMemo<DestinationNavigation>(() => ({
    push: router.push,
    replace: (href) => {
      const { pageRoute, pathname, onClose } = shown.current;
      const from = parsePluginAppPageRoutePath(pathname);
      const to = typeof href === 'string' ? parsePluginAppPageRoutePath(href) : null;
      if (!from || !to || from.pluginId !== to.pluginId || from.localId !== to.localId) return router.replace(href);
      if (to.subPath === '' ? from.subPath !== '' : from.subPath.startsWith(`${to.subPath}/`)) return onClose();
      setSettled({ of: pageRoute, pathname: href as string });
    },
    back: () => shown.current.onClose(),
  }), [router.push, router.replace]);
  return { pathname, navigation };
}
