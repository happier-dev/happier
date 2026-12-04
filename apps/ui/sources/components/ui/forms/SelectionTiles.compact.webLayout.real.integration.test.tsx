// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { HappierSelectionTiles } from '@happier-dev/plugin-ui/presentation';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
vi.mock('react-native', async () => vi.importActual('react-native-web'));
installWebLayoutBridge();

// Owner-approved machine-pick o-1: the state is separate from prose and sits at the foot,
// even when a neighbouring choice needs more description lines. Selection never moves content.
it('pins compact choice states to the card foot and adds the inner selection edge without moving content', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  const render = (value: string) => <View style={{ width: 512 }}><HappierSelectionTiles
    density="compact" descriptionPlacement="below" minimumColumns={2} maximumColumns={2}
    selectionMark="outline" accessibilityLabel="Where" value={value} onChange={() => {}}
    testIdPrefix="choices" options={[
      { id: 'short', title: 'Agent37', subtitle: 'A sandbox.', status: 'Connect an account' },
      { id: 'long', title: 'Cloud machine', subtitle: 'A machine with enough space for your project and development tools.', status: 'Ready' },
    ]}
    colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
    renderGlyph={() => null} renderText={({text}) => <Text testID={text === 'Ready' ? 'state-long' : text === 'Connect an account' ? 'state-short' : text === 'Agent37' ? 'title-short' : undefined}>{text}</Text>}
  /></View>;
  try {
    await act(async () => root.render(render('short')));
    const before = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(before.rect('state-short').bottom).toBe(before.rect('state-long').bottom);
    expect(before.rect('state-short').top).toBeGreaterThan(before.rect('title-short').bottom);
    const ring = host.querySelector<HTMLElement>('[data-testid="choices:short:selection-ring"]');
    expect(ring).not.toBeNull();
    expect(ring?.getAttribute('aria-hidden')).toBe('true');
    await act(async () => root.render(render('long')));
    const after = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(after.rect('title-short')).toEqual(before.rect('title-short'));
    expect(host.querySelector('[data-testid="choices:short:selection-ring"]')).toBeNull();
    expect(host.querySelector('[data-testid="choices:long:selection-ring"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

// A trailing readiness line must yield to the service name at phone widths.
it('keeps a short choice title on one line beside a long trailing state on a phone', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  const render = (width: number) => <View style={{ width }}><HappierSelectionTiles
      density="compact" footerPlacement="trailing" selectionMark="outline" maximumColumns={1}
      value="eleven" onChange={() => {}} options={[{ id: 'eleven', title: 'ElevenLabs' }]}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null}
      renderText={({text}) => <Text testID="service-title" style={{fontSize:14,lineHeight:20}}>{text}</Text>}
      renderOptionFooter={() => <Text testID="service-state" style={{fontSize:12,lineHeight:18}}>Connect an account</Text>}
    /></View>;
  try {
    await act(async () => root.render(render(180)));
    const layout = await measureWebLayout(host, {viewport:{width:390,height:900},settle:replay=>act(replay)});
    expect(layout.rect('service-title').height).toBe(20);
    expect(layout.rect('service-state').right).toBeLessThanOrEqual(180);
    await act(async () => root.render(render(600)));
    const wide = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(wide.rect('service-state').top).toBeLessThan(wide.rect('service-title').bottom);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
