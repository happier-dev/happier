import { parseArgs } from 'node:util';
import { dispatchAndAwaitRun } from './dispatch-and-await-run.mjs';

// Keep credentials in deploy.yml's protected environment, admitted on its deploy ref.
// GitHub REST 2022-11-28 supports return_run_details (2026-11-17):
// https://docs.github.com/en/rest/actions/workflows?apiVersion=2022-11-28#create-a-workflow-dispatch-event
const { values } = parseArgs({ options: { images: { type: 'string' } } });
try {
  const environment = process.env.DEPLOY_ENVIRONMENT;
  const component = process.env.DEPLOY_COMPONENT;
  const repository = process.env.GH_REPO;
  if (!['production', 'preview', 'alpha'].includes(environment) || !['server', 'ui'].includes(component)) {
    throw new Error('Hosted deploy requires a production/preview/alpha environment and server/ui component');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('GH_REPO must name the deployment repository');
  // Treat the publisher output as data. deploy-hosted-images.mjs owns image validation.
  await dispatchAndAwaitRun('deploy.yml', {
    environment,
    component,
    confirm: `deploy ${environment} ${component}`,
    hosted_images: values.images ?? '{}',
  }, {
    repository,
    ref: `deploy/${environment}/${component}`,
    onRun: ({ url }) => console.log(`Waiting for hosted deployment: ${url}`),
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
