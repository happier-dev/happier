import { t } from '@/text';

/**
 * An Environment by its Project and its own name ("Team Wiki Production"), so two Productions read apart. The
 * Environment alone when the Project is unknown or already says it; null until either name is known.
 */
export function deploymentEnvironmentSubject(
  projectName: string | null | undefined,
  environmentName: string | null | undefined,
): string | null {
  const environment = environmentName?.trim() || null;
  const project = projectName?.trim() || null;
  if (!environment) return null;
  if (!project || project.localeCompare(environment, undefined, { sensitivity: 'accent' }) === 0) return environment;
  return t('projects.deployments.environmentInProject', { project, environment });
}
