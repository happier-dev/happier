import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MachineSetupApplyInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineSetupEffectPlanV1Schema, type MachineRecipeStepV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import type { MachineSetupPreparedReview } from './MachineSetupPlanReview';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});
afterEach(() => standardCleanup());

const { MachineSetupPlanReview, MachineSetupReviewFooter } = await import('./MachineSetupPlanReview');

it('discloses visibility of applied setup to a guest at the Apply button', async () => {
    const screen = await renderScreen(<>
        <MachineSetupReviewFooter prepared={{ facts: [{ homeId: 'home', machineId: 'shared', support: [],
            appliedSetupVisibleToOwner: true }] }} cancelTestID="guest-cancel" onCancel={() => {}}
            primary={{ label: 'Apply shared setup', testID: 'guest-apply', onPress: () => {} }} />
        <MachineSetupReviewFooter prepared={{ facts: [{ homeId: 'home', machineId: 'own', support: [] }] }}
            cancelTestID="owner-cancel" onCancel={() => {}}
            primary={{ label: 'Apply own setup', testID: 'owner-apply', onPress: () => {} }} />
    </>);
    expect(screen.getTextContent().split('The owner of this computer can see the setup you apply.')).toHaveLength(2);
});

it('presents a refused setup read with the shared Action sentence instead of a raw envelope diagnostic', async () => {
  const { describeMachineSetupPlanFailure } = await import('./MachineSetupPlanReview');
  const { t } = await import('@/text');
  const failure = { ok: false as const, errorCode: 'invalid_encrypted_envelope', error: 'invalid_encrypted_envelope',
    details: { target: { homeId: 'home', machineId: 'shop' } } };
  expect(describeMachineSetupPlanFailure(failure, () => 'shop-prod')).toBe(`shop-prod · ${t('common.requestFailed')}`);
});

// QA-DEPLOY-1114 #27: the Deploy an app draft read "Machine setup · target_unavailable" for an offline Machine.
it('never presents a refusal code as its sentence, when the error text is only that code', async () => {
  const { describeMachineSetupPlanFailure } = await import('./MachineSetupPlanReview');
  const { t } = await import('@/text');
  const failure = { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable',
    details: { code: 'target_unavailable', diagnostic: { reason: 'own_reachable_machine_absent' } } };
  const description = describeMachineSetupPlanFailure(failure, id => id);
  expect(description).not.toContain('target_unavailable');
  expect(description).toBe(t('pluginRuntime.machineTargetUnavailable'));
});

it('keeps the administrator repair in the shared native Setup review presentation', async () => {
  const { describeMachineSetupPlanFailure } = await import('./MachineSetupPlanReview');
  const remedy = 'Choose an administrator with its own sudo-to-root right, then retry.';
  expect(describeMachineSetupPlanFailure({ ok: false, errorCode: 'native_check_unavailable', error: 'native_check_unavailable',
    details: { kind: 'machineSetup', failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable',
      requiredFact: 'administratorSudoToRoot', remedy } } }, id => id)).toBe(remedy);
});

it('names the refused setup target and keeps its typed reason in the error presented to the person', async () => {
  const { describeMachineSetupPlanFailure } = await import('./MachineSetupPlanReview');
  const description = describeMachineSetupPlanFailure({ ok: false, errorCode: 'permission_denied',
    error: 'Machine access was refused.', details: { target: { homeId: 'home', machineId: 'shop' } } },
  id => id === 'shop' ? 'shop-prod' : id);
  const { t } = await import('@/text');
  expect(description).toBe(`shop-prod · ${t('errors.permissionDenied')}`);
});

it('explains a second package configuration conflict before any native work or approval', async () => {
  const { getMachineSetupDesiredV1 } = await import('@happier-dev/protocol/machines/setup/machineSetupSourcesV1');
  const { prepareMachineSetupPlanV1 } = await import('../../../../../../cli/src/machines/setup/prepareMachineSetupPlan');
  const { describeMachineSetupPlanFailure } = await import('./MachineSetupPlanReview');
  const { t } = await import('@/text');
  const packageChoice = (name: string) => ({ kind: 'softwareRecipe' as const, selection: {
    ref: { pluginId: 'happier.machine.recipes', recipeId: 'install-package', revision: '1' },
    inputs: { package: { manager: 'apt', apt: { name } } },
  } });
  const installed = packageChoice('docker.io');
  const current = await getMachineSetupDesiredV1({
    read: async () => ({ status: 'ready', metadataVersion: 4, metadata: {
      setup: { version: 1, revision: 4, sources: [{ kind: 'direct', setup: { items: [installed] } }], exclusions: [] },
    } }),
    compareAndSwap: async () => { throw new Error('Review cannot publish setup'); },
  });
  const refusal = await prepareMachineSetupPlanV1({ current,
    input: { homeId: 'home', machineId: 'shop', mode: 'effects', sources: [
      { kind: 'direct', setup: { items: [installed, packageChoice('curl')] } },
    ] },
    runNative: async () => { throw new Error('Conflicting intent must not run a process'); },
  });
  expect(refusal).toMatchObject({ ok: false, errorCode: 'machine_setup_conflict' });
  if (!('errorCode' in refusal)) throw new Error('Expected conflicting package configurations');
  const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
  expect(resolveActionExecutionFailureMessage(refusal, 'fallback')).toBe(t('machinePresets.setup.sourceConflict'));
  expect(describeMachineSetupPlanFailure({ ...refusal, details: { target: { homeId: 'home', machineId: 'shop' } } },
    () => 'shop-prod')).toBe(`shop-prod · ${t('machinePresets.setup.sourceConflict')}`);
});

