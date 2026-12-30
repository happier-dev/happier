import type { ReactElement } from 'react';
import { Text } from 'react-native';
import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { HappierUiEnvironmentProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import * as authorBarrel from '../../index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';

const { WhatCameBack, WhatCameBackSmall } = authorBarrel;
const mount = (element: ReactElement) => mountThroughReactNativeWeb(
  <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContext({ translations: {} }))}>{element}</HappierUiEnvironmentProvider>,
);

describe('WhatCameBack', () => {
  it('shows only what it was given, the sentence for the person as its heading', () => {
    const mounted = mount(<WhatCameBack heading="What came back" say="Norway can pay again." left={{ title: 'Still open', items: [] }} pictures={[]} />);
    try {
      expect(mounted.container.textContent).toBe('What came backNorway can pay again.');
      expect(mounted.container.querySelector('h1,h2,h3,[role="heading"]')?.textContent).toBe('Norway can pay again.');
    } finally { mounted.unmount(); }
  });

  it('shows pictures, what was tried, what is open and what the place hands in, in that order', () => {
    const opened: string[] = [];
    const mounted = mount(
      <WhatCameBack heading="What came back" say="Done." tried={<Text>12 tried</Text>} measured={<Text>3 ms</Text>}
        left={{ title: 'Still open', items: ['Spain'] }}
        pictures={[
          { key: 'a', label: 'Before', picture: <Text>old</Text> },
          { key: 'b', label: 'Now', picture: <Text>new</Text>, open: { label: 'Now: make it larger', onPress: () => { opened.push('b'); } } },
        ]}><Text>2 files</Text></WhatCameBack>,
    );
    try {
      expect(mounted.container.textContent).toBe('What came backDone.BeforeoldNownew3 ms12 triedStill openSpain2 files');
      act(() => { mounted.container.querySelector<HTMLElement>('[aria-label="Now: make it larger"]')!.click(); });
      expect(opened).toEqual(['b']);
    } finally { mounted.unmount(); }
  });

  it('opens the small one as a whole, named by its own words', () => {
    let opened = 0;
    const mounted = mount(<WhatCameBackSmall title="Postcodes keep their zero" kind="Pull request #48" open={{ label: 'Open', onPress: () => { opened += 1; } }} />);
    try {
      act(() => { mounted.container.querySelector<HTMLElement>('[aria-label="Postcodes keep their zero. Pull request #48. Open"]')!.click(); });
      expect(opened).toBe(1);
    } finally { mounted.unmount(); }
  });
});
