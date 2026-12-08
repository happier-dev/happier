import { t } from '@/text';

/**
 * What a stepped Review says after Create saved the Environment and the platform then refused its resource
 * (journey-deploy revFail). Pure: the draft passes what it asked the platform to do and the refusal it got.
 * Creating a resource and linking one that already exists are different requests and are named as such.
 */
export function describeDeploymentPlatformRefusal(
  input: Readonly<{
    platform: string;
    /** What was asked: make a resource, configure an existing one's Git build (`existingResource`), or link one. */
    resource: 'create' | 'addBuild' | 'existing';
    /** The resource's own name (the platform's noun for it varies; a field label is never used as one). */
    name: string;
    code: string;
    cause?: Readonly<{ httpStatus?: number | null; errorCode?: string | null }>;
  }>,
): Readonly<{
  title: string;
  description: string;
  row: string;
  /** The description names this cause itself; otherwise a shared failure reason may replace it. */
  specific: boolean;
}> {
  const { platform, name } = input;
  if (input.resource === 'existing') {
    // The reason (already linked or otherwise) is the shared recovery owner's sentence for the refusal code.
    return {
      title: t('newApp.deploy.plan.platformLinkRefusedTitle', { name, platform }),
      description: t('newApp.deploy.plan.platformLinkRefused', { name }),
      row: input.code === 'provider_scope_already_linked'
        ? t('newApp.deploy.plan.alreadyLinked')
        : t('newApp.deploy.plan.linkRefusedRow'),
      specific: false,
    };
  }
  if (input.resource === 'addBuild') return {
    title: t('newApp.deploy.plan.addBuildRefusedTitle', { name }),
    description: t('newApp.deploy.plan.addBuildRefused', { name, platform }),
    row: t('newApp.deploy.plan.refusedRow'),
    specific: false,
  };
  // The platform answered 409 to the project it was asked to create: its name is taken (Vercel, Cloudflare Pages).
  const nameTaken =
    input.cause !== undefined &&
    (input.cause.httpStatus === 409 || input.cause.errorCode === 'conflict');
  return {
    title: t('newApp.deploy.plan.platformRefusedTitle', { name, platform }),
    description: nameTaken
      ? t('newApp.deploy.plan.platformNameTaken', { name, platform })
      : t('newApp.deploy.plan.platformRefused', { name, platform }),
    row: nameTaken
      ? t('newApp.deploy.plan.nameTaken')
      : t('newApp.deploy.plan.refusedRow'),
    specific: nameTaken,
  };
}