const target = (machineId: string) => ({
  homeId: 'home',
  machineId,
  sources: [],
  desiredRevision: 1,
  recipePlans: [],
});
const reviewPlan = (machineId: string, steps: MachineRecipeStepV1[], satisfied: number[] = []) =>
  MachineSetupEffectPlanV1Schema.parse({
    v: 1, basis: { kind: 'setup', machineId, desiredRevision: 1 }, planDigest: 'd'.repeat(64), steps,
    nativeFacts: steps.map((step, index) => ({ stepId: step.id,
      status: satisfied.includes(index) ? 'satisfied' : 'drifted', facts: {} })),
  });
const names: Record<string, string> = {
  vps: 'vps-1',
  shop: 'shop-prod',
  nl2: 'nl2',
};
type Screen = Awaited<ReturnType<typeof renderScreen>>;
// The composite row that owns the testID (its host children repeat the id without row props).
const row = (screen: Screen, testID: string) =>
  screen.tree.findAll(
    (node) =>
      node.props?.testID === testID && typeof node.props.title === 'string',
  )[0]?.props as { title: string; subtitle?: string; detail?: string; onPress?: () => void } | undefined;

describe('MachineSetupPlanReview', () => {
  it.each([
    { recipeId: 'ssh-fail2ban', values: ['maxretry=5', 'findtime=600', 'bantime=3600', 'maxretry=3', 'findtime=86400', 'bantime=604800'] },
    { recipeId: 'bounded-journal', values: ['SystemMaxUse=1G'] },
    { recipeId: 'caddy', values: ['initial.json', '"happier_private"', '404', '0640'] },
  ])('discloses the applied $recipeId defaults in Plan changes', async ({ recipeId, values }) => {
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/machine-recipes/src/manifest');
    const { resolveMachineRecipeStepInputsV1 } = await import('@happier-dev/protocol/machines/setup/machineRecipeV1');
    const { seedMachineSetupRecipeInputDefaults } = await import('./machineSetupRecipeInputsModel');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const definition = PLUGIN_MANIFEST.contributes.machineRecipes!.find(recipe => recipe.id === recipeId)!;
    const ref = { pluginId: PLUGIN_MANIFEST.id, recipeId, revision: definition.revision };
    const id = `${ref.pluginId}/${recipeId}`;
    const setup = seedMachineSetupRecipeInputDefaults({ items: [{ kind: 'setupRecipe', selection: { ref, inputs: {} } }] },
      { ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [id]: { id, pluginId: ref.pluginId, pluginVersion: '1', definition } } });
    const item = setup.items?.[0];
    if (item?.kind !== 'setupRecipe') throw new Error('Expected a seeded recipe');
    const steps = definition.steps.filter(step => step.kind === 'file').map(step =>
      resolveMachineRecipeStepInputsV1(step, item.selection.inputs, { 'daemon.primaryGroup': 'happier' }));
    const prepared: MachineSetupPreparedReview = { ok: true, facts: [], input: MachineSetupApplyInputV1Schema.parse({
      homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'),
        sources: [{ kind: 'direct', setup }],
        recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: reviewPlan('vps', steps) }],
      }],
    }) };
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={id => names[id] ?? id} />);
    await screen.pressByTestIdAsync('review.changes.files');
    for (const value of values) expect(screen.getTextContent()).toContain(value);
    await screen.unmount();
  });

  it.each([false, true])('discloses an admitted Agent install beside its native changes (native: %s)', async (withNative) => {
    const { t } = await import('@/text');
    const input = MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'vps', targets: [{
      ...target('vps'),
      sources: [{ kind: 'accountPresetOpaque', presetId: 'team-preset', presetRevision: 1, contentEncryptionMode: 'plain' },
        { kind: 'direct', setup: {} }],
      recipePlans: withNative ? [{ sourceIndex: 0, itemIndex: 1, plan: reviewPlan('vps', [
        { id: 'package', kind: 'package', manager: 'apt', packages: [{ name: 'curl' }] },
      ]) }] : [],
      appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: 'machines.agents.install',
        input: { machineId: 'vps', agentId: 'codex', intent: withNative ? 'update' : 'install', waitForTerminal: true } }],
    }] });
    const screen = await renderScreen(<MachineSetupPlanReview testID="review"
      prepared={{ ok: true, input, facts: [] }} nameOf={id => names[id] ?? id} />);
    expect(row(screen, 'review.agent.vps.0.0')).toMatchObject({ title: 'Codex', detail: t(withNative ? 'common.update' : 'common.install') });
    expect(row(screen, 'review.target.vps')?.detail).toBe(t('machinePresets.setup.review.changes', { count: withNative ? 2 : 1 }));
    await screen.unmount();
  });

  it('carries Plan appReviews into facts and discloses selected address and first-run admin setup on the matched app row', async () => {
    const { t } = await import('@/text');
    const { prepareMachineSetupSourcesApplyInput } = await import('./machineSetupReview');
    const appItem = {
      kind: 'app' as const,
      definition: {
        name: 'Uptime Kuma',
        project: { kind: 'create' as const },
        bindings: [],
        definition: {
          from: 'catalogApp' as const,
          templateRef: { sourceId: 'builtin.templates', itemId: 'uptime-kuma', version: '1.23.16', ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` } },
        },
      },
    };
    const sources = [{ kind: 'direct' as const, setup: { items: [appItem] } }];
    const appReviews = [{
      sourceIndex: 0,
      itemIndex: 0,
      actionId: 'deployments.templates.instantiate' as const,
      review: {
        templateRef: appItem.definition.definition.templateRef,
        profiles: [],
        services: ['uptime-kuma'],
        bindings: [],
        generatedSecrets: [],
        domains: [{ key: 'web', service: 'uptime-kuma', containerPort: 3001, protocol: 'https' as const, required: true, hostname: 'status.example.com' }],
        firstRunSetup: true as const,
      },
    }];
    const executeAction = vi.fn().mockResolvedValue({
      ok: true,
      result: {
        desiredRevision: 1,
        sources,
        exclusions: [],
        support: [],
        recipePlans: [],
        appReviews,
        review: {
          target: { homeId: 'home', machineId: 'vps' },
          administratorRequired: false,
          downtime: 'none',
          apps: [{ sourceIndex: 0, itemIndex: 0, kind: 'new' }],
        },
      },
    });
    const prepared = await prepareMachineSetupSourcesApplyInput({
      executeAction: executeAction as never,
      context: { surface: 'ui' },
      homeId: 'home',
      machineId: 'vps',
      combined: false,
      targets: [{ homeId: 'home', machineId: 'vps', desiredRevision: 1, sources }],
      isCurrent: () => true,
    });
    expect(prepared).toMatchObject({ ok: true });
    if (!prepared.ok) return;
    expect(prepared.facts[0]).toHaveProperty('appReviews', appReviews);
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={id => names[id] ?? id} />);
    try {
      const appRow = row(screen, 'review.app.vps.0.0');
      expect(appRow?.title).toBe('Uptime Kuma');
      expect(appRow?.subtitle).toContain('status.example.com');
      expect(appRow?.subtitle).toContain(t('capabilities.store.appPage.firstRunTitle'));
    } finally {
      await screen.unmount();
    }
  });
  it('shows the Plan administrator prerequisite and disables Apply in its shared review footer', async () => {
    const { MachineSetupReviewFooter } = await import('./MachineSetupPlanReview');
    const { MachineSetupPlanReviewV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const { describeActionExecutionPrerequisite } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    const { t } = await import('@/text');
    const { Modal } = await import('@/modal');
    const { setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const homeId = `srv_${'7'.repeat(32)}`;
    const home = await upsertServerProfile({ serverUrl: 'https://setup-review.test', name: 'Setup Home' });
    await setServerProfileIdentityForUrl('https://setup-review.test', homeId);
    const review = MachineSetupPlanReviewV1Schema.parse({ target: { homeId, machineId: 'vps' }, administratorRequired: true,
      administratorUnavailable: { reasonCode: 'mode_none' }, downtime: 'none' });
    const prepared: MachineSetupPreparedReview = { ok: true,
      input: { homeId: 'home', machineId: 'shop', targets: [target('shop'), { ...target('vps'), homeId }] },
      facts: [{ homeId: 'home', machineId: 'shop', support: [], review: {
        target: { homeId: 'home', machineId: 'shop' }, administratorRequired: false, downtime: 'none',
      } }, { homeId, machineId: 'vps', support: [], review }] };
    const onApply = vi.fn();
    const onReplan = vi.fn();
    const screen = await renderScreen(<>
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={id => names[id] ?? id} onReplan={onReplan} />
      <MachineSetupReviewFooter prepared={prepared} nameOf={id => names[id] ?? id}
        onCancel={() => {}} cancelTestID="cancel" primary={{ testID: 'apply', label: 'Apply', onPress: onApply }} />
    </>);
    // A setup is blocked, not a check: it says what is off, and the row under it sets it without leaving the review.
    const prerequisite = t('machinePresets.setup.review.adminOff');
    expect(prerequisite).not.toBe(describeActionExecutionPrerequisite('mode_none')!.message);
    expect(row(screen, 'review.administrator')?.subtitle).toContain(prerequisite);
    const button = screen.tree.findAll(node => node.props?.testID === 'apply' && typeof node.props.title === 'string')[0];
    expect(button?.props.disabled).toBe(true);
    expect(button?.props.accessibilityHint).toContain(prerequisite);
    expect(screen.getTextContent()).toContain('vps-1');
    expect(row(screen, 'review.administrator.access.shop')).toBeUndefined();
    const show = vi.spyOn(Modal, 'show').mockReturnValue('access');
    try {
      const access = row(screen, 'review.administrator.access.vps')!;
      expect(access.title).toBe(t('machineDetailPage.security.grade.recoverAdminAccess'));
      await act(async () => { access.onPress!(); });
      expect(show).toHaveBeenCalledTimes(1);
      const dialog = show.mock.calls[0]![0];
      expect(dialog.props).toMatchObject({ serverId: home.id, machineId: 'vps' });
      // Back from it, the review is planned again: the Machine alone knows what the change allows.
      expect(onReplan).not.toHaveBeenCalled();
      await act(async () => { dialog.onRequestClose!(); });
      expect(onReplan).toHaveBeenCalledTimes(1);
    } finally { show.mockRestore(); }
    await screen.unmount();
    const permitted = { ...prepared, facts: prepared.facts.map(fact => ({ ...fact,
      review: fact.review ? { target: fact.review.target, administratorRequired: fact.review.administratorRequired, downtime: fact.review.downtime } : undefined,
    })) };
    const ready = await renderScreen(<MachineSetupReviewFooter prepared={permitted} nameOf={id => names[id] ?? id}
      onCancel={() => {}} cancelTestID="cancel" primary={{ testID: 'apply', label: 'Apply', onPress: onApply }} />);
    expect(ready.tree.findAll(node => node.props?.testID === 'apply' && typeof node.props.title === 'string')[0]?.props.disabled).toBe(false);
    await ready.unmount();
  });
  it('shows the exact reviewed recipe script and its check in the shared approval surface', async () => {
    const { MachineSetupApplyInputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const body = '#!/bin/bash\nprintf "%s" "$HOME"\n';
    const checkBody = 'test -e /example/vendor\n';
    const selection = { ref: { pluginId: 'example.software', recipeId: 'installer', revision: '1' }, inputs: {} };
    const prepared: MachineSetupPreparedReview = { ok: true,
      input: MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'),
        sources: [{ kind: 'direct', setup: { items: [{ kind: 'setupRecipe', selection }] } }],
        recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: { v: 1,
          basis: { kind: 'setup', machineId: 'vps', desiredRevision: 1, selection },
          steps: [{ id: 'installer', kind: 'script', shell: 'bash', body,
            check: { body: checkBody, unsatisfiedExitCodes: [1] } }],
          nativeFacts: [{ stepId: 'installer', status: 'drifted', facts: {} }], planDigest: 'a'.repeat(64),
        } }],
      }] }), facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
    };
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={id => names[id] ?? id} />);
    await act(async () => { await screen.pressByTestId('review.changes.commands'); });
    // The text-content convenience helper collapses whitespace; inspect the
    // rendered text operand to prove newlines and shell bytes survive intact.
    expect(screen.tree.findAll(node => node.props?.children === body).length).toBeGreaterThan(0);
    expect(screen.tree.findAll(node => node.props?.children === checkBody).length).toBeGreaterThan(0);
    await screen.unmount();
  });
  it('uses the exact opened opaque setup projection for review details without placing its setup on the Action input', async () => {
    const { MachineSetupApplyInputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const body = 'echo retained private setup\n';
    const prepared: MachineSetupPreparedReview = {
      ok: true,
      input: MachineSetupApplyInputV1Schema.parse({
        homeId: 'home',
        machineId: 'vps',
        targets: [{
          ...target('vps'),
          sources: [
            { kind: 'direct', setup: {} },
            { kind: 'accountPresetOpaque', presetId: 'historical', presetRevision: 3, contentEncryptionMode: 'plain' },
          ],
          recipePlans: [],
        }],
      }),
      facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
      sourcePresentations: [{
        homeId: 'home',
        machineId: 'vps',
        sources: [{
          kind: 'opened',
          source: { kind: 'direct', setup: {} },
        }, {
          kind: 'opened',
          presetName: 'Historical',
          source: {
            kind: 'accountPreset',
            presetId: 'historical',
            presetRevision: 3,
            contentEncryptionMode: 'plain' as const, setup: { scripts: [{ body }] },
          },
        }],
      }],
    };
    expect(prepared.input.targets[0]!.sources[1]).not.toHaveProperty('setup');
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />);
    await act(async () => { await screen.pressByTestId('review.changes.commands'); });
    expect(screen.getTextContent()).toContain('$ echo retained private setup');
    await screen.unmount();
  });
  it('reviews a removal input as one named removal without counting retained scripts or toolchain', async () => {
    const { MachineSetupRemoveInputV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
    const prepared = { ok: true as const, input: MachineSetupRemoveInputV1Schema.parse({
      homeId: 'home', machineId: 'vps', desiredRevision: 1,
      sources: [{ kind: 'direct', setup: { toolchain: { adapterId: 'mise', config: '[tools]' }, scripts: [{ body: 'echo retained' }] } }],
      removeItemKeys: ['owned'], removalPlans: [{ itemKey: 'owned', plan: { v: 1,
        basis: { kind: 'setup', machineId: 'vps', desiredRevision: 1, selection: {
          ref: { pluginId: 'example.software', recipeId: 'owned', revision: '1' }, inputs: {} } },
        steps: [{ id: 'remove', kind: 'command', executable: 'rm', args: ['--', 'owned'],
          check: { executable: 'test', args: ['!', '-e', 'owned'], unsatisfiedExitCodes: [1] } }],
        nativeFacts: [{ stepId: 'remove', status: 'drifted', facts: { exitCode: 1 } }], planDigest: 'a'.repeat(64),
      } }],
    }), facts: [{ homeId: 'home', machineId: 'vps', support: [] }] };
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />);
    const { t } = await import('@/text');
    expect(row(screen, 'review.target.vps')?.detail).toBe(t('machinePresets.setup.review.changes', { count: 1 }));
    await act(async () => { await screen.pressByTestId('review.changes.commands'); });
    expect(screen.getTextContent()).toContain('$ rm -- owned');
    expect(screen.getTextContent()).not.toContain('echo retained');
    expect(screen.tree.findAll(node => node.props?.testID === 'review.changes.files')).toHaveLength(0);
    await screen.unmount();
  });

  it('shows a direct Mise-only Plan as a change and discloses its exact config in the shared review', async () => {
    const config = '[tools]\nnode = "22.14.0"';
    const prepared: MachineSetupPreparedReview = {
      ok: true,
      input: { homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'), desiredRevision: 0,
        sources: [{ kind: 'direct', setup: { toolchain: { adapterId: 'mise', config } } }],
      }] },
      facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
    };
    const screen = await renderScreen(<MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />);
    const { t } = await import('@/text');
    expect(row(screen, 'review.target.vps')?.detail).toBe(t('machinePresets.setup.review.changes', { count: 1 }));
    await act(async () => { await screen.pressByTestId('review.changes.files'); });
    expect(screen.getTextContent()).toContain(`mise · ${config}`);
    await screen.unmount();
  });

  it('states each reported fact per Machine and keeps unreported ones unknown, never safe', async () => {
    const prepared = {
      ok: true,
      input: {
        homeId: 'home',
        machineId: 'nl2',
        targets: [target('vps'), target('shop')],
      },
      review: {
        machineId: 'nl2',
        machines: [
          { machineId: 'nl2', online: true },
          { machineId: 'vps', online: true },
        ],
      },
      facts: [
        {
          homeId: 'home',
          machineId: 'vps',
          support: [{ sourceIndex: 0, itemIndex: 0, status: 'unsupported' }],
          review: {
            target: { homeId: 'home', machineId: 'vps' },
            administratorRequired: true,
            downtime: 'none',
          },
        },
        // shop-prod's daemon reported no review facts at all.
        {
          homeId: 'home',
          machineId: 'shop',
          support: [{ sourceIndex: 0, itemIndex: 0, status: 'unverifiable' }],
        },
      ],
    } as MachineSetupPreparedReview;
    const screen = await renderScreen(
      <MachineSetupPlanReview
        testID="review"
        prepared={prepared}
        nameOf={(id) => names[id] ?? id}
        onChangeHost={vi.fn()}
      />,
    );
    const { t } = await import('@/text');
    // One labelled row per fact; each answer names the Machines it holds for, an unreported one says who.
    const administrator = row(screen, 'review.administrator');
    expect(administrator?.title).toBe(t('machinePresets.setup.review.administrator'));
    expect(administrator?.subtitle).toContain(`${t('machinePresets.setup.review.adminNeeded')} · vps-1`);
    expect(administrator?.subtitle).toContain(`${t('machinePresets.setup.review.unknown')} · ${t('machinePresets.setup.review.notReported', { machines: 'shop-prod' })}`);
    expect(administrator?.subtitle).not.toContain(t('machinePresets.setup.review.adminNotNeeded'));
    const downtime = row(screen, 'review.downtime');
    expect(downtime?.subtitle).toContain(`${t('machinePresets.setup.review.downtimeNone')} · vps-1`);
    expect(downtime?.subtitle).toContain(t('machinePresets.setup.review.unknown'));
    // Per-item support is counted on its own Machine, not merged into a fleet claim.
    expect(row(screen, 'review.target.vps')?.subtitle).toBeTruthy();
    expect(row(screen, 'review.target.shop')?.subtitle).not.toBe(
      row(screen, 'review.target.vps')?.subtitle,
    );
    expect(screen.getTextContent()).toContain('nl2');
    await screen.unmount();
  });

  it('says what this setup does with each app, deploying only new ones, and keeps left-out items', async () => {
    const app = (name: string, version: string) => ({
      kind: 'app',
      definition: {
        name,
        project: { kind: 'create' },
        definition: {
          from: 'catalogApp',
          templateRef: { sourceId: 'catalog', itemId: name, ref: { version } },
        },
        bindings: [],
      },
    });
    const source = {
      kind: 'accountPreset',
      presetId: 'web',
      presetRevision: 3,
      contentEncryptionMode: 'plain' as const, setup: {
        items: [
          app('Plausible', '2'),
          app('Uptime Kuma', '2'),
          app('Grafana', '1'),
          app('Metabase', '1'),
          app('Gitea', '1'),
          app('Umami', '1'),
        ],
      },
    };
    const prepared = {
      ok: true,
      input: {
        homeId: 'home',
        machineId: 'vps',
        targets: [{ ...target('vps'), sources: [
          { kind: 'direct', setup: {} },
          { kind: 'accountPresetOpaque', presetId: 'web', presetRevision: 3, contentEncryptionMode: 'plain' },
        ] }],
      },
      facts: [
        {
          homeId: 'home',
          machineId: 'vps',
          support: [],
          // Uptime Kuma was deployed from version 1; this preset now names version 2.
          sourceFacts: {
            'account:web': {
              acceptedAppRuns: [
                { intent: app('Uptime Kuma', '1').definition, homeId: 'home', runId: 'run', sourceKey: 's', blockId: 'b', actionId: 'deployments.deploy' },
                { intent: app('Umami', '1').definition, homeId: 'home', runId: 'run', sourceKey: 's', blockId: 'b', actionId: 'deployments.deploy' },
              ],
            },
          },
          removalOffers: [
            { itemKey: 'a', status: 'eligible', selected: false, item: { kind: 'softwareRecipe', selection: { ref: { pluginId: 'p', recipeId: 'r', revision: '1' }, inputs: {} } } },
            { itemKey: 'b', status: 'notEligible', selected: false, reason: 'preExisting', item: { kind: 'softwareRecipe', selection: { ref: { pluginId: 'p', recipeId: 'q', revision: '1' }, inputs: {} } } },
          ],
          review: {
            target: { homeId: 'home', machineId: 'vps' },
            administratorRequired: false,
            downtime: 'unknown',
            apps: [
              { sourceIndex: 1, itemIndex: 0, kind: 'new' },
              { sourceIndex: 1, itemIndex: 1, kind: 'completed', environmentId: 'env-kuma' },
              { sourceIndex: 1, itemIndex: 2, kind: 'not_completed' },
              { sourceIndex: 1, itemIndex: 3, kind: 'failed' },
              { sourceIndex: 1, itemIndex: 4, kind: 'unknown' },
              { sourceIndex: 1, itemIndex: 5, kind: 'completed' },
            ],
          },
        },
      ],
      sourcePresentations: [{
        homeId: 'home',
        machineId: 'vps',
        sources: [
          { kind: 'opened', source: { kind: 'direct', setup: {} } },
          { kind: 'opened', presetName: 'Web', source },
        ],
      }],
    } as unknown as MachineSetupPreparedReview;
    const screen = await renderScreen(
      <MachineSetupPlanReview
        testID="review"
        prepared={prepared}
        nameOf={(id) => names[id] ?? id}
      />,
    );
    const { t } = await import('@/text');
    const appRow = (index: number) => row(screen, `review.app.vps.1.${index}`);
    // Each app by its own name, with what this setup does to it; only a new one deploys.
    expect(appRow(0)).toMatchObject({ title: 'Plausible', detail: t('machinePresets.setup.review.appNew') });
    expect(appRow(1)?.detail).toBe(t('machinePresets.setup.review.appDeployed'));
    // A deployed app whose pin changed keeps its version; an unchanged one simply stays.
    expect(appRow(1)?.subtitle).toBe(t('machinePresets.setup.review.appPinChanged'));
    expect(appRow(5)?.subtitle).toBe(t('machinePresets.setup.review.appStays'));
    expect(appRow(2)?.detail).toBe(t('machinePresets.setup.review.appStillDeploying'));
    expect(appRow(3)?.detail).toBe(t('machinePresets.setup.review.appFailed'));
    // An app whose state couldn't be read is "Not known" and isn't deployed, never assumed new.
    expect(appRow(4)?.detail).toBe(t('machinePresets.setup.review.unknown'));
    expect(appRow(4)?.subtitle).toBe(t('machinePresets.setup.review.appUnknown', { machine: 'vps-1' }));
    // Items the preset no longer has stay on the Machine (removal starts unticked), each as its own row.
    expect(row(screen, 'review.remove.vps.a')?.subtitle).toBe(t('machinePresets.setup.review.removeStays'));
    expect(row(screen, 'review.remove.vps.b')?.subtitle).toBe(t('machinePresets.setup.review.removeNotEligible.preExisting'));
    // Downtime the Machine reported as unknown reads "Not known", not "None".
    expect(row(screen, 'review.downtime')?.subtitle).toBe(t('machinePresets.setup.review.unknown'));
    await screen.unmount();
  });

  it('lists the apps of a Machine that reported nothing about them as not known, never as new', async () => {
    const source = {
      kind: 'direct',
      setup: {
        items: [
          {
            kind: 'app',
            definition: {
              name: 'Plausible',
              project: { kind: 'create' },
              definition: { from: 'catalogApp', templateRef: { sourceId: 'catalog', itemId: 'plausible', ref: { version: '2' } } },
              bindings: [],
            },
          },
        ],
      },
    };
    const prepared = {
      ok: true,
      input: { homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'), sources: [source] }] },
      // An older daemon: no review at all, so nothing about its apps.
      facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
      sourcePresentations: [{
        homeId: 'home',
        machineId: 'vps',
        sources: [{ kind: 'opened', source }],
      }],
    } as unknown as MachineSetupPreparedReview;
    const screen = await renderScreen(
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />,
    );
    const { t } = await import('@/text');
    expect(row(screen, 'review.app.vps.0.0')).toMatchObject({
      title: 'Plausible',
      detail: t('machinePresets.setup.review.unknown'),
      subtitle: t('machinePresets.setup.review.notReported', { machines: 'vps-1' }),
    });
    await screen.unmount();
  });

  it('breaks down what changes by kind, only for steps not already in place, and counts removals', async () => {
    const prepared: MachineSetupPreparedReview = {
      ok: true,
      input: MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'),
        sources: [{ kind: 'direct', setup: {} }], removeItemKeys: ['old'],
        recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: reviewPlan('vps', [
          { id: 'p', kind: 'package', manager: 'apt', packages: [{ name: 'docker-ce', version: '27.3' }, { name: 'docker-compose-plugin' }] },
          { id: 'f', kind: 'file', path: '/etc/docker/daemon.json', owner: 'root', group: 'root', mode: 0o644, content: { kind: 'literal', value: '{}' } },
          { id: 'g', kind: 'group', name: 'docker', members: ['happier'] },
          { id: 'w', kind: 'firewall', rules: 'x', exposures: [
            { requirementId: 'ssh', hostAddress: '0.0.0.0', hostPort: 22, protocol: 'tcp', exposure: 'public' },
            { requirementId: 'web', hostAddress: '0.0.0.0', hostPort: 443, protocol: 'tcp', exposure: 'public' },
          ] },
          { id: 's', kind: 'serviceUnit', unit: 'docker.service', enabled: true, running: true },
          { id: 'c', kind: 'command', executable: 'corepack', args: ['enable'], check: { executable: 'corepack', args: ['-v'], unsatisfiedExitCodes: [1] } },
          // Already in place: not a change.
          { id: 'f2', kind: 'file', path: '/etc/motd', owner: 'root', group: 'root', mode: 0o644, content: { kind: 'literal', value: 'hi' } },
        ], [6]) }],
        removalPlans: [{ itemKey: 'old', plan: reviewPlan('vps', [{ id: 'r', kind: 'package', manager: 'apt', state: 'absent', packages: [{ name: 'caddy' }] }]) }],
      }] }),
      facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
    };
    const screen = await renderScreen(
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />,
    );
    const { t } = await import('@/text');
    // Packages count their packages; the other pending steps and chosen removal
    // count once each. The file already in place contributes no change.
    expect(row(screen, 'review.target.vps')?.detail).toBe(t('machinePresets.setup.review.changes', { count: 8 }));
    expect(row(screen, 'review.changes.packages')).toMatchObject({
      title: t('machinePresets.setup.review.changeKinds.packages'),
      detail: `${t('machinePresets.setup.review.toInstall', { count: 2 })} · ${t('machinePresets.setup.review.toRemove', { count: 1 })}`,
    });
    expect(row(screen, 'review.changes.files')?.detail).toBe(t('machinePresets.setup.review.changes', { count: 1 }));
    // Each kind opens to the exact operands the Machine will act on.
    for (const kind of ['packages', 'files', 'services']) await act(async () => { await screen.pressByTestId(`review.changes.${kind}`); });
    const text = screen.getTextContent();
    expect(text).toContain('apt · docker-ce 27.3');
    expect(text).toContain('happier → docker');
    expect(text).toContain('docker.service');
    expect(text).toContain('corepack enable');
    expect(text).not.toContain('/etc/motd');
    // Ports say what is reachable from outside afterwards.
    expect(text).toContain(t('machinePresets.setup.review.fromOutside', { ports: '22 and 443' }));
    await screen.unmount();
  });

  it('offers the administrator access choice where it hides the ports a firewall closes', async () => {
    const { setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const homeId = `srv_${'8'.repeat(32)}`;
    await upsertServerProfile({ serverUrl: 'https://firewall-review.test', name: 'Firewall Home' });
    await setServerProfileIdentityForUrl('https://firewall-review.test', homeId);
    const plan = reviewPlan('vps', [{ id: 'w', kind: 'firewall', rules: 'x', exposures: [] }]);
    const prepared = (reviewed: typeof plan): MachineSetupPreparedReview => ({ ok: true,
      input: MachineSetupApplyInputV1Schema.parse({ homeId, machineId: 'vps', targets: [{ ...target('vps'), homeId,
        sources: [{ kind: 'direct', setup: {} }], recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: reviewed }] }] }),
      facts: [{ homeId, machineId: 'vps', support: [] }] });
    const { t } = await import('@/text');
    const unread = await renderScreen(<MachineSetupPlanReview testID="review" nameOf={(id) => names[id] ?? id}
      prepared={prepared({ ...plan, nativeFacts: [{ stepId: 'w', status: 'unavailable', reason: 'needs_admin_to_check', facts: {} }] })} />);
    expect(unread.getTextContent()).toContain(t('machinePresets.setup.review.portsUnread'));
    expect(row(unread, 'review.administrator.access.vps')).toBeDefined();
    await unread.unmount();
    const read = await renderScreen(<MachineSetupPlanReview testID="review" nameOf={(id) => names[id] ?? id}
      prepared={prepared({ ...plan, nativeFacts: [{ stepId: 'w', status: 'drifted', facts: { firewallClosure: {
        staysOpen: [{ protocol: 'tcp', port: 22, name: 'sshd' }], closes: [{ protocol: 'udp', port: 27015, name: 'srcds' }] } } }] })} />);
    expect(read.getTextContent()).toContain(t('machinePresets.setup.review.closesPorts', { ports: 'UDP 27015 (srcds)' }));
    expect(read.getTextContent()).toContain(t('machinePresets.setup.review.staysOpenPorts', { ports: '22 (sshd)' }));
    expect(row(read, 'review.administrator.access.vps')).toBeUndefined();
    await read.unmount();
  });

  it('lists a change several Machines share once, names a Machine only for its own changes, and counts packages, not sources', async () => {
    const shared: MachineRecipeStepV1[] = [
      { id: 'src', kind: 'packageSource', manager: 'apt', path: '/etc/apt/sources.list.d/docker.list', keyPath: '/etc/apt/keyrings/docker.gpg',
        url: 'https://download.docker.com/linux/ubuntu', suite: 'noble', components: ['stable'], architectures: ['amd64'],
        keyUrl: 'https://download.docker.com/linux/ubuntu/gpg', keyFingerprint: '9DC858229FC7DD38854AE2D88D81803C0EBFCD88' },
      { id: 'p', kind: 'package', manager: 'apt', packages: [{ name: 'docker-ce' }, { name: 'docker-ce-cli' }] },
      { id: 'g', kind: 'group', name: 'docker', members: ['happier'] },
    ];
    const prepared: MachineSetupPreparedReview = {
      ok: true,
      input: MachineSetupApplyInputV1Schema.parse({ homeId: 'home', machineId: 'vps', targets: [
        { ...target('vps'), sources: [{ kind: 'direct', setup: {} }], recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: reviewPlan('vps', shared) }] },
        { ...target('shop'), sources: [{ kind: 'direct', setup: {} }], recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: reviewPlan('shop', [...shared,
          { id: 'c', kind: 'command', executable: 'corepack', args: ['enable'], check: { executable: 'corepack', args: ['-v'], unsatisfiedExitCodes: [1] } }]) }] },
      ] }),
      facts: ['vps', 'shop'].map((machineId) => ({ homeId: 'home', machineId, support: [],
        review: { target: { homeId: 'home', machineId }, administratorRequired: true, downtime: 'none' } })),
    };
    const screen = await renderScreen(
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />,
    );
    const { t } = await import('@/text');
    // Two packages to install; the source they come from is listed but isn't a package.
    expect(row(screen, 'review.changes.packages')?.detail).toBe(t('machinePresets.setup.review.toInstall', { count: 2 }));
    // The group change both Machines make reads once, with no names; the command only shop-prod runs names it.
    expect(row(screen, 'review.changes.users')?.detail).toBe(t('machinePresets.setup.review.changes', { count: 1 }));
    const text = screen.getTextContent();
    expect(text.split('happier → docker')).toHaveLength(2);
    expect(text).not.toContain('happier → docker · ');
    expect(text).toContain('corepack enable · shop-prod');
    // One answer for every Machine reads without the list of names.
    expect(row(screen, 'review.administrator')?.subtitle).toBe(t('machinePresets.setup.review.adminNeeded'));
    expect(row(screen, 'review.downtime')?.subtitle).toBe(t('machinePresets.setup.review.downtimeNone'));
    await screen.unmount();
  });

  it('lets the person choose which left-out items to remove, by recipe name, and re-plans with that choice', async () => {
    const ref = (recipeId: string) => ({ pluginId: 'p', recipeId, revision: '1' });
    const offer = (itemKey: string, recipeId: string, rest: Record<string, unknown>) => ({
      itemKey, item: { kind: 'softwareRecipe', selection: { ref: ref(recipeId), inputs: {} } }, ...rest });
    const prepared = {
      ok: true,
      input: { homeId: 'home', machineId: 'vps', targets: [{ ...target('vps'), removeItemKeys: ['b'] }] },
      facts: [{ homeId: 'home', machineId: 'vps', support: [],
        recipeTitles: [{ ref: ref('docker'), title: 'Docker' }, { ref: ref('caddy'), title: 'Caddy' }, { ref: ref('git'), title: 'Git' }],
        removalOffers: [
          offer('a', 'docker', { status: 'eligible', selected: false }),
          offer('b', 'caddy', { status: 'eligible', selected: true }),
          offer('c', 'git', { status: 'notEligible', selected: false, reason: 'unknownOrigin' }),
        ] }],
    } as unknown as MachineSetupPreparedReview;
    const onChangeRemoval = vi.fn();
    const screen = await renderScreen(
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} onChangeRemoval={onChangeRemoval} />,
    );
    const { t } = await import('@/text');
    expect(row(screen, 'review.remove.vps.a')).toMatchObject({ title: 'Docker', subtitle: t('machinePresets.setup.review.removeStays') });
    expect(row(screen, 'review.remove.vps.b')).toMatchObject({ title: 'Caddy', subtitle: t('machinePresets.setup.review.removeChosen') });
    expect(row(screen, 'review.remove.vps.c')).toMatchObject({ title: 'Git', subtitle: t('machinePresets.setup.review.removeNotEligible.unknownOrigin') });
    // Choosing Docker re-plans this Machine with both removals; the not-eligible one has no control.
    const toggle = screen.tree.findAll((node) => node.props?.testID === 'review.remove.vps.a.switch' && typeof node.props.onValueChange === 'function')[0];
    expect(toggle).toBeTruthy();
    toggle!.props.onValueChange(true);
    expect(onChangeRemoval).toHaveBeenCalledWith('vps', ['b', 'a']);
    expect(screen.tree.findAll((node) => node.props?.testID === 'review.remove.vps.c.switch')).toHaveLength(0);
    await screen.unmount();
  });

  it('says where it runs is unknown when no host was reported', async () => {
    const prepared = {
      ok: true,
      input: { homeId: 'home', machineId: 'vps', targets: [target('vps')] },
      facts: [
        {
          homeId: 'home',
          machineId: 'vps',
          support: [],
          review: {
            target: { homeId: 'home', machineId: 'vps' },
            administratorRequired: false,
            downtime: 'possible',
          },
        },
      ],
    } as MachineSetupPreparedReview;
    const screen = await renderScreen(
      <MachineSetupPlanReview
        testID="review"
        prepared={prepared}
        nameOf={(id) => names[id] ?? id}
        onChangeHost={vi.fn()}
      />,
    );
    const { t } = await import('@/text');
    // One Machine: its answer needs no name beside it.
    expect(row(screen, 'review.administrator')?.subtitle).toBe(
      t('machinePresets.setup.review.adminNotNeeded'),
    );
    expect(row(screen, 'review.downtime')?.subtitle).toBe(
      t('machinePresets.setup.review.downtimePossible'),
    );
    expect(row(screen, 'review.host')).toMatchObject({
      title: t('machinePresets.setup.review.runsOn'),
      subtitle: t('machinePresets.setup.review.unknown'),
    });
    await screen.unmount();
  });

  it('names each offline Machine it leaves out by Home and Machine, beside the ones it sets up (SOFTWARE-OFFLINE)', async () => {
    const prepared = {
      ok: true,
      input: { homeId: 'home', machineId: 'vps', targets: [target('vps')] },
      facts: [{ homeId: 'home', machineId: 'vps', support: [] }],
      unavailableTargets: [
        { homeId: 'home', machineId: 'shop', status: 'unavailable', reason: 'offline', errorCode: 'machine_offline' },
      ],
    } as MachineSetupPreparedReview;
    const screen = await renderScreen(
      <MachineSetupPlanReview testID="review" prepared={prepared} nameOf={(id) => names[id] ?? id} />,
    );
    const { t } = await import('@/text');
    const { resolveHomeDisplayLabelForServerIdentity } = await import('@/components/settings/server/homeDisplayName');
    const home = resolveHomeDisplayLabelForServerIdentity('home');
    // The offline Machine is a row of its own under Machines: its name, its Home and native offline reason, and "Left out".
    expect(row(screen, 'review.unavailable.home.shop')).toMatchObject({
      title: 'shop-prod',
      subtitle: t('machinePresets.setup.review.leftOutOffline', { home }),
      detail: t('machinePresets.setup.review.leftOut'),
    });
    // The Machine it sets up keeps its own row and count; nothing waits for the offline one.
    expect(row(screen, 'review.target.vps')?.title).toBe('vps-1');
    await screen.unmount();
  });

  it('says which Machines were offline when none could be planned, and nothing for any other failure', async () => {
    const { describeMachineSetupAllOffline } = await import('./MachineSetupPlanReview');
    const { t } = await import('@/text');
    const offline = (machineId: string) => ({ homeId: 'home', machineId, status: 'unavailable', reason: 'offline', errorCode: 'machine_offline' });
    expect(describeMachineSetupAllOffline({ ok: false, errorCode: 'machine_offline', error: 'machine_offline',
      details: { targets: [offline('vps'), offline('shop')] } }, (id) => names[id] ?? id))
      .toBe(t('machinePresets.setup.review.allOffline', { machines: 'vps-1, shop-prod' }));
    expect(describeMachineSetupAllOffline({ ok: false, errorCode: 'plan_changed', error: 'plan_changed' }, (id) => id)).toBeNull();
  });
});
