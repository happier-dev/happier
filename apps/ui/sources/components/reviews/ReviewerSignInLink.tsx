import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { t } from '@/text';

/** Opens where a stopped reviewer's Agent signs in (`reviewerSignInRoute`). */
export function ReviewerSignInLink(props: Readonly<{ testID: string; route: string }>): React.ReactElement {
  const router = useRouter();
  return <TextLinkButton size="meta" testID={props.testID} label={t('session.agentAuthRequired.action')}
    onPress={() => router.push(props.route as never)} />;
}
