import { ProjectSetupConsentFailureDetailsV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import type { ProjectSetupConsentFailureDetailsV1 } from '@happier-dev/protocol/actions/projectActionFamily';
import { currentWorkspaceSource, runWithWorkspaceSourceDemand } from '@/workspaces/source/workspaceSource';
import type { ActionOperationReviewContinuation, ActionOperationSetupDecision } from './actionOperationTypes';
import { isDeepStrictEqual } from 'node:util';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';

/** The existing occurrence owns execution; this owner only retains its human setup review. */
export function createActionOperationSetupReview(input: Readonly<{
  signal: AbortSignal;
  publish(details: ProjectSetupConsentFailureDetailsV1 | undefined): boolean | void;
}>) {
  let resume = () => {};
  type Inspection = void | 'refused';
  let refresh: (fresh?: boolean) => Promise<Inspection> = async () => {};
  let decide: (decision: ActionOperationSetupDecision) => Promise<Inspection> = async () => {};
  let retire = () => {};
  const operationReview: ActionOperationReviewContinuation = {
    async waitForResume(details, producer) {
      const parsed = ProjectSetupConsentFailureDetailsV1Schema.parse(details);
      let currentDetails = parsed;
      input.signal.throwIfAborted();
      // A later inspection or consent RPC runs in its own request scope.
      const source = currentWorkspaceSource();
      await new Promise<void>((resolve, reject) => {
        let current = true;
        let refreshing: Promise<Inspection> | undefined;
        const cleanup = () => {
          current = false;
          input.signal.removeEventListener('abort', abort);
          resume = () => {};
          refresh = async () => {};
          decide = async () => {};
          retire = () => {};
          input.publish(undefined);
        };
        const abort = () => { cleanup(); reject(input.signal.reason); };
        const complete = () => { if (current) { cleanup(); resolve(); } };
        retire = () => {
          const refusal = new PluginError({ code: currentDetails.code,
            message: 'Project Setup requires review', details: currentDetails });
          cleanup();
          reject(refusal);
        };
        resume = () => {
          if (refreshing) void refreshing.then(complete, () => undefined);
          else complete();
        };
        const inspect = (decision?: ActionOperationSetupDecision): Promise<Inspection> => {
          if (!producer || !current) return Promise.resolve();
          // Reads join; a human choice remeasures after any in-flight read.
          if (refreshing) return decision
            ? refreshing.then(result => result === 'refused' ? result : inspect(decision))
            : refreshing;
          refreshing = (async () => {
            const reviewed = await runWithWorkspaceSourceDemand(source, () => producer.review(decision));
            if (!current || input.signal.aborted) return;
            if (!reviewed) { complete(); return; }
            const next = ProjectSetupConsentFailureDetailsV1Schema.parse(reviewed);
            if (!isDeepStrictEqual(currentDetails, next)) {
              currentDetails = next;
              if (input.publish(next) === false) retire();
            }
          })().catch(error => {
            if (!current) return;
            cleanup();
            reject(error);
            return 'refused' as const;
          }).finally(() => { refreshing = undefined; });
          return refreshing;
        };
        refresh = async fresh => {
          // A consent refresh must observe Trust after the caller's write.
          if (fresh && refreshing && await refreshing === 'refused') return 'refused';
          return inspect();
        };
        decide = decision => inspect(decision);
        input.signal.addEventListener('abort', abort, { once: true });
        if (input.publish(parsed) === false) retire();
      });
    },
  };
  return Object.freeze({ operationReview, resume: () => resume(), refresh: (fresh?: boolean) => refresh(fresh), retire: () => retire(),
    decide: (decision: ActionOperationSetupDecision) => decide(decision) });
}
