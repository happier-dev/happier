import { useMemo } from 'react';

import { designStylesheetDataUri } from '../render/stylesheetDataUri.js';

export function DesignStylesheet({ css }: Readonly<{ css: string }>) {
  const href = useMemo(() => designStylesheetDataUri(css), [css]);
  return <link rel="stylesheet" href={href} />;
}
