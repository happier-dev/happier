import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { BotDraftNeed, BotDraftStartModel, BotTemplateDraftModel } from './botTemplateDraftModel';

installSettingsViewCommonModuleMocks();

const { BotDraftNeedsStrip, botDraftCardNotice, botDraftNeedsSpeak } = await import('./BotDraftNeedsStrip');
const { BotDraftFootLine } = await import('./BotDraftFootLine');

const github: BotDraftNeed = { key: 'github', kind: 'account', name: 'GitHub', serviceId: 'github', requirement: 'required', state: 'missing', canRepair: true };
const pnpm: BotDraftNeed = { key: 'pnpm', kind: 'software', name: 'pnpm', requirement: 'required', state: 'missing', canRepair: true };
const telegram: BotDraftNeed = { key: 'telegram', kind: 'channel', name: 'Telegram', requirement: 'optional', state: 'missing', canRepair: false };

function model(overrides: Partial<BotTemplateDraftModel> = {}) {
  return {
    status: 'ready', name: 'CI fixer', version: '1.0', authorName: 'Happier', changed: false, acknowledgeChange: vi.fn(),
    computer: { state: 'ready', name: 'Laptop' }, needs: [github], repair: vi.fn(), askedAtSend: null, repairAndSend: vi.fn(), sendAnyway: vi.fn(),
    ...overrides,
  } satisfies BotTemplateDraftModel;
}

