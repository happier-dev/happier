import { useEffect, useState } from 'react';

import type { WorkspaceAddressV1 } from '@happier-dev/plugin-sdk/actions';

import { failureText, type PresentDesignFailure } from '../designMessages.js';
import { designProjectLabel, readDesignProjectRows } from '../designProjects.js';
import { DesignIcon } from '../editor/designIcons.js';
import type { ExecuteDesignAction } from './DesignSystemCreate.js';
import { say } from '../designText.js';

export type DesignCheckout = Readonly<{ projectKey: string; workspace: WorkspaceAddressV1 }>;
export type DesignCheckoutChoice = Readonly<{ label: string; checkout: DesignCheckout }>;

/** Machine-addressed checkouts from the Project owner's list. */
export function DesignCheckoutPicker({ executeAction, serverId, projectKey, signal, presentFailure, selected, disabled, onSelect }: {
    executeAction: ExecuteDesignAction;
    serverId: string;
    projectKey?: string;
    signal: AbortSignal;
    presentFailure?: PresentDesignFailure;
    selected?: DesignCheckoutChoice;
    disabled?: boolean;
    onSelect(choice: DesignCheckoutChoice): void;
}) {
    const [choices, setChoices] = useState<readonly DesignCheckoutChoice[]>();
    const [message, setMessage] = useState<string>();
    useEffect(() => {
        const request = new AbortController();
        const lifetime = AbortSignal.any([signal, request.signal]);
        void readDesignProjectRows(executeAction, serverId, lifetime).then(page => {
            if (lifetime.aborted) return;
            setChoices(page.items.flatMap(row => row.workspaceAddress.kind === 'managed' || (projectKey && row.project.projectKey !== projectKey) ? [] : [{
                label: designProjectLabel(row.label ?? row.rootPath),
                checkout: { projectKey: row.project.projectKey, workspace: row.workspaceAddress },
            }]));
            if (page.coverage !== 'complete' || page.truncated) setMessage(say('plugins.design.ui.someCheckoutsCouldNotBe', 'Some checkouts could not be listed.'));
        }, async error => {
            const text = await failureText(error, say('plugins.design.ui.theProjectCheckoutsCouldNot', 'The Project checkouts could not be listed.'), presentFailure, lifetime);
            if (!lifetime.aborted) setMessage(text);
        });
        return () => request.abort();
    }, [executeAction, presentFailure, projectKey, serverId, signal]);

    return (
        <div className="dss-opt" role="group" aria-label={say('plugins.design.ui.projectCheckouts', 'Project checkouts')}>
            {choices?.map(choice => (
                <button key={choice.checkout.workspace.workspaceId} type="button" disabled={disabled}
                    aria-pressed={selected?.checkout.workspace.workspaceId === choice.checkout.workspace.workspaceId}
                    onClick={() => onSelect(choice)}>
                    <DesignIcon name="repo" /><span>{choice.label}</span><em>{choice.checkout.workspace.rootPath}</em>
                </button>
            ))}
            {message ? <p className="dss-err" role="alert">{message}</p>
                : !choices ? <p className="dss-dim" role="status">{say('plugins.design.ui.loadingProjectCheckouts', 'Loading Project checkouts…')}</p>
                    : !choices.length ? <p className="dss-dim">{say('plugins.design.ui.openAProjectCheckoutTo', 'Open a Project checkout to read its Design files.')}</p> : null}
        </div>
    );
}
