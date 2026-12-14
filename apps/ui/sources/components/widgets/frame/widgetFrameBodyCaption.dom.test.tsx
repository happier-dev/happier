/** @vitest-environment jsdom */
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';

import {
  WidgetFrameBodyCaptionContext,
  useWidgetFrameBodyCaption,
} from './widgetFrameBodyCaption';

// USAGE-DESIGN-ACCEPT-335-1213: a body that had its caption when it mounted (cached data) lent it after the first
// paint, so a cold phone frame painted and measured its held caption line, then kept that height once the caption
// settled on the title line: 22 px of blank room the same frame resized from desktop never had.
it('lends a caption the body has when it mounts in the mounting render, before the browser paints', () => {
  function Body() {
    useWidgetFrameBodyCaption('Last 7 days');
    return null;
  }
  // The area's wiring (WidgetArea): the lent caption is host state that fills the frame's held source line.
  function Host() {
    const [caption, setCaption] = React.useState<string | null>(null);
    return (
      <WidgetFrameBodyCaptionContext.Provider value={setCaption}>
        <span>{caption ?? 'held'}</span>
        <Body />
      </WidgetFrameBodyCaptionContext.Provider>
    );
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  // Outside act, which would also drain the effects a browser runs after painting: what the DOM holds when the
  // mounting render returns is what the browser first lays out and paints.
  flushSync(() => root.render(<Host />));
  try {
    expect(container.textContent).toBe('Last 7 days');
  } finally {
    flushSync(() => root.unmount());
  }
});
