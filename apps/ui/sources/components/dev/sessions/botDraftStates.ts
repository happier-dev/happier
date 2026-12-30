import type { BotDraftNeed, BotDraftStartModel, BotTemplateDraftModel } from '@/components/sessions/bots/draft/botTemplateDraftModel';
import { t } from '@/text';

const noop = () => {};

const GITHUB: BotDraftNeed = { key: 'github', kind: 'account', name: 'GitHub', serviceId: 'github', purpose: 'It reads the failed checks and logs there.',
  requirement: 'required', state: 'missing', canRepair: true };
const GH_CLI: BotDraftNeed = { key: 'pnpm', kind: 'software', name: 'pnpm', purpose: 'It runs your checks with it.',
  requirement: 'required', state: 'missing', canRepair: true };
const CHANNEL: BotDraftNeed = { key: 'telegram', kind: 'channel', name: 'Telegram', purpose: 'It can tell you there.',
  requirement: 'optional', state: 'missing', canRepair: true };

const filled = (required: readonly string[]) => (value: Readonly<Record<string, unknown>>) =>
  required.every((path) => typeof value[path] === 'string' && value[path] !== '');
/** A program with its own settings: one already answered by its recipe, one only the person knows. */
const RUNNER: BotDraftNeed = { key: 'runner', kind: 'software', name: 'Test runner', purpose: 'It repeats a failed check on your computer.',
  requirement: 'required', state: 'missing', canRepair: true, inputs: {
    hints: { fields: [
      { path: 'channel', title: 'Version', widget: 'select', required: true, options: [{ value: 'stable', label: 'Stable' }, { value: 'next', label: 'Next' }] },
      { path: 'folder', title: 'Folder for its reports', widget: 'text', required: true },
    ] },
    value: { channel: 'stable' }, isComplete: filled(['channel', 'folder']),
  } };
const TRACKER: BotDraftNeed = { key: 'tracker', kind: 'mcp', name: 'Issue tracker', purpose: 'It looks up the issue behind a branch.',
  requirement: 'required', state: 'missing', canRepair: true, inputs: {
    hints: { fields: [
      { path: 'i0', title: 'Address', description: 'Where your team opens its issues.', widget: 'text', required: true },
      { path: 'i1', title: 'Project', description: 'Leave it empty to look in all of them.', widget: 'text' },
    ] },
    value: {}, isComplete: filled(['i0']),
  } };

const BASE: BotTemplateDraftModel = {
  status: 'ready', name: 'CI fixer', version: '1.0', authorName: 'Happier', changed: false, acknowledgeChange: noop,
  computer: { state: 'ready', name: 'Nora’s laptop' }, needs: [GITHUB], repair: noop, askedAtSend: null, repairAndSend: noop, sendAnyway: noop,
};

/** Every state a Bot draft made from a template can be in, for `/dev/docked-composer?state=…`. */
export const BOT_DRAFT_STATES: Readonly<Record<string, BotTemplateDraftModel>> = {
  needs: BASE,
  many: { ...BASE, needs: [GITHUB, GH_CLI, { ...GITHUB, key: 'linear', name: 'Linear', serviceId: 'linear', state: 'ready' }, CHANNEL] },
  optional: { ...BASE, needs: [{ ...GITHUB, state: 'ready' }, CHANNEL] },
  nothing: { ...BASE, needs: [{ ...GITHUB, state: 'ready' }] },
  checking: { ...BASE, needs: [GITHUB, { ...GH_CLI, state: 'checking' }], computer: { state: 'checking', name: 'Nora’s laptop' } },
  offline: { ...BASE, needs: [GITHUB, { ...GH_CLI, state: 'unknown' }], computer: { state: 'offline', name: 'Studio' } },
  ask: { ...BASE, askedAtSend: 'github' },
  give: { ...BASE, needs: [{ ...GITHUB, alreadyConnected: true }] },
  giveAsk: { ...BASE, needs: [{ ...GITHUB, alreadyConnected: true }], askedAtSend: 'github' },
  givenAs: { ...BASE, needs: [{ ...GITHUB, state: 'ready', alreadyConnected: true, connectedAs: 'nora-littlekiln', onRemove: noop }] },
  askMany: { ...BASE, needs: [GITHUB, GH_CLI], askedAtSend: 'pnpm' },
  working: { ...BASE, needs: [{ ...GITHUB, state: 'working' }], askedAtSend: 'github' },
  failed: { ...BASE, needs: [{ ...GH_CLI, state: 'failed' }], askedAtSend: 'pnpm' },
  changed: { ...BASE, changed: true, version: '1.1' },
  pet: { ...BASE, pet: { name: 'Pixel', included: true, onChange: noop } },
  petOff: { ...BASE, pet: { name: 'Pixel', included: false, disabled: true, disabledReason: t('petShare.copyRowUnavailable'), onChange: noop } },
  given: { ...BASE, needs: [{ ...GITHUB, state: 'ready' }, { key: 'docs', kind: 'mcp', name: 'Docs search', purpose: 'It looks up how your tools work.',
    requirement: 'optional', state: 'ready', canRepair: true, onRemove: noop }] },
  inputs: { ...BASE, needs: [RUNNER, TRACKER], upkeep: 'followsSetting' },
  inputsAsk: { ...BASE, needs: [RUNNER, TRACKER], askedAtSend: 'tracker', upkeep: 'startsOff' },
  inputsLast: { ...BASE, needs: [{ ...RUNNER, state: 'needsInput' }], askedAtSend: 'runner' },
  inputsGiven: { ...BASE, needs: [{ ...RUNNER, state: 'ready', inputs: { ...RUNNER.inputs!, value: { channel: 'stable', folder: 'reports' } } }], upkeep: 'followsSetting' },
  loading: { ...BASE, status: 'loading' },
  unavailable: { ...BASE, status: 'unavailable', refusal: { reason: 'This template can’t be opened anymore. Its owner stopped sharing it.', retry: noop } },
};

/** Where the draft starts, for the states where that has something to say. */
export const BOT_DRAFT_STARTS: Readonly<Record<string, BotDraftStartModel>> = {
  off: { computerName: 'Studio', offline: true, computers: [{ key: 'laptop', name: 'Nora’s laptop', use: noop }] },
  offStarts: { computerName: 'Studio', offline: true, startsWhenOn: true, computers: [{ key: 'laptop', name: 'Nora’s laptop', use: noop }] },
  waiting: { computerName: 'Studio', offline: true, startsWhenOn: true, waiting: { machineId: 'studio', withdraw: noop }, computers: [{ key: 'laptop', name: 'Nora’s laptop', use: noop }] },
  waitingAlone: { computerName: 'Studio', offline: true, startsWhenOn: true, waiting: { machineId: 'studio', withdraw: noop }, computers: [] },
  offAlone: { computerName: 'Studio', offline: true, computers: [] },
  refused: { computerName: 'Studio', refusal: { reason: 'Claude isn’t signed in there.' },
    computers: [{ key: 'laptop', name: 'Nora’s laptop', use: noop }, { key: 'office', name: 'Office PC', use: noop }] },
  refusedDetails: { computerName: 'Studio', refusal: { reason: 'Claude isn’t signed in there.', showDetails: noop }, computers: [{ key: 'laptop', name: 'Nora’s laptop', use: noop }] },
  refusedAlone: { computerName: 'Studio', refusal: { reason: 'It didn’t answer in time.' }, computers: [] },
};
