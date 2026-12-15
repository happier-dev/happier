import type { ReactElement } from 'react';

import {
  HappierSocialNetworkMark,
  type HappierSocialNetworkMarkProps,
} from '../presentation/content/SocialNetworkMark.js';
import { usePluginTheme } from './PluginUiProvider.js';

export type SocialNetworkMarkProps = Omit<HappierSocialNetworkMarkProps, 'theme'>;

/** A social network's brand mark in the mounted theme; a row's leading slot or a byline places it. */
export function SocialNetworkMark(props: SocialNetworkMarkProps): ReactElement {
  return <HappierSocialNetworkMark {...props} theme={usePluginTheme()} />;
}
