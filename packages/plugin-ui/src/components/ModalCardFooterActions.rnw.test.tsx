import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import {
  PluginUiPresentationHostProviderInternal,
  type PluginUiPresentationHost,
} from '../presentationHost/context.js';
import { Button } from './Button.js';
import { ModalCardFooterActions } from './ModalCardFooterActions.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { HappierModalCardFooterActions } from '../presentation/interaction/ModalCardFooterActions.js';

function mountFooter(children: ReactNode, phoneSheet: boolean) {
  const context = createSurfaceContext();
  const host = {
    useModalCardPhoneSheet: () => phoneSheet,
    renderIcon: ({ name }: { name: string }) => <View testID={`icon-${name}`} />,
  } as unknown as PluginUiPresentationHost;
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        {children}
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>,
  );
}

// R19-D5: a typed save refusal rendered at the foot of a long form sat below the fold, so Add looked dead.
describe('ModalCardFooterActions note', () => {
  it('gives a long Environment update the remaining room while Cancel and Back keep their full labels', () => {
    const title = 'Update QA Delta Deploy Core 1209 QA PostgreSQL Restore 1209 with its new Environment settings';
    const mount = mountThroughReactNativeWeb(<View style={{ width: 280, paddingHorizontal: 20 }}>
      <HappierModalCardFooterActions gap={8} cancel={<Text testID="cancel" numberOfLines={1}>Cancel</Text>}>
        <Text testID="back" numberOfLines={1}>Back</Text>
        <Text testID="primary" numberOfLines={1}>{title}</Text>
      </HappierModalCardFooterActions>
    </View>);
    try {
      const cancel = mount.container.querySelector('[data-testid="cancel"]')!;
      const back = mount.container.querySelector('[data-testid="back"]')!;
      const primary = mount.container.querySelector('[data-testid="primary"]')!;
      // jsdom exposes the browser styles. Live Chromium checks the actual label and footer bounds.
      expect(cancel.textContent).toBe('Cancel');
      expect(back.textContent).toBe('Back');
      expect(getComputedStyle(cancel.parentElement!).flexShrink).toBe('0');
      expect(getComputedStyle(back.parentElement!).flexShrink).toBe('0');
      expect(primary.textContent).toBe(title);
      const wrapper = getComputedStyle(primary.parentElement!);
      expect(wrapper.flexShrink).toBe('1');
      expect(wrapper.minWidth).toBe('0px');
      expect(getComputedStyle(primary).textOverflow).toBe('ellipsis');
    } finally { mount.unmount(); }
  });

  it('says a long note in full: what is still missing is never cut off', () => {
    const note = 'Still missing: a country, a language and at least one search term that Google answers with an overview.';
    const mount = mountFooter(<ModalCardFooterActions note={note} noteTestID="missing"><View /></ModalCardFooterActions>, true);
    try {
      const line = mount.container.querySelector<HTMLElement>('[data-testid="missing"]')!;
      expect(line.textContent).toBe(note);
      expect([line, ...line.querySelectorAll('*')].some((element) => getComputedStyle(element).textOverflow === 'ellipsis')).toBe(false);
    } finally { mount.unmount(); }
  });

  it.each([false, true])('leads a quiet note with its mark, and a refusal without it (phone sheet=%s)', (phoneSheet) => {
    for (const danger of [false, true]) {
      const mount = mountFooter(<ModalCardFooterActions note="Only you see it." noteTestID="note" noteIcon="locked"
        {...(danger ? { noteTone: 'danger' as const } : {})}><View /></ModalCardFooterActions>, phoneSheet);
      try {
        const note = mount.container.querySelector<HTMLElement>('[data-testid="note"]')!;
        expect(note.textContent).toContain('Only you see it.');
        expect(note.querySelector('[data-testid="icon-locked"]') !== null).toBe(!danger);
      } finally { mount.unmount(); }
    }
  });

  it.each([[true, true], [false, true], [false, false]])('keeps dismissal after the expanding note (note=%s, primary=%s)', (withNote, withPrimary) => {
    const mount = mountThroughReactNativeWeb(<HappierModalCardFooterActions gap={8}
      note={withNote ? <View testID="note" /> : null} cancel={<View testID="cancel" />}>
      {withPrimary ? <View testID="primary" /> : null}
    </HappierModalCardFooterActions>);
    try {
      const readOrder = [...mount.container.querySelectorAll('[data-testid]')].map(node => node.getAttribute('data-testid'));
      expect(readOrder).toEqual([...(withNote ? ['note'] : []), 'cancel', ...(withPrimary ? ['primary'] : [])]);
    } finally { mount.unmount(); }
  });
  it.each([[true, '44px'], [false, '32px']])('draws every action at the footer\'s own height (phone sheet=%s: %s)', (phoneSheet, height) => {
    const mount = mountFooter(<ModalCardFooterActions cancel={{ onPress: () => undefined, testID: 'cancel', bordered: true }}>
      <Button title="Move" size="small" testID="move" onPress={() => undefined} />
    </ModalCardFooterActions>, phoneSheet);
    try {
      const drawn = ['cancel', 'move'].map(id => getComputedStyle(mount.container.querySelector(`[data-testid="${id}"]`)!).minHeight);
      expect(drawn).toEqual([height, phoneSheet ? height : '28px']);
    } finally { mount.unmount(); }
  });

  it('announces a refusal in the footer, and keeps it on a phone sheet instead of dropping it', () => {
    for (const phoneSheet of [false, true]) {
      const mount = mountFooter(
        <ModalCardFooterActions
          note="This source changed."
          noteTone="danger"
          noteTestID="refusal"
        >
          <View testID="primary" />
        </ModalCardFooterActions>,
        phoneSheet,
      );
      try {
        const refusal = mount.container.querySelector<HTMLElement>(
          '[data-testid="refusal"]',
        );
        expect(refusal, `phoneSheet=${phoneSheet}`).not.toBeNull();
        expect(refusal!.getAttribute('role')).toBe('alert');
        expect(refusal!.textContent).toBe('This source changed.');
      } finally {
        mount.unmount();
      }
    }
  });

  it('keeps a waiting note quiet, without an alert role', () => {
    const mount = mountFooter(
      <ModalCardFooterActions note="Saving check…" noteTestID="status">
        <View />
      </ModalCardFooterActions>,
      false,
    );
    try {
      const status = mount.container.querySelector<HTMLElement>(
        '[data-testid="status"]',
      );
      expect(status?.textContent).toBe('Saving check…');
      expect(status?.getAttribute('role')).toBeNull();
    } finally {
      mount.unmount();
    }
  });
});
