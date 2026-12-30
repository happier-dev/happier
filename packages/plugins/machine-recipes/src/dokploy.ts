import type { MachineRecipeV1 } from '@happier-dev/plugin-sdk';
import { DOKPLOY_INSTALL_SCRIPT, DOKPLOY_PROXY_CHECK, DOKPLOY_PROXY_START } from './dokployInstallScript.js';

export const dokploy: Omit<MachineRecipeV1, 'id'> = {
  revision: '1', title: 'Dokploy', software: true, icon: 'desktop',
  description: { key: 'bundledPlugins.machineRecipes.recipes.dokploy.description', fallback: 'Deploy and manage your apps from your own server.' },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  steps: [
    { id: 'data', kind: 'directory', path: '/etc/dokploy', owner: 'root', group: 'root', mode: 0o755 },
    { id: 'install', kind: 'script', shell: 'bash', body: DOKPLOY_INSTALL_SCRIPT, affects: 'dockerEngine',
      review: { title: { key: 'bundledPlugins.machineRecipes.text.exclusiveWebPortsAndSwarmChanges', fallback: 'Exclusive web ports and Swarm changes' }, description: { key: 'bundledPlugins.machineRecipes.text.dokployNeedsExclusiveUseOfHostPorts', fallback: 'Dokploy needs exclusive use of host ports 80, 443 and 3000. Choose either Dokploy or Coolify on this Machine; their default proxies cannot share ports 80 and 443. Other services using these ports must be moved or removed first. The installer reinitializes Docker Swarm and can disrupt existing Swarm workloads. Startup waits for service health; use the operation’s Cancel action if it does not complete.' } },
      check: { body: `[ "$(uname -s)" = Linux ] || exit 2
command -v docker >/dev/null 2>&1 || exit 1
swarm=$(docker info --format '{{.Swarm.LocalNodeState}}') || exit 2
case "$swarm" in
  inactive) exit 1 ;;
  active) ;;
  *) exit 2 ;;
esac
services=$(docker service ls --filter name=dokploy --format '{{.Name}}') || exit 2
printf '%s\\n' "$services" | grep -Fxq dokploy
`, unsatisfiedExitCodes: [1] } },
    { id: 'proxy', kind: 'script', shell: 'sh', body: DOKPLOY_PROXY_START, affects: 'dockerEngine',
      review: { title: { key: 'bundledPlugins.machineRecipes.text.startDokployProxy', fallback: 'Start the Dokploy proxy' }, description: { key: 'bundledPlugins.machineRecipes.text.dokployProxyNeedsWebPorts', fallback: 'If another service uses port 80 or 443, free that port before you try again.' } },
      check: { body: DOKPLOY_PROXY_CHECK, unsatisfiedExitCodes: [1] } },
  ],
  removeSteps: [{ id: 'remove', kind: 'script', shell: 'sh', affects: 'dockerEngine',
    review: { title: { key: 'bundledPlugins.machineRecipes.text.deletesDokploysData', fallback: 'Deletes Dokploy’s data' }, description: { key: 'bundledPlugins.machineRecipes.text.removingDokployAlsoDeletesItsAppsSettings', fallback: 'Removing Dokploy also deletes its apps’ settings and data.' } }, body: `set -eu
[ "$(uname -s)" = Linux ] || exit 2
swarm_manager=$(docker info --format '{{.Swarm.ControlAvailable}}')
if [ "$swarm_manager" = true ]; then
  services=$(docker service ls --format '{{.Name}}')
  for name in dokploy dokploy-traefik dokploy-postgres dokploy-redis; do
    if printf '%s\n' "$services" | grep -Fxq "$name"; then docker service rm "$name"; fi
  done
  # Docker keeps a volume until the containers of its removed service have ended.
  for name in dokploy dokploy-traefik dokploy-postgres dokploy-redis; do
    while docker container ls --all --quiet --filter "label=com.docker.swarm.service.name=$name" | grep -q .; do sleep 1; done
  done
fi
containers=$(docker container ls --all --format '{{.Names}}')
if printf '%s\n' "$containers" | grep -Fxq dokploy-traefik; then docker container rm --force dokploy-traefik; fi
volumes=$(docker volume ls --format '{{.Name}}')
for name in dokploy dokploy-postgres dokploy-redis; do
  if printf '%s\n' "$volumes" | grep -Fxq "$name"; then docker volume rm "$name"; fi
done
if [ "$swarm_manager" = true ]; then
  secrets=$(docker secret ls --format '{{.Name}}')
  for name in dokploy_postgres_password dokploy_auth_secret; do
    if printf '%s\n' "$secrets" | grep -Fxq "$name"; then docker secret rm "$name"; fi
  done
fi
rm -rf -- /etc/dokploy
` }],
};
