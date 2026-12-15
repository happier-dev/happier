import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { HappyError } from '@/utils/errors/errors';
import { Modal, type ModalShowConfig } from '@/modal';
import { installModalComponentCommonModuleMocks } from './modalComponentTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./BaseModal', () => ({
  BaseModal: (props: any) =>
    React.createElement('BaseModal', props, props.children),
}));

installModalComponentCommonModuleMocks({ text: () => import('@/text/i18n') });

afterEach(() => {
  vi.unstubAllGlobals();
});

function flattenStyle(style: unknown): Record<string, unknown> {
  const resolved =
    typeof style === 'function'
      ? style({ pressed: false, hovered: false, focused: false })
      : style;
  return Object.assign({}, ...[resolved].flat(Infinity).filter(Boolean));
}

async function renderOnPhoneBrowser(
  element: () => Promise<React.ReactElement>,
) {
  // The primary pointer is a browser boundary: a phone browser reports touch points and no hover.
  vi.stubGlobal('navigator', { maxTouchPoints: 5 });
  return {
    screen: await renderScreen(await element()),
    // A finger's target on iOS and in a phone browser.
    floor: 44,
  };
}

describe('web alert and prompt actions under a finger', () => {
  it('keep every alert choice at its row height and reach the touch floor with the hit area', async () => {
    const { screen, floor } = await renderOnPhoneBrowser(async () => {
      const { WebAlertModal } = await import('./WebAlertModal');
      return (
        <WebAlertModal
          config={{
            id: 'c',
            type: 'confirm',
            title: 'Discard changes?',
            cancelText: 'Keep editing',
            confirmText: 'Discard',
            destructive: true,
          }}
          onClose={() => {}}
          onConfirm={() => {}}
        />
      );
    });
    expect(floor).toBe(44);
    for (const testID of ['web-modal-cancel', 'web-modal-confirm']) {
      const choice = screen.findByTestId(testID);
      // A touch target is a hit area, not a drawn size: the choice row keeps its own height.
      expect(flattenStyle(choice?.props.style).minHeight).toBeUndefined();
      expect(choice?.props.onLayout, 'the choice measures its row for the hit area').toBeTypeOf('function');
    }
  });

  it('keep prompt choices at their row height and name the prompt field by the dialog title', async () => {
    const { screen } = await renderOnPhoneBrowser(async () => {
      const { WebPromptModal } = await import('./WebPromptModal');
      return (
        <WebPromptModal
          config={{
            id: 'p',
            type: 'prompt',
            title: 'Rename branch',
            cancelText: 'Cancel',
            confirmText: 'Rename',
            defaultValue: 'main',
            inputType: 'default',
          }}
          onClose={() => {}}
          onConfirm={() => {}}
        />
      );
    });
    for (const testID of ['web-prompt-cancel', 'web-prompt-confirm']) {
      expect(
        flattenStyle(screen.findByTestId(testID)?.props.style).minHeight,
      ).toBeUndefined();
    }
    // The prompt's field is the shared page field: it is named for assistive technology.
    expect(
      screen.findByTestId('web-prompt-input')?.props.accessibilityLabel,
    ).toBe('Rename branch');
  });
});


describe('submitting a dialog', () => {
  it('renders the Session count and child folders in a delete confirmation', async () => {
    const id = 'delete-folder';
    const showModal = vi.fn<(config: ModalShowConfig) => string>(() => id);
    const unregister = Modal.registerProvider({
      showModal,
      hideModal: () => {},
      hideAllModals: () => {},
      updateCustomModalProps: () => {},
    });
    try {
      const { confirmSessionSectionRemoval } = await import('@/components/sessions/organization/sessionSectionEditing');
      const parent = { address: { serverId: 'home', sectionId: 'release' }, sortKey: null,
        display: { status: 'available' as const, value: { name: 'Release', icon: null } } };
      const folder = { address: { serverId: 'home', sectionId: 'hotfixes' }, parentId: 'release', sortKey: null,
        display: { status: 'available' as const, value: { name: 'Hotfixes', icon: null } } };
      const child = { address: { serverId: 'home', sectionId: 'follow-ups' }, parentId: 'hotfixes', sortKey: null,
        display: { status: 'available' as const, value: { name: 'Follow-ups', icon: null } } };
      const remove = vi.fn(async () => {});
      const decision = confirmSessionSectionRemoval('Hotfixes', folder, [parent, folder, child], 2, remove);
      const config = showModal.mock.lastCall?.[0];
      if (config?.type !== 'confirm') throw new Error('Expected the folder confirmation');
      const { screen } = await renderOnPhoneBrowser(async () => {
        const { WebAlertModal } = await import('./WebAlertModal');
        return <WebAlertModal config={{ ...config, id }} onConfirm={confirmed => Modal.resolveConfirm(id, confirmed)} onClose={() => Modal.resolveConfirm(id, false)} />;
      });
      const rendered = JSON.stringify(screen.tree.toJSON());
      expect(rendered).toContain('2 Sessions');
      expect(rendered).toContain('Follow-ups');
      await screen.pressByTestIdAsync('web-modal-cancel');
      expect(await decision).toBe(false);
      expect(remove).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      Modal.resolveConfirm(id, false);
      unregister();
    }
  });

  it('keeps a destructive confirmation open after a refusal and accepts a retry', async () => {
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
      const { WebAlertModal } = await import('./WebAlertModal');
      const onConfirm = vi.fn();
      const beforeConfirm = vi.fn<() => Promise<void>>()
        .mockRejectedValueOnce(new HappyError('Folder still in use', false))
        .mockResolvedValueOnce(undefined);
      const config = { id: 'delete', type: 'confirm' as const, title: 'Delete Hotfixes?',
        message: 'Legacy reporter', destructive: true, beforeConfirm };
      const screen = await renderScreen(<WebAlertModal config={config} onConfirm={onConfirm} onClose={() => {}} />);
      await screen.pressByTestIdAsync('web-modal-confirm');
      expect(onConfirm).not.toHaveBeenCalled();
      expect(alert.mock.calls[0]?.[1]).toBe('Folder still in use');
      await screen.pressByTestIdAsync('web-modal-confirm');
      expect(beforeConfirm).toHaveBeenCalledTimes(2);
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      alert.mockRestore();
    }
  });

  it('keeps a typed folder name after a create refusal and submits it on retry', async () => {
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
      const { WebPromptModal } = await import('./WebPromptModal');
      const onClose = vi.fn();
      const onConfirm = vi.fn();
      const beforeConfirm = vi.fn<(name: string) => Promise<void>>()
        .mockRejectedValueOnce(new HappyError('Folder parent changed', false))
        .mockResolvedValueOnce(undefined);
      const config = { id: 'add', type: 'prompt' as const, title: 'New folder', beforeConfirm };
      const screen = await renderScreen(<WebPromptModal config={config} onClose={onClose} onConfirm={onConfirm} />);
      await act(async () => screen.findByTestId('web-prompt-input')?.props.onChangeText('Hotfixes'));
      await screen.pressByTestIdAsync('web-prompt-confirm');
      expect(onClose).not.toHaveBeenCalled();
      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.findByTestId('web-prompt-input')?.props.value).toBe('Hotfixes');
      await screen.pressByTestIdAsync('web-prompt-confirm');
      expect(beforeConfirm.mock.calls).toEqual([['Hotfixes'], ['Hotfixes']]);
      expect(onConfirm).toHaveBeenCalledExactlyOnceWith('Hotfixes');
    } finally {
      alert.mockRestore();
    }
  });
});
