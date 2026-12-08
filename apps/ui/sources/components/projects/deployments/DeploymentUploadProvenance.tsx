import * as React from 'react';
import type { DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';
import { keepNamesWhole } from '@/utils/text/keepNamesWhole';

type BuiltReceipt = Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'>;

/**
 * Where a platform release was built, from the receipt's own record (R9 D1): an upload built on a Machine names the
 * Machine Happier admitted to build it (the accepted builder, else the controller that ran it); anything else the
 * platform built. Null for a Machine target, whose images say what it built.
 */
export function deploymentReceiptBuilder(receipt: BuiltReceipt):
  Readonly<{ kind: 'machine'; machineId: string | null }> | Readonly<{ kind: 'platform' }> | null {
  const platform = receipt.content.platform;
  if (!platform) return null;
  if (platform.observation.uploadProvenance?.build.location !== 'controller') return { kind: 'platform' };
  const execution = receipt.deployment.acceptedExecution;
  return { kind: 'machine', machineId: execution ? (execution.builder ?? execution.controller).machineId : null };
}

/**
 * The one "Built on …" line every surface says for a platform release (the deploy card's receipt line, the receipt's
 * Upload section): the build Machine's name, or the platform's. Null when that name is not known.
 */
export function useDeploymentReceiptBuiltOn(receipt: BuiltReceipt | null, serverId: string, platformTitle: string | null):
  string | null {
  const builder = useDeploymentReceiptBuilderName(receipt, serverId, platformTitle);
  // A wrapped line breaks between words, never inside the builder's name ("NLDW6-" / "3-11-20", R10 D12).
  return builder ? t('projects.deployments.overviewStatus.builtOn', { platform: keepNamesWhole(builder.name) }) : null;
}

/**
 * Who built (or, while it runs, builds) a platform release, by name: the build Machine's, or the platform's. A deploy
 * card says it in its own words ("Vercel builds main"); null when the name is not known.
 */
export function useDeploymentReceiptBuilderName(receipt: BuiltReceipt | null, serverId: string, platformTitle: string | null):
  Readonly<{ name: string; machine: boolean }> | null {
  const builder = receipt ? deploymentReceiptBuilder(receipt) : null;
  const machineId = builder?.kind === 'machine' ? builder.machineId : null;
  const machineIds = React.useMemo(() => (machineId ? [machineId] : NO_IDS), [machineId]);
  const names = useMachineDisplayNamesById(machineIds, { serverId });
  const name = !builder ? null : builder.kind === 'platform' ? platformTitle : machineId ? names[machineId] ?? null : null;
  return name && builder ? { name, machine: builder.kind === 'machine' } : null;
}

const NO_IDS: readonly string[] = [];

/** The receipt and its build logs show the same captured upload evidence, without another read. */
export function DeploymentUploadProvenance(props: Readonly<{
  receipt: BuiltReceipt;
  serverId: string;
  platformTitle: string | null;
  testID: string;
}>) {
  const evidence = props.receipt.content.platform?.observation.uploadProvenance;
  const builtOn = useDeploymentReceiptBuiltOn(props.receipt, props.serverId, props.platformTitle);
  if (!evidence) return null;
  const build = evidence.build;
  return <ItemGroup testID={props.testID} title={t('projects.deployments.platformLink.upload')}
    description={builtOn ?? undefined}>
    <Item testID={`${props.testID}.source`} title={t('projects.deployments.platformLink.sourceManifest')}
      subtitle={evidence.sourceManifestFingerprint} showChevron={false} />
    {build.location === 'controller' ? <>
      <Item testID={`${props.testID}.image`} title={t('projects.deployments.platformLink.buildImage')}
        subtitle={build.image} showChevron={false} />
      <Item testID={`${props.testID}.toolchain`} title={t('projects.deployments.platformLink.buildToolchain')}
        subtitle={`${build.toolchain.name} ${build.toolchain.version}`} showChevron={false} />
      <Item testID={`${props.testID}.output`} title={t('projects.deployments.platformLink.buildOutputManifest')}
        subtitle={build.outputManifestFingerprint} showChevron={false} />
    </> : null}
  </ItemGroup>;
}
