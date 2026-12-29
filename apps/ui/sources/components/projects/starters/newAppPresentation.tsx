import * as React from 'react';

import type { ProjectStarterReceiptRetryV1 } from '@happier-dev/protocol/projects/starters/createV1';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { resolveLocalFeaturePolicyEnabled } from '@/sync/domains/features/featureLocalPolicy';
import { COMMAND_SURFACE_WEB_PLACEMENT } from '@/modal/components/card/commandSurfaceCard';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import type { QualifiedMachineV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { DeploySuggestionCatalogV1, DeploySuggestionRecommendationV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import type { DeploymentRailpackPreparation } from '../deployments/DeploymentRailpackFields';
import type { StarterReference } from './NewAppScreen';
import type { StarterCreateOutcome } from './newAppDraft';

const loadNewAppScreen = () => import('./NewAppScreen');
const LazyNewAppScreen = retryableLazy(async () => {
  const module = await loadNewAppScreen();
  return { default: module.NewAppScreen };
});

/** Warms the lazy New app screen chunk where a Publish/New app entrance is presented. */
export function prefetchNewAppScreen(): void {
  void loadNewAppScreen();
}

/** A Project checkout without a saved Source: carried into Deploy an app so the flow opens on this Project. */
export type NewAppProjectCheckoutContext = Readonly<{
  serverId: string;
  machineId: string;
  path: string;
  projectName?: string | null;
}>;

/** What the entrance already knows: a Project's Deploy an app opens with that Project's code chosen as Your code. */
export type NewAppSuggestionContext = Readonly<{
  description: string;
  recommendation: DeploySuggestionRecommendationV1;
  catalog: DeploySuggestionCatalogV1;
}>;
export type NewAppStarterReceipt = Readonly<{
  scope: ServerAccountScope;
}> & (Readonly<{ outcome: Extract<StarterCreateOutcome, { kind: 'created' | 'outcomeUnknown' }>; retry?: undefined }>
  | Readonly<{ outcome: Extract<StarterCreateOutcome, { kind: 'failed' }>; retry: ProjectStarterReceiptRetryV1 }>);

export type NewAppContext = Readonly<{
  serverId?: string | null;
  starterReceipt?: NewAppStarterReceipt | null;
  projectSourceId?: string | null; startOn?: 'describe' | null; suggestion?: NewAppSuggestionContext | null;
  projectSourceServerId?: string | null;
  projectCheckout?: NewAppProjectCheckoutContext | null;
  prepareRailpack?: DeploymentRailpackPreparation | null;
  /** An app chosen before the flow opens (a database beside an app): it opens on Where, in the Project it came from. */
  catalogApp?: RegistryCatalogItemSummary | null;
}>;

function NewAppDialog(props: CustomModalInjectedProps & NewAppContext & Readonly<{ onClone?: (() => void) | null;
  starter?: StarterReference | null; machine?: QualifiedMachineV1 | null }>) {
  return (
    <React.Suspense fallback={null}>
      <LazyNewAppScreen onClose={props.onClose} setChrome={props.setChrome} onClone={props.onClone} starter={props.starter} machine={props.machine} serverId={props.serverId}
        projectSourceId={props.projectSourceId} projectSourceServerId={props.projectSourceServerId}
        projectCheckout={props.projectCheckout} starterReceipt={props.starterReceipt}
        startOn={props.startOn ?? (props.starter ? 'starter' : null)} suggestion={props.suggestion} prepareRailpack={props.prepareRailpack} catalogApp={props.catalogApp} />
    </React.Suspense>
  );
}

/**
 * Every Deploy an app (New app) entrance goes through here (Plan 60 §5.1): a dialog over the current page on a
 * computer and a sheet over it on a phone (lab f1src / f1srcp), as tall as its step. `machine` is a "Deploy an app
 * here" door's Machine, kept chosen through the flow. `/projects/new-app` stays the same flow as a page for links.
 */
export function useOpenNewApp(onClone?: (() => void) | null): (starter?: StarterReference | null, machine?: QualifiedMachineV1 | null, context?: NewAppContext) => void {
  return React.useCallback((starter?: StarterReference | null, machine?: QualifiedMachineV1 | null, context?: NewAppContext) => {
    if (!context?.starterReceipt && !resolveLocalFeaturePolicyEnabled('deployments', storage.getState().settings)) return;
    Modal.show({
      component: NewAppDialog,
      props: { onClone: onClone ?? null, starter: starter ?? null, machine: machine ?? null,
        projectSourceId: context?.projectSourceId ?? null, projectSourceServerId: context?.projectSourceServerId ?? null,
        serverId: context?.serverId ?? null, projectCheckout: context?.projectCheckout ?? null,
        startOn: context?.startOn ?? null, starterReceipt: context?.starterReceipt ?? null,
        suggestion: context?.suggestion ?? null, catalogApp: context?.catalogApp ?? null, ...(context?.prepareRailpack ? { prepareRailpack: context.prepareRailpack } : {}) },
      ...newAppDialogPresentation(context),
    });
  }, [onClone]);
}

function initialNewAppDialogHead(
  context?: Pick<NewAppContext, 'startOn' | 'suggestion' | 'prepareRailpack' | 'projectSourceId' | 'catalogApp'> | null,
) {
  if (context?.catalogApp || context?.prepareRailpack && context.projectSourceId) {
    return {
      title: t('newApp.deploy.whereTitleUnnamed'),
      subtitle: t('newApp.deploy.whereSub'),
      stepIndex: 1,
    };
  }
  if (context?.suggestion || context?.startOn === 'describe') {
    return {
      title: t('newApp.auto.title'),
      subtitle: t('newApp.auto.description'),
      stepIndex: 0,
    };
  }
  return {
    title: t('newApp.startTitle'),
    subtitle: t('newApp.startDescription'),
    stepIndex: 0,
  };
}

/**
 * The New app dialog's presentation, shared with the dev specimen that opens the same dialog over fixtures. Every way
 * in opens on a step that fits its content inside the flow card's bound; the screen keeps the choice per step through
 * its own chrome.
 */
export function newAppDialogPresentation(
  context?: Pick<NewAppContext, 'startOn' | 'suggestion' | 'prepareRailpack' | 'projectSourceId' | 'catalogApp'> | null,
) {
  const head = initialNewAppDialogHead(context);
  return {
    // The draft is the person's writing: a stray click outside never throws it away.
    closeOnBackdrop: false,
    // A flow keeps its top edge where it opened, so each step's title stays put as the steps change height (lab
    // deploy-target-step-1129: the card's top is fixed across Where, Setup and the hand-off).
    webPlacement: COMMAND_SURFACE_WEB_PLACEMENT,
    chrome: {
      kind: 'card' as const,
      header: 'question' as const,
      title: head.title,
      subtitle: head.subtitle,
      headerTop: <WizardStepDots kind="flow" currentStepIndex={head.stepIndex} stepCount={3} />,
      // Hold reveal until NewAppScreen mounts and publishes contentReady: true so the card enters once at its settled height.
      contentReady: false,
      testID: 'newApp.dialog',
      bodyScroll: 'auto' as const,
      scrollHost: 'bounded' as const,
      phonePresentation: 'sheet' as const,
      dimensions: { size: 'md' as const },
    },
  };
}
