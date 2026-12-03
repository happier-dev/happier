import { DesignIcon } from '../editor/designIcons.js';
import type { DesignSourceKind } from './designSystemsModel.js';

export const SOURCE_GLYPH = { repo: 'repo', website: 'globe', window: 'desktop', screenshot: 'image', registry: 'registry' } as const;

export function SourceMark({ kind }: { kind: DesignSourceKind }) {
    return <i className="dss-sq" aria-hidden="true"><DesignIcon name={SOURCE_GLYPH[kind]} size={10} /></i>;
}
