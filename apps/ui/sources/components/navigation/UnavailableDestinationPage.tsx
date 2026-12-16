import { View } from 'react-native';

import { DetailsTabHeader } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import {
  useNavigation,
  useRouter,
  type Href,
} from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

/**
 * A destination that draws its own navigation band, opened for something it cannot show (a cold link to
 * an unknown or unreachable Session or Discussion). The page keeps Back, so it is never a dead end: Back
 * returns to where the person came from, or, with nothing behind a cold link, to `fallbackHref` (this
 * Home's list of that kind, or Home when no Home is known).
 */
export function UnavailableDestinationPage(
  props: Readonly<{
    title: string;
    reason?: string | null;
    fallbackHref: Href;
    testID?: string;
  }>,
) {
  const router = useRouter();
  const navigation = useNavigation();
  const { fallbackHref } = props;
  // A plain closure, not useCallback: a dependency list holding the typed-route `Href` union beside the
  // router objects is a union TypeScript cannot represent (TS2590).
  const onBack = () => safeRouterBack({ router, navigation, fallbackHref });
  return (
    <View testID={props.testID} style={{ flex: 1 }}>
      <DetailsTabHeader
        title=""
        navigation={{
          onBack,
          includeTopInset: true,
          backTestID: 'unavailable-destination.back',
        }}
      />
      <SurfaceStateCard
        kind="unavailable"
        size="page"
        title={props.title}
        reason={props.reason ?? null}
      />
    </View>
  );
}
