import type { ReactElement } from 'react';

import { HAPPIER_METADATA_LEADER_METRICS } from '../../presentation/content/metadataPresentations.js';
import { PluginUiIconGlyph, type IconName } from '../Icon.js';

/** A plan fact's glyph at the leader row's own glyph step, in the row's quiet ink (lab `.pf3`). */
export function LeaderGlyph(props: Readonly<{ name: IconName }>): ReactElement {
  return <PluginUiIconGlyph name={props.name} size={HAPPIER_METADATA_LEADER_METRICS.glyphPx} tone="muted" />;
}
