import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPageHeader } from '@happier-dev/plugin-ui/presentation';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectManifestV1, ProjectPackageManagerVersionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

import { useProjectPageBack } from '@/components/projects/detail/projectPageBack';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { renderPageHeaderText } from '@/components/ui/layout/PageHeader';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { useNativeBackLayerBackHandler } from '@/components/ui/overlays/NativeBackLayerBoundary';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import {
  ProjectSetupReviewActions,
  ProjectSetupReviewBody,
  type ProjectSetupScope,
  DEFAULT_PROJECT_SETUP_SCOPE,
} from './ProjectSetupReview';
import type { useProjectSetupRun } from './projectScriptRuns';
import type { ProjectDefinitionInspection } from './useProjectDefinitionInspection';
import type { ProjectScriptsController } from './useProjectScriptsController';
import { useProjectSetupMachine } from './useProjectSetupMachine';
import { projectPackageManagerRefusal, readProjectPackageManagerVersion } from './projectPackageManagerCopy';

/**
 * The held setup review and the one way to decide it. The Setup card (any host) and the phone's pushed
 * page read it here, so a decision made on either completes the same operation.
 */
export function useProjectSetupReviewDecision(
  workspace: WorkspaceAddressV1,
  controller: ProjectScriptsController,
  operation: ReturnType<typeof useProjectSetupRun>,
  readiness: ProjectDefinitionInspection['setupReadiness'],
  /** The person opened the review themselves, before any run is held. */
  opened = false,
) {
  const consent = controller.consent;
  const held = operation?.snapshot.setupReview;
  const target = consent?.operation?.snapshot.domainRef ?? operation?.snapshot.domainRef;
  const machine = useProjectSetupMachine(
    target?.kind === 'projectCommand' ? target.serverId : workspace.serverId,
    target?.kind === 'projectCommand' ? target.machineId : workspace.machineId,
  );
  const { prepare } = controller;
  // The commands and their digest come from one reading, so the answer names exactly what is on screen.
  // Until it is there, or when it can't be had, Run asks as it does from the closed row.
  const [read, setRead] = React.useState<Awaited<ReturnType<NonNullable<typeof controller.client>['inspect']>>['setupReview']>();
  const reads = opened && !consent && !held ? controller.client : null;
  React.useEffect(() => {
    if (!reads) return;
    let current = true;
    void reads.inspect({ kind: 'setup' }).then(value => { if (current) setRead(value.setupReview); }, () => undefined);
    return () => { current = false; setRead(undefined); };
  }, [reads]);
  const shown = consent ?? held ?? (reads ? read : undefined);
  const digest = shown?.reviewedEffectDigest;
  const consentCode = consent?.code ?? held?.code;
  const failure = controller.failure?.key === 'setup' ? controller.failure : null;
  const currentPinRefusal = readiness?.kind === 'needsReview' ? readiness.packageManagerVersion : undefined;
  const historicalPinRefusal = !readiness || readiness.kind === 'unknown'
    ? failure?.packageManagerVersion ?? readProjectPackageManagerVersion(operation?.snapshot.error?.details)
    : undefined;
  const run = React.useCallback((scope: ProjectSetupScope) => { void prepare(digest, scope); }, [digest, prepare]);
  return {
    reviewing: consent !== null || Boolean(held),
    machine,
    pending: controller.pendingKeys.setup === true,
    noticeCode: (failure?.packageManagerVersion ? null : failure?.code)
      ?? (consentCode === 'project_setup_effect_changed' ? consentCode : null),
    packageManagerVersion: currentPinRefusal ?? historicalPinRefusal,
    packageManagerBlocksRun: currentPinRefusal !== undefined,
    reviewedEffect: consent?.reviewedEffect ?? held?.reviewedEffect ?? (reads ? read?.reviewedEffect : undefined),
    // What the person picked, else what the review was held with: the card and the page read one choice.
    scope: controller.reviewScope ?? consent?.consentScope ?? held?.consentScope ?? DEFAULT_PROJECT_SETUP_SCOPE,
    setScope: controller.setReviewScope,
    run,
    dismiss: controller.dismissConsent,
  };
}

export function ProjectSetupReviewNotice({ testID, code, packageManagerVersion }: Readonly<{
  testID: string;
  code: string | null;
  packageManagerVersion?: ProjectPackageManagerVersionV1;
}>) {
  const effectChanged = code === 'project_setup_effect_changed';
  return code || packageManagerVersion ? (
    <SurfaceStateCard
      testID={testID}
      size="line"
      kind={effectChanged ? 'warning' : 'unavailable'}
      title={packageManagerVersion ? projectPackageManagerRefusal(packageManagerVersion)
        : t(effectChanged ? 'projects.authoring.effectChanged' : 'projects.scripts.run.refused')}
      diagnosticCode={effectChanged || packageManagerVersion ? undefined : code ?? undefined}
    />
  ) : null;
}

/**
 * The phone's "Review setup" page (lab `s-scripts` SETUPp): the same review body as the Setup card on a
 * page of its own, with Run setup / Not now pinned below it. The Project bar's Back leaves it with the
 * choice kept; the host drops it once the review is decided.
 */
export function ProjectSetupReviewPage(
  props: Readonly<{
    testID: string;
    manifest: ProjectManifestV1;
    review: ReturnType<typeof useProjectSetupReviewDecision>;
    onBack: () => void;
    onViewFile: (() => void) | null;
    viewFileContextKey?: string;
    /** Each effect line's layer when the project's setup has more than the repository file (lab L6 reviewp). */
    layerOf?: ((path: readonly string[]) => string | null) | null;
    sharedSetupName?: string | null;
  }>,
) {
  const { review, onBack } = props;
  useProjectPageBack(true, onBack);
  useNativeBackLayerBackHandler(true, React.useCallback(() => { onBack(); return true; }, [onBack]));
  const { scope } = review;
  return (
    <View testID={props.testID} style={styles.page}>
      <ItemList testID={`${props.testID}.scroll`}>
        <HappierPageHeader
          title={t('projects.scripts.setup.review')}
          testID={`${props.testID}.title`}
          showTitle
          renderText={renderPageHeaderText}
        />
        <ItemGroup surface="none">
          <View style={styles.body}>
            <ProjectSetupReviewNotice testID={`${props.testID}.refused`} code={review.noticeCode}
              packageManagerVersion={review.packageManagerVersion} />
            <ProjectSetupReviewBody
              testID={props.testID}
              manifest={props.manifest}
              machineName={review.machine.machineName}
              sharedRunAs={review.machine.sharedRunAs}
              sharedTrustDetail={review.machine.sharedTrustDetail}
              reviewedEffect={review.reviewedEffect}
              layerOf={props.layerOf ?? null}
              sharedSetupName={props.sharedSetupName ?? null}
              framed
              scope={scope}
              onScopeChange={review.setScope}
              onViewFile={props.onViewFile}
              viewFileContextKey={props.viewFileContextKey}
            />
          </View>
        </ItemGroup>
      </ItemList>
      <PagePinnedBar testID={`${props.testID}.actions`}>
        <ProjectSetupReviewActions
          fill
          testID={props.testID}
          scope={scope}
          machineName={review.machine.machineName}
          sharedRunAs={review.machine.sharedRunAs}
          pending={review.pending}
          onRun={review.packageManagerBlocksRun ? null : review.run}
          onNotNow={() => {
            review.dismiss();
            onBack();
          }}
        />
      </PagePinnedBar>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, minHeight: 0 },
  body: { gap: theme.space.s16 },
}));
