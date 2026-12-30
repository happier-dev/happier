// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, Text, View } from 'react-native';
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
      value="eleven" onChange={() => {}} testIdPrefix="service" options={[{ id: 'eleven', title: 'ElevenLabs' }, { id: 'local', title: 'Local' }]}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null}
      renderText={({text}) => <Text testID={`title-${text}`} style={{fontSize:14,lineHeight:20}}>{text}</Text>}
      renderOptionFooter={({option}) => <Text testID={`state-${option.id}`} style={{fontSize:12,lineHeight:18}}>{option.id === 'eleven' ? 'Connect an account' : 'Ready'}</Text>}
    /></View>;
  try {
    await act(async () => root.render(render(180)));
    for (const id of ['eleven', 'local']) host.querySelector<HTMLElement>(`[data-testid="service:${id}"]`)!.parentElement!.dataset.testid = `frame-${id}`;
    const layout = await measureWebLayout(host, {viewport:{width:390,height:900},settle:replay=>act(replay)});
    expect(layout.rect('title-ElevenLabs').height).toBeCloseTo(20, 1);
    expect(layout.rect('state-eleven').right).toBeLessThanOrEqual(180);
    for (const [id, title] of [['eleven', 'ElevenLabs'], ['local', 'Local']]) {
      expect(layout.rect(`state-${id}`).left).toBe(layout.rect(`title-${title}`).left);
      expect(layout.rect(`state-${id}`).top).toBeGreaterThanOrEqual(layout.rect(`title-${title}`).bottom);
      expect(layout.rect(`state-${id}`).bottom).toBeLessThan(layout.rect(`frame-${id}`).bottom);
    }
    await act(async () => root.render(render(600)));
    const wide = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(wide.rect('state-eleven').top).toBeLessThan(wide.rect('title-ElevenLabs').bottom);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

// A linked readiness footer and a plain readiness status share the same bottom inset.
it('aligns a compact bottom-pinned inline-link state with its neighbouring plain state', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{width:512}}><HappierSelectionTiles
      density="compact" descriptionPlacement="below" minimumColumns={2} maximumColumns={2}
      selectionMark="outline" value="ready" onChange={() => {}}
      options={[{id:'ready', title:'Docker', subtitle:'A container', status:'Ready'}, {id:'install', title:'Lima VM', subtitle:'A Linux machine'}]}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null} renderText={({text,role}) => <Text testID={text === 'Ready' ? 'plain-state' : undefined} style={{fontSize:12,lineHeight:18}}>{text}</Text>}
      renderOptionFooter={({option}) => option.id === 'install' ? <Text testID="linked-state" style={{fontSize:12,lineHeight:18}}>Not installed · <Text>Guide</Text></Text> : null}
    /></View>));
    const layout = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(layout.rect('linked-state').bottom).toBe(layout.rect('plain-state').bottom);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

// The Supporter sheet's amounts (lab plans-system-1203 `supporter-web`): five on a dialog's row, three on a phone's,
// and the same tile whether or not one of them describes itself (Monthly suggests an amount, Once does not).
it('keeps short centred values on one row at one height, described or not', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  const ids = ['3', '5', '10', '25', 'other'];
  const render = (width: number, described: boolean) => <View style={{ width }}><HappierSelectionTiles
      density="compact" contentAlign="center" minimumColumns={5} minimumTileWidth={88} value="5" onChange={() => {}} testIdPrefix="amount"
      options={ids.map((id) => ({ id, title: `$${id}`, ...(described && id === '5' ? { subtitle: 'Suggested' } : {}) }))}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null}
      renderText={({text, role}) => <Text style={role === 'cardTitle' ? {fontSize:14,lineHeight:20} : {fontSize:12,lineHeight:16}}>{text}</Text>}
    /></View>;
  const tiles = async (width: number, described: boolean) => {
    await act(async () => root.render(render(width, described)));
    const layout = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    return ids.map((id) => layout.rect(`amount:${id}`));
  };
  const rowLength = (rects: readonly { top: number }[]) => rects.filter((rect) => rect.top === rects[0]!.top).length;
  try {
    const monthly = await tiles(512, true);
    expect(rowLength(monthly)).toBe(5);
    expect(new Set(monthly.map((rect) => rect.height)).size).toBe(1);
    expect((await tiles(512, false)).map((rect) => rect.height)).toEqual(monthly.map((rect) => rect.height));
    const phone = await tiles(350, true);
    expect(rowLength(phone)).toBe(3);
    expect(new Set(phone.map((rect) => rect.height)).size).toBe(1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

// Three picture cards side by side on a phone (lab agents-at-work story 8, How bold): a short name has the width for one line and
// the lines under them take the smaller step, so the row stays low.
it('gives a picture card name the full card width and keeps its words small when three share a phone', async () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{ width: 350 }}><HappierSelectionTiles
      descriptionPlacement="below" contentAlign="center" tileGap="tight" selectionMark="outline" minimumColumns={3} maximumColumns={3} minimumTileWidth={96}
      previewAspectRatio={1.66} value="steps" onChange={() => {}} testIdPrefix="bold" subtitleLines={6}
      options={[{ id: 'steps', title: 'Big steps', subtitle: 'Different ways', preview: <View /> }, { id: 'careful', title: 'Careful', subtitle: 'Small steps', preview: <View /> },
        { id: 'scratch', title: 'From scratch', subtitle: 'Leaves what you have aside', preview: <View /> }]}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null}
      renderText={({text, role, compact}) => <Text testID={`${role}:${text}`} style={role === 'cardTitle' ? {fontSize:14,lineHeight:20,fontWeight:'600'} : compact ? {fontSize:12,lineHeight:16} : {fontSize:13,lineHeight:18}}>{text}</Text>}
    /></View>));
    const layout = await measureWebLayout(host, {viewport:{width:390,height:844},settle:replay=>act(replay)});
    // The words get all but a few points of the card (a third of the phone's 350), enough for a two-word name.
    expect(layout.rect('bold:scratch:description').width).toBeGreaterThan(98);
    expect(Math.round(layout.rect('cardSubtitle:Different ways').height)).toBe(16);
    expect(layout.rect('bold:scratch').top).toBe(layout.rect('bold:steps').top);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

// A preview can be the product's own component: a control in it that is off opens its content to the pointer again.
it.each(['visual', 'compact', 'below'] as const)('leaves a press on a live preview to its tile (%s)', async (kind) => {
  const host = document.createElement('div'); document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<View style={{ width: 512 }}><HappierSelectionTiles
      {...(kind === 'visual' ? { variant: 'visual' as const } : kind === 'compact' ? { density: 'compact' as const } : { descriptionPlacement: 'below' as const })}
      value={null} onChange={() => {}} testIdPrefix="style" accessibilityLabel="Style"
      options={[{ id: 'turns', title: 'Turns', subtitle: 'Cards', preview: <Pressable disabled style={{ width: '100%', height: '100%' }}>
        <View testID="preview-content" style={{ width: '100%', height: '100%' }} /></Pressable> }, { id: 'linear', title: 'Linear' }]}
      colors={{tileBackground:'white',tileBorder:'gray',selection:'black',glyph:'black',ring:'black',previewBackground:'white',actionBackground:'white',actionBorderHovered:'black'}}
      renderGlyph={() => null} renderText={({text}) => <Text style={{fontSize:14,lineHeight:20}}>{text}</Text>}
    /></View>));
    const layout = await measureWebLayout(host, {viewport:{width:1440,height:900},settle:replay=>act(replay)});
    expect(layout.rect('preview-content').width).toBeGreaterThan(0);
    expect(layout.rect('preview-content').receivesPointer).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
