import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { USAGE_QUERY_INPUT_FIELDS } from '@happier-dev/protocol/inputs/usageQuery';
import { getActionSpec, listActionSpecs, listUiActionSpecsForPlacement } from '@happier-dev/protocol/actions/actionSpecs';
import { SECRET_REQUEST_ACTION_ID_V1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ARTIFACT_FOLDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { SESSION_ATTENTION_SET_ACTION_ID } from '@happier-dev/protocol/sessions/organization/attentionActionIdsV1';
import {
  getPreferredLanguage,
  hasTranslation,
  preloadTranslations,
  preloadTranslationsForSettings,
  setPreferredLanguageFromSettings,
  t,
  type TranslationKeyNoParams,
} from './i18n';
import { localizeBuiltinInputHints, readBuiltinInputFieldTitle } from './builtinInputPrompts';
import { SUPPORTED_LANGUAGE_CODES } from './_all';
import { readBuiltinWidgetDescriptorV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';

const initialLanguage = getPreferredLanguage();
beforeAll(async () => { await preloadTranslationsForSettings('es'); });
beforeEach(() => { setPreferredLanguageFromSettings('es'); });
afterEach(() => { setPreferredLanguageFromSettings(initialLanguage); });

describe('host input declarations read in the viewer’s language', () => {
  it.each(SUPPORTED_LANGUAGE_CODES)('authors every host form field in %s', async language => {
    await preloadTranslations(language);
    const formPlacements = ['command_palette', 'agent_input_chips', 'run_card', 'run_list'] as const;
    const genericForms = formPlacements.flatMap(placement => listUiActionSpecsForPlacement(placement));
    const additionalForms = [
      getActionSpec(WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1), getActionSpec(WORKFLOW_RUN_CANCEL_ACTION_ID_V1),
      getActionSpec(ARTIFACT_FOLDER_SET_ACTION_ID_V1), getActionSpec(SECRET_REQUEST_ACTION_ID_V1),
      getActionSpec('artifact.delete'), getActionSpec('scm.hostingRepository.publish'),
    ];
    // A Workflow Code step's Ask names its own rows, and a shared check's review the fields of the steps it runs.
    const labels = new Map(['Workflow', 'Step', 'Code'].map(label => [label, 'Workflow Code step']));
    for (const actionId of ['machines.command.run', 'webhooks.call'] as const) {
      for (const field of getActionSpec(actionId).inputHints?.fields ?? []) labels.set(field.title, `${actionId}:${field.path}`);
    }
    for (const spec of [...genericForms, ...additionalForms]) {
      for (const field of spec.inputHints?.fields ?? []) labels.set(field.title, `${spec.id}:${field.path}`);
    }

    // These Action entry points request only the named operands. Their other inputs are already bound.
    const partialForms = [
      [SESSION_ATTENTION_SET_ACTION_ID, (path: string) => path === 'remindAt'],
      [INBOX_NOTICE_REMINDER_SET_ACTION_ID_V1, (path: string) => path === 'remindAt'],
      [PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1.submit, (path: string) => path.startsWith('batch.')],
      [PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1.status, (path: string) => path.startsWith('batch.')],
      ['browser.extensions.install', (path: string) => path === 'machineId' || path === 'profileId'],
    ] as const;
    for (const [actionId, isPresented] of partialForms) {
      for (const field of getActionSpec(actionId).inputHints?.fields ?? []) {
        if (isPresented(field.path)) labels.set(field.title, `${actionId}:${field.path}`);
      }
    }
    const missing = [...labels].flatMap(([label, at]) => readBuiltinInputFieldTitle(label, language)?.trim()
      ? [] : [`${label} (${at})`]);
    expect(missing).toEqual([]);
    if (language === 'de') {
      expect(readBuiltinInputFieldTitle('Session', language)).toBe('Session');
      expect(readBuiltinInputFieldTitle('Run id', language)).toBe('Lauf');
    }
  });

  it('names every field title and choice an Action writes as a translation key (VC p380)', () => {
    // A key that names no copy reads raw on the card: "sharing.expiresOn" stood on the public-link approval.
    const keyLike = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/;
    const unresolved = listActionSpecs().flatMap(spec => [...(spec.approvalPresentation?.inputHints?.fields ?? []), ...(spec.inputHints?.fields ?? [])]
      .flatMap(field => [field.title, ...(field.options ?? []).map(option => option.labelKey)])
      .filter((key): key is string => typeof key === 'string' && keyLike.test(key) && !hasTranslation(key))
      .map(key => `${spec.id}: ${key}`));
    expect(unresolved).toEqual([]);
  });
  it('localizes the shared chart own inputs without changing their Style identities', () => {
    const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_rhythm' })!;
    const fields = localizeBuiltinInputHints(descriptor.inputs!).fields;
    expect(fields.find(field => field.path === 'colourBy')!.title).toBe(t('usage.board.charts.inputColourBy'));
    expect(fields.find(field => field.path === 'style')!.options!.find(option => option.value === 'sky')!.label).toBe(t('usage.board.charts.inputSky'));
    expect(fields.find(field => field.path === 'style')!.options!.map(option => option.value)).toEqual(['heatmap', 'weekdayHour', 'sky', 'weekTide', 'daylight',
      'ninetyPlanets', 'streakThread', 'weeksSkyline', 'daysOnSurface', 'ringedStreaks', 'aroundPeriod']);
  });
  it('localizes the Shipped Accent choice without changing its stored value', () => {
    const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_outcomes' })!;
    const fields = localizeBuiltinInputHints(descriptor.inputs!).fields;
    expect(fields.find(field => field.path === 'colourBy')?.options).toContainEqual({ value: 'accent', label: 'Acento' });
  });
  it('names the Cost basis chart style apart from the cost filter of the same card', () => {
    const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'usage_cost_facts' })!;
    const fields = localizeBuiltinInputHints(descriptor.inputs!).fields;
    expect(fields.find(field => field.path === 'costBasis')?.title).toBe(t('usage.costMode'));
    expect(fields.find(field => field.path === 'style')?.options)
      .toContainEqual({ value: 'basis', label: t('usage.board.page.basisTitle') });
  });
  it('localizes the current Usage inputs’ titles, choices and placeholders (F4 D-11)', () => {
    const fields = localizeBuiltinInputHints({
      fields: [...USAGE_QUERY_INPUT_FIELDS],
    }).fields;
    const byPath = Object.fromEntries(
      fields.map((field) => [field.path, field]),
    );
    const titleKeys = {
      period: 'usage.board.page.periodLabel',
      agents: 'usage.board.page.filterAgents',
      machines: 'usage.board.page.filterMachines',
      projects: 'usage.board.page.filterProjects',
      sources: 'usage.board.page.filterSources',
      session: 'widgetAdd.inputLabels.session',
      costBasis: 'usage.costMode',
      metric: 'widgetAdd.inputLabels.metric',
      breakdown: 'widgetAdd.inputLabels.groupBy',
    } satisfies Record<string, TranslationKeyNoParams>;
    const optionKeys = {
      Automatic: 'usage.board.page.costBasisAuto',
      Reported: 'usage.board.page.costBasisReported',
      Estimated: 'usage.board.page.costBasisEstimated',
      'API equivalent': 'widgetAdd.inputLabels.apiEquivalent',
      Tokens: 'usage.tokens',
      Cost: 'usage.cost',
      Sessions: 'usage.board.charts.metric_sessions',
      'Busy time': 'usage.board.charts.metric_busy',
      'Accepted steers': 'usage.board.charts.metric_steering',
      'Peak parallel': 'usage.board.charts.metric_peakParallel',
    } satisfies Record<string, TranslationKeyNoParams>;
    // Exercise the real locale reader; legitimate cognates need not differ from English.
    expect(getPreferredLanguage()).toBe('es');
    expect(t('usage.board.page.filterProjects')).not.toBe('Projects');
    expect(t('usage.board.page.filterProjects')).not.toBe('usage.board.page.filterProjects');
    for (const field of fields) {
      const titleKey = titleKeys[field.path as keyof typeof titleKeys];
      expect(titleKey, field.path).toBeDefined();
      expect(field.title, field.path).toBe(t(titleKey));
      const source = USAGE_QUERY_INPUT_FIELDS.find((candidate) => candidate.path === field.path)!;
      for (const [index, option] of (field.options ?? []).entries()) {
        const original = source.options![index]!;
        const key = optionKeys[original.label as keyof typeof optionKeys];
        expect(key, `${field.path}:${String(option.value)}`).toBeDefined();
        expect(option.label).toBe(t(key));
        expect(option.value).toEqual(original.value);
      }
      expect(field.prompt).toBe(source.prompt);
    }
    for (const path of ['agents', 'machines', 'projects', 'sources']) {
      expect(byPath[path]!.placeholder).toBe(t('usage.board.page.filterAllOf', {
        what: byPath[path]!.title.toLocaleLowerCase(),
      }));
    }
    // Values are never touched: only what people read changes.
    expect(byPath.metric!.options!.map((option) => option.value)).toEqual([
      'tokens',
      'cost',
      'sessions', 'busy', 'steering', 'peakParallel',
    ]);
  });
  it('localizes an explicit host question without inventing one for a declaration that has none', () => {
    const fields = localizeBuiltinInputHints({ fields: [
      { path: 'project', title: 'Project', widget: 'text', prompt: 'Which projects?' },
      { path: 'machine', title: 'Machine', widget: 'text' },
    ] }).fields;
    expect(fields[0]!.prompt).toBe(t('widgetAdd.prompts.projects'));
    expect(fields[0]!.prompt).not.toBe('Which projects?');
    expect(fields[0]!.prompt).not.toBe('widgetAdd.prompts.projects');
    expect(fields[1]!.prompt).toBeUndefined();
  });
  it('leaves a plugin-authored title it does not know as written', () => {
    expect(
      localizeBuiltinInputHints({
        fields: [{ path: 'repo', title: 'Repository slug', widget: 'text' }],
      }).fields[0]!.title,
    ).toBe('Repository slug');
  });
});
