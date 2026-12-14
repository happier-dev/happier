import { parseArgs } from 'node:util';
import { dispatchAndAwaitRun } from './dispatch-and-await-run.mjs';

const { values } = parseArgs({ options: { images: { type: 'string' } } });

try {
  const environment = process.env.DEPLOY_ENVIRONMENT;
  const component = process.env.DEPLOY_COMPONENT;
  const repository = process.env.GH_REPO;
  if (!['production', 'preview'].includes(environment) || !['server', 'ui'].includes(component)) {
    throw new Error('Hosted deploy requires a production/preview environment and server/ui component');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('GH_REPO must name the deployment repository');
  // deploy-hosted-images.mjs owns image validation and the protected deploy environment owns credentials.
  await dispatchAndAwaitRun('deploy.yml', {
    environment, component, confirm: `deploy ${environment} ${component}`, hosted_images: values.images ?? '{}',
  }, {
    repository,
    ref: `deploy/${environment}/${component}`,
    onRun: ({ url }) => console.log(`Waiting for hosted deployment: ${url}`),
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
