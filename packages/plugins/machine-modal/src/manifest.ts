import { definePlugin } from '@happier-dev/plugin-sdk';
import { machinePresentationLabel, machineCheckPresentation } from './ui/translations.js';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionContribution } from '@happier-dev/plugin-sdk/actions';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  observeMachineProvisionerNativeRead, projectMachineProvisionerActionFailure, projectMachineProvisionerOptionsFailure,
  MachineProvisionerBootstrapCarrierV1Schema, MachineProvisionerCheckResultV1Schema, MachineProvisionerNativeCauseV1Schema,
  MachineProvisionerNativeExecResultV1Schema, MachineProvisionerObservationV1Schema,
  MachineProvisionerOptionsResultV1Schema, MachineProvisionerPutFileResultV1Schema,
} from '@happier-dev/plugin-sdk/machine-provisioners';
import type { MachineProvisionerAuthorDefinitionV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { modalAccountAuthentication, MODAL_ACCOUNT_ID, MODAL_ACCOUNT_PURPOSE, MODAL_CONNECTED_ACCOUNT_RUNTIME } from './machine/connectedAccount.js';
import { MODAL_BILLING, MODAL_PLUGIN_ID, MODAL_PROVISIONER_ID } from './machine/roles.js';
import { MODAL_ROLE_SCHEMAS, MODAL_RECONCILIATION_SCHEMAS, ModalOptionsInputV1Schema, ModalNativeOperationV1Schema, ModalLaunchV1Schema, ModalResourceV1Schema } from './machine/schemas.js';
import { invokeScopedModalRole } from './machine/scopedSdk.js';
import { MODAL_CONFIGURATION_LABELS } from './ui/translations.js';
import { ModalPreparationInputSchema, ModalPreparedArtifactSchema, ModalPreparationOperationSchema, MODAL_PREPARATION_SCHEMAS } from './machine/preparation.js';

const networkAccess = 'modal-network';
const defaults = { scopes: ['machine'], surfaces: ['cli', 'plugin'], hostAccess: [MODAL_ACCOUNT_PURPOSE, networkAccess] } as const;
const effectConfirmation = { confirmation: { title: { key: 'plugins.machineModal.text.approveThisModalOperationQuestion', fallback: 'Approve this Modal operation?' },
  body: { key: 'plugins.machineModal.text.operateTheReviewedSandboxUsingItsSelected', fallback: 'Operate the reviewed Sandbox using its selected credential and native lifetime.' }, confirmLabel: { key: 'bundledPlugins.shared.continue', fallback: 'Continue' } } } as const;
const destroyConfirmation = { confirmation: { title: { key: 'plugins.machineModal.text.endThisModalSandboxQuestion', fallback: 'End this Modal Sandbox?' },
  body: { key: 'plugins.machineModal.text.terminateThisExactSandboxItsRunningCompute', fallback: 'Terminate this exact Sandbox. Its running compute and filesystem will be lost.' }, confirmLabel: { key: 'plugins.machineModal.text.endSandbox', fallback: 'End Sandbox' } } } as const;
function code(error: unknown) {
  return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'modal_unavailable';
}
function configurationLabel(id: keyof typeof MODAL_CONFIGURATION_LABELS.en) {
  return { key: `machineModal.configure.${id}`, fallback: MODAL_CONFIGURATION_LABELS.en[id] };
}

export const MODAL_MACHINE_PROVISIONER = {
  title: 'Modal', icon: 'cloud', resourceKind: 'modal-sandbox', schemaVersion: 1,
  enrollmentRole: 'sandbox',
  kindTitle: machinePresentationLabel('kind'), description: machinePresentationLabel('description'),
  launchSchema: ModalLaunchV1Schema.jsonSchema, resourceSchema: ModalResourceV1Schema.jsonSchema, resourceIdPath: 'sandboxId',
  platforms: ['darwin', 'linux', 'win32'], prerequisites: [],
  billing: MODAL_BILLING, retention: { supportedIntents: ['delete'], finiteOnly: true },
  actions: { check: 'check', options: 'options', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
  nativeDurationInput: { path: 'timeoutMs', unit: 'milliseconds' },
  bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' },
  reconciliation: { nativeOperationSchema: ModalNativeOperationV1Schema.jsonSchema, action: 'reconcile' },
  preparation: { inputSchema: ModalPreparationInputSchema.jsonSchema, artifactSchema: ModalPreparedArtifactSchema.jsonSchema,
    nativeOperationSchema: ModalPreparationOperationSchema.jsonSchema, artifactLaunchPath: 'launch',
    actions: { build: 'prepare-build', inspect: 'prepare-inspect', destroy: 'prepare-destroy' } },
} satisfies MachineProvisionerAuthorDefinitionV1;

export const MODAL_PLUGIN = definePlugin({
  id: MODAL_PLUGIN_ID, version: '0.0.0', displayName: { key: 'plugin.machineModal.name', fallback: 'Modal Machines' },
  // The provider's own mark beside its name in Machines: Modal's mark from Simple Icons 13.21.0 (CC0-1.0), monochrome so the host draws it in ink.
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
  description: { key: 'plugin.machineModal.description', fallback: 'Finite Modal Sandboxes with private native bootstrap IO.' }, entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [{ id: MODAL_ACCOUNT_PURPOSE, capability: 'connectedAccounts',
    reason: 'Use the exact reviewed Modal token and profile.',
    scope: { serviceRefs: [MODAL_ACCOUNT_ID], operations: ['select', 'use'], materializationKinds: ['environment'] },
  }, { id: networkAccess, capability: 'network', reason: 'Operate the exact reviewed Modal Sandbox through its native SDK.',
    scope: { targets: [{ kind: 'connectedAccountOrigin', service: MODAL_ACCOUNT_ID }, { kind: 'httpsHostSuffix', hostSuffix: 'modal.com' },
      { kind: 'httpsHostSuffix', hostSuffix: 'modal.run' }] },
  }], optional: [] },
  connectedAccountDescriptors: { [MODAL_ACCOUNT_ID]: {
    declaration: { title: 'Modal', description: { key: 'plugins.machineModal.text.runCodingSessionsInModalSandboxes', fallback: 'Run coding sessions in Modal Sandboxes.' }, ui: { category: 'cloud-machines' }, capabilities: ['keyCheckedAtFirstUse'],
      authentication: { account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual',
      setup: { url: 'https://modal.com/settings/tokens', createKeyTitle: { key: 'plugins.machineModal.text.openModalApiTokens', fallback: 'Open Modal API tokens' },
        checklist: [{ key: 'plugins.machineModal.text.openYourWorkspaceSettingsInTheModal', fallback: 'Open your workspace settings in the [Modal Dashboard].' }, { key: 'plugins.machineModal.text.createAnApiTokenThenPasteIts', fallback: 'Create an API token, then paste its token ID and token secret here.' }],
        shapeHint: { key: 'plugins.machineModal.text.useTheApiTokenIdAkAnd', fallback: 'Use the API token ID (ak-…) and secret (as-…), not a Web Function proxy token.' } },
      outcomeReconciliation: 'none', directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
      credentialFieldKeys: { tokenId: 'tokenId', tokenSecret: 'tokenSecret' },
      fields: [{ id: 'tokenId', title: { key: 'plugins.machineModal.text.tokenId', fallback: 'Token ID' }, schema: { type: 'string', minLength: 1 }, secret: true },
        { id: 'tokenSecret', title: { key: 'plugins.machineModal.text.tokenSecret', fallback: 'Token secret' }, schema: { type: 'string', minLength: 1 }, secret: true }],
      configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [{ id: 'serverUrl', title: { key: 'plugins.machineModal.text.modalApiOrigin', fallback: 'Modal API origin' }, semantic: 'connectedAccountOrigin',
        schema: { type: 'string', minLength: 1 }, required: true, secret: false,
        // The host allows no default for an address an account signs in at, so the field shows Modal's own.
        presentation: { placeholder: 'https://api.modal.com' } },
      { id: 'environment', title: { key: 'plugins.machineModal.text.modalEnvironment', fallback: 'Modal environment' }, schema: { type: 'string' }, required: false, secret: false }] },
    }] } }, runtime: MODAL_CONNECTED_ACCOUNT_RUNTIME, accountRuntime: modalAccountAuthentication,
  } },
  machineProvisioners: { [MODAL_PROVISIONER_ID]: MODAL_MACHINE_PROVISIONER },
  actions: {
    check: { ...defaults, title: { key: 'plugins.machine.modal.actions.check', fallback: 'Check Modal availability' }, dangerLevel: 'safe', inputSchema: MODAL_ROLE_SCHEMAS.checkInput,
      resultSchema: MachineProvisionerCheckResultV1Schema, async run(input, context) {
        try { return machineCheckPresentation(MachineProvisionerCheckResultV1Schema.parse(await invokeScopedModalRole('check', input, context))); }
        catch (error) { return projectMachineProvisionerActionFailure(error, () => machineCheckPresentation({ available: false, code: code(error) })); }
      } },
    options: { ...defaults, title: { key: 'plugins.machine.modal.actions.options', fallback: 'Read Modal choices' }, dangerLevel: 'safe', inputSchema: ModalOptionsInputV1Schema,
      inputHints: { fields: [
        { path: 'appReference', title: configurationLabel('appReference'), widget: 'text', required: true },
        { path: 'imageReference', title: configurationLabel('imageReference'), widget: 'text', required: true },
        { path: 'resources.cpu', role: 'cpu', title: configurationLabel('cpu'), widget: 'number', required: true },
        { path: 'resources.memoryMb', title: configurationLabel('memoryMb'), widget: 'integer', required: true },
        { path: 'timeoutMs', title: configurationLabel('timeoutMs'), widget: 'integer', required: true,
          description: configurationLabel('timeoutDescription') },
      ] } satisfies NonNullable<ActionContribution['inputHints']>,
      resultSchema: MachineProvisionerOptionsResultV1Schema, async run(input, context) {
        try { return MachineProvisionerOptionsResultV1Schema.parse(await invokeScopedModalRole('options', input, context)); }
        catch (error) {
          const reason = code(error);
          if (reason !== 'credential_unavailable') throw error;
          const details = isPluginError(error) ? error.details : undefined;
          const cause = MachineProvisionerNativeCauseV1Schema.safeParse(
            details && typeof details === 'object' && 'nativeCause' in details ? details.nativeCause : undefined);
          return projectMachineProvisionerOptionsFailure(reason, cause.success ? cause.data : undefined,
            { pluginId: MODAL_PLUGIN_ID, localId: MODAL_ACCOUNT_ID });
        }
      } },
    acquire: { ...defaults, ...effectConfirmation, title: { key: 'plugins.machine.modal.actions.acquire', fallback: 'Acquire finite Modal Sandbox' }, dangerLevel: 'writesRemote', changesAccount: true, inputSchema: MODAL_ROLE_SCHEMAS.acquireInput,
      resultSchema: MODAL_RECONCILIATION_SCHEMAS.result, async run(input, context) {
        try { return MODAL_RECONCILIATION_SCHEMAS.result.parse(await invokeScopedModalRole('acquire', input, context)); }
        catch (error) { const reason = code(error);
          // Worker qualification fails before the native allocation role runs.
          return projectMachineProvisionerActionFailure(error, () => {
            if (reason === 'credential_unavailable') return { kind: 'rejected' as const, code: 'credential_unavailable' as const };
            if (input.managedId) return { kind: 'pending' as const, nativeOperationRef: {
              contributionRef: { pluginId: MODAL_PLUGIN_ID, localId: MODAL_PROVISIONER_ID }, schemaVersion: 1,
              value: { appReference: input.launch.appReference, managedId: input.managedId },
            } };
            return { kind: 'unknown' as const, recovery: { reference: input.launch.appReference, reason } };
          });
        }
      } },
    reconcile: { ...defaults, title: { key: 'plugins.machine.modal.actions.reconcile', fallback: 'Recover retained Modal Sandbox' }, dangerLevel: 'safe',
      inputSchema: MODAL_RECONCILIATION_SCHEMAS.input, resultSchema: MODAL_RECONCILIATION_SCHEMAS.result,
      async run(input, context) { return MODAL_RECONCILIATION_SCHEMAS.result.parse(await invokeScopedModalRole('reconcile', input, context)); } },
    bootstrap: { ...defaults, ...effectConfirmation, title: { key: 'plugins.machine.modal.actions.bootstrap', fallback: 'Resolve private Modal bootstrap transport' }, dangerLevel: 'writesRemote', inputSchema: MODAL_ROLE_SCHEMAS.bootstrapInput,
      resultSchema: MachineProvisionerBootstrapCarrierV1Schema, async run(input, context) {
        return MachineProvisionerBootstrapCarrierV1Schema.parse(await invokeScopedModalRole('bootstrap', input, context));
      } },
    inspect: { ...defaults, title: { key: 'plugins.machine.modal.actions.inspect', fallback: 'Inspect retained Modal Sandbox' }, dangerLevel: 'safe', inputSchema: MODAL_ROLE_SCHEMAS.resourceInput,
      resultSchema: MachineProvisionerObservationV1Schema, async run(input, context) {
        try { return MachineProvisionerObservationV1Schema.parse(await invokeScopedModalRole('inspect', input, context)); }
        catch (error) { return projectMachineProvisionerActionFailure(error, () => observeMachineProvisionerNativeRead(context.invokedAtMs, { kind: 'unknown', reason: code(error) })); }
      } },
    destroy: { ...defaults, ...destroyConfirmation, title: { key: 'plugins.machine.modal.actions.destroy', fallback: 'Terminate exact Modal Sandbox' }, dangerLevel: 'destructive', changesAccount: true, inputSchema: MODAL_RECONCILIATION_SCHEMAS.destroyInput,
      resultSchema: MODAL_RECONCILIATION_SCHEMAS.destroyResult, async run(input, context) {
        try { return MODAL_RECONCILIATION_SCHEMAS.destroyResult.parse(await invokeScopedModalRole('destroy', input, context)); }
        catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown' as const, code: code(error) })); }
      } },
    'prepare-build': { ...defaults, title: { key: 'plugins.machine.modal.actions.prepare-build', fallback: 'Prepare Modal image' }, dangerLevel: 'writesRemote', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineModal.text.prepareThisModalImageQuestion', fallback: 'Prepare this Modal image?' }, body: { key: 'plugins.machineModal.text.providerChargesApplyForComputeAndImage', fallback: 'Provider charges apply for compute and image storage. See https://modal.com/pricing. Exit images expire after 30 days.' } },
      inputSchema: MODAL_PREPARATION_SCHEMAS.buildInput, resultSchema: MODAL_PREPARATION_SCHEMAS.buildResult,
      async run(input, context) { return MODAL_PREPARATION_SCHEMAS.buildResult.parse(await invokeScopedModalRole('prepareBuild', input, context)); } },
    'prepare-inspect': { ...defaults, title: { key: 'plugins.machine.modal.actions.prepare-inspect', fallback: 'Inspect prepared Modal image' }, dangerLevel: 'safe',
      inputSchema: MODAL_PREPARATION_SCHEMAS.inspectInput, resultSchema: MODAL_PREPARATION_SCHEMAS.inspectResult,
      async run(input, context) { return MODAL_PREPARATION_SCHEMAS.inspectResult.parse(await invokeScopedModalRole('prepareInspect', input, context)); } },
    'prepare-destroy': { ...defaults, title: { key: 'plugins.machine.modal.actions.prepare-destroy', fallback: 'Delete prepared Modal image' }, dangerLevel: 'destructive', changesAccount: true,
      confirmation: { title: { key: 'plugins.machineModal.text.deleteThisModalImageQuestion', fallback: 'Delete this Modal image?' }, body: { key: 'plugins.machineModal.text.stopItsBuildAndPermanentlyDeleteThis', fallback: 'Stop its build and permanently delete this owned prepared image.' } },
      inputSchema: MODAL_PREPARATION_SCHEMAS.destroyInput, resultSchema: MODAL_PREPARATION_SCHEMAS.destroyResult,
      async run(input, context) { return MODAL_PREPARATION_SCHEMAS.destroyResult.parse(await invokeScopedModalRole('prepareDestroy', input, context)); } },
    exec: { ...defaults, ...effectConfirmation, title: { key: 'plugins.machine.modal.actions.exec', fallback: 'Execute private Modal bootstrap IO' }, dangerLevel: 'writesRemote', inputSchema: MODAL_ROLE_SCHEMAS.execInput,
      resultSchema: MachineProvisionerNativeExecResultV1Schema, async run(input, context) {
        return MachineProvisionerNativeExecResultV1Schema.parse(await invokeScopedModalRole('exec', input, context));
      } },
    'put-file': { ...defaults, ...effectConfirmation, title: { key: 'plugins.machine.modal.actions.put-file', fallback: 'Write private Modal bootstrap file' }, dangerLevel: 'writesRemote', inputSchema: MODAL_ROLE_SCHEMAS.putFileInput,
      resultSchema: MachineProvisionerPutFileResultV1Schema, async run(input, context) {
        try { return MachineProvisionerPutFileResultV1Schema.parse(await invokeScopedModalRole('putFile', input, context)); }
        catch (error) { return projectMachineProvisionerActionFailure(error, () => ({ kind: 'unknown' as const, code: code(error) })); }
      } },
  },
  ui: { translations: [
    { locale: "en", resourceId: "i18n-en" },
    { locale: "de", resourceId: "i18n-de" },
    { locale: "ru", resourceId: "i18n-ru" },
    { locale: "pl", resourceId: "i18n-pl" },
    { locale: "es", resourceId: "i18n-es" },
    { locale: "fr", resourceId: "i18n-fr" },
    { locale: "it", resourceId: "i18n-it" },
    { locale: "pt", resourceId: "i18n-pt" },
    { locale: "ca", resourceId: "i18n-ca" },
    { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
    { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
    { locale: "ja", resourceId: "i18n-ja" },
  ] },
});

export const PLUGIN_MANIFEST = MODAL_PLUGIN.manifest;