describe('a Bot draft made from a template', () => {
  it('aaw-ao- says why its computer could not start it and offers the ones that can, in place', async () => {
    const use = vi.fn();
    const start: BotDraftStartModel = { computerName: 'Studio', refusal: { reason: 'Claude is signed out there.' },
      computers: [{ key: 'nora', name: 'Nora’s laptop', use }] };
    const screen = await renderScreen(<>{botDraftCardNotice({ template: model(), start })}</>);
    expect(screen.getTextContent()).toContain('Claude is signed out there.');
    expect(screen.findByTestId('bot-draft-need-github')).toBeNull();
    await screen.pressByTestIdAsync('bot-draft-start-use-nora');
    expect(use).toHaveBeenCalledOnce();
  });

  it('aaw-ao- keeps what the Bot needs on the strip while its computer is fine, and the question after Send always', async () => {
    const fine = await renderScreen(<>{botDraftCardNotice({ template: model(), start: { computerName: 'Studio', computers: [] } })}</>);
    expect(fine.findByTestId('bot-draft-start')).toBeNull();
    expect(fine.findByTestId('bot-draft-need-github')).not.toBeNull();
    const asked = await renderScreen(<>{botDraftCardNotice({ template: model({ askedAtSend: 'github' }), start: { computerName: 'Studio', offline: true, computers: [] } })}</>);
    expect(asked.findByTestId('bot-draft-start')).toBeNull();
    expect(asked.findByTestId('bot-draft-needs-ask')).not.toBeNull();
  });

  it('aaw-ao- names its version as people say it', async () => {
    const line = async (version: string) => (await renderScreen(<BotDraftFootLine template={model({ version })} />)).getTextContent();
    expect(await line('1.0.0')).toBe(await line('1.0'));
    expect(await line('1.0.2')).not.toBe(await line('1.0'));
  });

  it('aaw-ao- offers each missing need while the person writes, and nothing once all are there', async () => {
    const template = model({ needs: [github, pnpm, telegram] });
    const screen = await renderScreen(<BotDraftNeedsStrip template={template} />);
    await screen.pressByTestIdAsync('bot-draft-need-pnpm');
    expect(template.repair).toHaveBeenCalledExactlyOnceWith('pnpm');
    expect(screen.findByTestId('bot-draft-needs-ask')).toBeNull();
    // A need nobody can fill from here isn't offered.
    expect(screen.findByTestId('bot-draft-need-telegram')).toBeNull();
    expect(botDraftNeedsSpeak(template)).toBe(true);
    expect(botDraftNeedsSpeak(model({ needs: [{ ...github, state: 'ready' }, telegram] }))).toBe(false);
  });

  it('aaw-ao- asks about the missing need after Send, with a way on without it', async () => {
    const template = model({ askedAtSend: 'github' });
    const screen = await renderScreen(<BotDraftNeedsStrip template={template} />);
    expect(screen.findByTestId('bot-draft-needs-ask')).not.toBeNull();
    await screen.pressByTestIdAsync('bot-draft-send-anyway');
    await screen.pressByTestIdAsync('bot-draft-repair-and-send');
    expect(template.sendAnyway).toHaveBeenCalledTimes(1);
    expect(template.repairAndSend).toHaveBeenCalledTimes(1);
  });

  it('aaw-ao- calls a program nobody could look for unknown, and still asks after Send', async () => {
    const unlooked = { ...pnpm, state: 'unknown' as const, canRepair: false };
    expect(botDraftNeedsSpeak(model({ needs: [unlooked] }))).toBe(false);
    const asked = model({ needs: [unlooked], askedAtSend: 'pnpm' });
    expect(botDraftNeedsSpeak(asked)).toBe(true);
    const screen = await renderScreen(<BotDraftNeedsStrip template={asked} />);
    expect(screen.getTextContent()).toContain('needSoftwareUnknown');
    expect(screen.getTextContent()).not.toContain('needSoftwareMissing');
    await screen.pressByTestIdAsync('bot-draft-send-anyway');
    expect(asked.sendAnyway).toHaveBeenCalledOnce();
  });

  it('aaw-ao- does not offer to install programs on a computer that is off', async () => {
    const template = model({ needs: [github, { ...pnpm, state: 'unknown' }], computer: { state: 'offline', name: 'Studio' } });
    const screen = await renderScreen(<BotDraftNeedsStrip template={template} />);
    expect(screen.findByTestId('bot-draft-needs-status')).not.toBeNull();
    expect(screen.findByTestId('bot-draft-need-pnpm')).toBeNull();
    expect(screen.findByTestId('bot-draft-need-github')).not.toBeNull();
  });

  const configurable: BotDraftNeed = { ...pnpm, state: 'needsInput', inputs: {
    hints: { fields: [{ path: 'registry', title: 'Registry', widget: 'text', required: true }] },
    value: {}, isComplete: value => typeof value.registry === 'string' && value.registry.length > 0,
  } };

  it('aaw-ao- edits need fields, disables Save until complete, and clears an unsaved edit on Cancel', async () => {
    const template = model({ needs: [configurable] });
    const screen = await renderScreen(<BotDraftNeedsStrip template={template} />);
    const field = 'bot-draft-need-pnpm-registry';
    const submit = 'bot-draft-repair-and-send';
    await screen.pressByTestIdAsync('bot-draft-need-pnpm');
    expect(screen.findByTestId('bot-draft-need-inputs')).not.toBeNull();
    expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
    await act(async () => { screen.changeTextByTestId(field, 'discard'); });
    await screen.pressByTestIdAsync('bot-draft-need-close');
    await screen.pressByTestIdAsync('bot-draft-need-pnpm');
    expect(screen.findByTestId(submit)?.props.disabled).toBe(true);
    await act(async () => { screen.changeTextByTestId(field, 'garden'); });
    expect(screen.findByTestId(submit)?.props.disabled).toBeFalsy();
    await screen.pressByTestIdAsync(submit);
    expect(template.repair).toHaveBeenCalledExactlyOnceWith('pnpm', { registry: 'garden' });
  });

  it('aaw-ao- submits typed fields from the Send question and keeps ready fields editable', async () => {
    const template = model({ askedAtSend: 'pnpm', needs: [configurable] });
    const asked = await renderScreen(<BotDraftNeedsStrip template={template} />);
    await act(async () => { asked.changeTextByTestId('bot-draft-need-pnpm-registry', 'garden'); });
    await asked.pressByTestIdAsync('bot-draft-repair-and-send');
    expect(template.repairAndSend).toHaveBeenCalledExactlyOnceWith({ registry: 'garden' });
    await asked.unmount();
    const ready = await renderScreen(<BotDraftNeedsStrip template={model({ needs: [{ ...configurable, state: 'ready' }] })} />);
    await ready.pressByTestIdAsync('bot-draft-need-pnpm');
    expect(ready.findByTestId('bot-draft-need-inputs')).not.toBeNull();
  });

  it('aaw-ao- lets a given optional need be taken back before Send', async () => {
    const onRemove = vi.fn();
    const docs: BotDraftNeed = { key: 'mcp:docs', kind: 'mcp', name: 'Docs search', requirement: 'optional', state: 'ready', canRepair: true, onRemove };
    const template = model({ needs: [{ ...github, state: 'ready' }, docs] });
    expect(botDraftNeedsSpeak(template)).toBe(true);
    const screen = await renderScreen(<BotDraftNeedsStrip template={template} />);
    expect(screen.findByTestId('bot-draft-need-github-remove')).toBeNull();
    await screen.pressByTestIdAsync('bot-draft-need-mcp:docs-remove');
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('aaw-ao- says why a pet cannot come along, and does not offer to change it', async () => {
    const screen = await renderScreen(<BotDraftFootLine instructions={{ value: '', onChange: vi.fn() }}
      template={model({ pet: { name: 'Pixel', included: false, disabled: true, disabledReason: 'Pets are off on this Home.', onChange: vi.fn() } })} />);
    await screen.pressByTestIdAsync('bot-draft-instructions-toggle');
    expect(screen.getTextContent()).toContain('Pets are off on this Home.');
    expect(screen.findByTestId('bot-draft-pet')?.props.disabled).toBe(true);
  });

  it('aaw-ao- lets this one Bot do without the weekly memory upkeep, from a template or not', async () => {
    for (const template of [undefined, model({ upkeep: 'followsSetting' })]) {
      const onChange = vi.fn();
      const screen = await renderScreen(<BotDraftFootLine instructions={{ value: '', onChange: vi.fn() }} template={template} upkeep={{ skipped: false, onChange }} />);
      await screen.pressByTestIdAsync('bot-draft-instructions-toggle');
      const choice = screen.findByTestId('bot-draft-skip-upkeep');
      expect(choice?.props.value).toBe(false);
      await act(async () => { choice?.props.onValueChange(true); });
      expect(onChange).toHaveBeenCalledExactlyOnceWith(true);
      await screen.unmount();
    }
  });

  it('aaw-ao- opens its instructions to be written where they stand', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(<BotDraftFootLine template={model({ upkeep: 'startsOff' })} instructions={{ value: 'Ask first.', onChange }} />);
    expect(screen.findByTestId('bot-draft-instructions')).toBeNull();
    expect(screen.findByTestId('bot-draft-upkeep')).toBeNull();
    await screen.pressByTestIdAsync('bot-draft-instructions-toggle');
    expect(screen.findAllByTestId('bot-draft-upkeep')).toHaveLength(1);
    await act(async () => { screen.changeTextByTestId('bot-draft-instructions', 'Never ask.'); });
    expect(onChange).toHaveBeenLastCalledWith('Never ask.');
  });
});
