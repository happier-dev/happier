import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.fn();
installSettingsViewCommonModuleMocks({ storage: 'real', router: async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ router: { push: routerPush } }).module;
} });

const { SavedSecretVaultFieldChoice, SavedSecretVaultFields, useSavedSecretVaultChoice } =
  await import('./SavedSecretVaultFields');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { MachineAdministrationTargetSelector } =
  await import('@/components/settings/machines/MachineAdministrationTargetSelector');

afterEach(async () => {
  await standardCleanup();
});

function source(machineIds: readonly string[]) {
  return {
    key: 'happier.secret-source.onepassword/onepassword',
    title: '1Password',
    contribution: {
      pluginId: 'happier.secret-source.onepassword',
      localId: 'onepassword',
    },
    capabilities: { list: true as const },
    machineIds,
  };
}

function Vault(props: Readonly<{ machineIds: readonly string[] }>) {
  const choice = useSavedSecretVaultChoice({
    scope: null,
    source: source(props.machineIds),
  });
  return (
    <SavedSecretVaultFields
      choice={choice}
      provider="1Password"
      testID="vault"
    />
  );
}

describe('SavedSecretVaultFields', () => {
  it('asks which Machine to read from when the source is installed on several, before any vault read', async () => {
    const screen = await renderScreen(
      <Vault machineIds={['machine-a', 'machine-b']} />,
    );
    expect(
      screen.root.findAllByType(MachineAdministrationTargetSelector),
    ).toHaveLength(1);
    screen.changeTextByTestId('vault-account', 'my-team.1password.com');
    await flushHookEffects();
    expect(screen.findByTestId('vault-show')?.props.disabled).toBe(true);
  });

  it('reads a sole installation without asking', async () => {
    const screen = await renderScreen(<Vault machineIds={['machine-a']} />);
    expect(
      screen.root.findAllByType(MachineAdministrationTargetSelector),
    ).toHaveLength(0);
    screen.changeTextByTestId('vault-account', 'my-team.1password.com');
    await flushHookEffects();
    expect(screen.findByTestId('vault-show')?.props.disabled).toBe(false);
  });

  it('leads a refused sign-in to the plugin settings that hold it', async () => {
    function Refused() {
      const choice = useSavedSecretVaultChoice({ scope: null, source: source(['machine-a']) });
      return <SavedSecretVaultFields provider="1Password" testID="vault"
        choice={{ ...choice, state: { status: 'unavailable', fields: [], repair: 'configure' } }} />;
    }
    const screen = await renderScreen(<Refused />);
    const card = screen.root.findByType(SurfaceStateCard);
    const { action, secondaryAction } = card.props;
    if (!action || !secondaryAction) throw new Error('Expected settings and retry actions');
    expect(action.label).toBe('settingsPlugins.genericSettingsTitle');
    expect(secondaryAction.label).toBe('common.retry');
    action.onPress();
    expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({ pluginId: 'happier.secret-source.onepassword' }),
    }));
  });

  it('takes one of the vault fields where one key is asked for', async () => {
    const field = (item: string, name: string) => ({ account: 'a', reference: `secret/${item}#${name}`,
      vault: { id: 'secret', name: 'secret' }, item: { id: item, title: item }, field: { id: name, title: name, kind: 'text' } });
    const onChange = vi.fn();
    const screen = await renderScreen(<SavedSecretVaultFieldChoice testID="field" reference="secret/app#user" onChange={onChange}
      fields={[field('app', 'password'), field('app', 'user')]} />);
    expect(screen.findByTestId('field:secret/app#user')?.props.accessibilityState?.checked
      ?? screen.findByTestId('field:secret/app#user')?.props['aria-checked']).toBe(true);
    await screen.pressByTestIdAsync('field:secret/app#password');
    expect(onChange).toHaveBeenCalledWith('secret/app#password');
  });

  it('forgets the account typed for one source when another is chosen', async () => {
    const other = { ...source(['machine-a']), key: 'happier.secret-source.infisical/infisical', title: 'Infisical',
      contribution: { pluginId: 'happier.secret-source.infisical', localId: 'infisical' } };
    const hook = await renderHook((props: Readonly<{ source: ReturnType<typeof source> }>) =>
      useSavedSecretVaultChoice({ scope: null, source: props.source }), { initialProps: { source: source(['machine-a']) } });
    await act(async () => hook.getCurrent().setAccount('my-team.1password.com'));
    await act(async () => hook.getCurrent().commit());
    expect(hook.getCurrent().current).toBe(true);
    await hook.rerender({ source: other });
    expect(hook.getCurrent()).toMatchObject({ account: '', current: false, target: null });
  });
});
