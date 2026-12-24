import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { GithubReleaseInvocationContextV1 } from './operations.js';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
    ForgeReleaseActionInputSchemasV1, ForgeReleaseActionResultSchemasV1,
    ForgeReleaseMountedIntentInputV1Schema, ForgeReleaseMountedIntentResultV1Schema,
    type ForgeReleaseOperationIdV1,
} from '@happier-dev/triage-protocol/releases/v1';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../observations/githubProviderContracts.js';
import { GITHUB_RELEASE_ACTION_IDS_V1, GITHUB_RELEASE_MOUNTED_ACTION_ID_V1 } from './contracts.js';
import { defineGithubAccountHttpActions } from '../actions/accountHttpActions.js';
export { GITHUB_RELEASE_ACTION_IDS_V1, GITHUB_RELEASE_MOUNTED_ACTION_ID_V1 } from './contracts.js';
function operation<K extends ForgeReleaseOperationIdV1>(id: K, title: string, description: string) {
    return {
        title: { key: `plugins.github.releases.${id}.title`, fallback: title }, description, surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'] as const,
        placementBindings: [], dangerLevel: 'safe' as const,
        inputSchema: ForgeReleaseActionInputSchemasV1[id].jsonSchema,
        resultSchema: ForgeReleaseActionResultSchemasV1[id].jsonSchema,
        hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
        run: async (input: unknown, context: GithubReleaseInvocationContextV1<K>): Promise<JsonValue> =>
            projectNativeJsonValueForTransport(await (await import('./operations.js')).executeGithubReleaseOperationV1(id, input, context)),
    };
}
const saveConfirmation = { title: { key: 'plugins.scmGithub.text.saveThisGithubDraftQuestion', fallback: 'Save this GitHub draft?' }, body: { key: 'plugins.scmGithub.text.saveTheseReleaseNotesAsAnUnpublished', fallback: 'Save these release notes as an unpublished draft on GitHub.' }, confirmLabel: { key: 'plugins.scmGithub.text.saveDraft', fallback: 'Save draft' } };
const releaseActions = {
    [GITHUB_RELEASE_ACTION_IDS_V1.listReleases]: operation('listReleases', 'List repository releases',
        'Read a page of releases from the selected GitHub repository, preserving continuation and incomplete coverage.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.readLatestRelease]: operation('readLatestRelease', 'Read the provider latest release',
        'Read the release GitHub identifies as latest for the selected repository; this is not a local version or date ranking.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.readRelease]: operation('readRelease', 'Read an exact release',
        'Read one GitHub release by its native release ID, including its saved draft state and asset metadata.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.listAssets]: operation('listAssets', 'List release assets',
        'Read a page of asset metadata for an exact GitHub release without downloading asset contents.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.generateReleaseNotes]: operation('generateReleaseNotes', 'Generate a release-note proposal',
        'Ask GitHub to generate a release title and notes for the selected tag and target; this does not save or publish a release.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.readNotesContext]: operation('readNotesContext', 'Read selected release-note evidence',
        'Read notes context for a proposed tag and target or an exact saved draft; this does not send to a Session or change the draft.'),
    [GITHUB_RELEASE_ACTION_IDS_V1.createReleaseDraft]: {
        ...operation('createReleaseDraft', 'Save a new release draft',
            'Save the supplied tag, target and release fields as a new unpublished GitHub draft; publication is a separate Action.'), dangerLevel: 'writesRemote' as const,
        confirmationWhen: { presentUserUi: false } as const, confirmation: saveConfirmation,
    },
    [GITHUB_RELEASE_ACTION_IDS_V1.editReleaseDraft]: {
        ...operation('editReleaseDraft', 'Save changes to this release draft',
            'Save supplied changes to an exact unpublished GitHub draft using its observed revision; changed drafts return a conflict.'), dangerLevel: 'writesRemote' as const,
        confirmationWhen: { presentUserUi: false } as const, confirmation: saveConfirmation,
    },
    [GITHUB_RELEASE_ACTION_IDS_V1.publishReleaseDraft]: {
        ...operation('publishReleaseDraft', 'Publish this saved release draft',
            'Publish the exact saved draft after a fresh review of its tag, target, notes, prerelease/latest choice and existing assets. '
            + 'Publication is visible to repository readers and may notify subscribers or trigger repository automation. '
            + 'Provider-reported immutable publication protects tag and assets. An unknown immutable policy is not a promise that assets stay editable. '
            + 'This Action never saves unsaved fields, edits an already published release, or replays an uncertain result.'), dangerLevel: 'destructive' as const, changesAccount: true,
        irreversible: true as const,
        confirmation: { title: { key: 'plugins.scmGithub.text.publishThisReleaseQuestion', fallback: 'Publish this release?' }, body: { key: 'plugins.scmGithub.text.publishThisExactSavedDraftForRepository', fallback: 'Publish this exact saved draft for repository readers. '
            + 'Review the selected tag, target, notes, existing assets and latest choice. Publication has no local Undo; '
            + 'immutable release policy can lock its tag and assets. Unknown policy remains unknown.' }, confirmLabel: { key: 'plugins.scmGithub.text.publishRelease', fallback: 'Publish release' },
            inputFields: [
                { path: 'reviewed.repository.deployment', title: { key: 'plugins.scmGithub.text.githubDeployment', fallback: 'GitHub deployment' } },
                { path: 'reviewed.repository.repository', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
                { path: 'releaseId', title: { key: 'plugins.scmGithub.text.releaseId', fallback: 'Release ID' } },
                { path: 'reviewed.tagName', title: { key: 'plugins.scmGithub.text.tag', fallback: 'Tag' } },
                { path: 'reviewed.targetCommitish', title: { key: 'plugins.scmGithub.text.target', fallback: 'Target' } },
                { path: 'reviewed.name', title: { key: 'bundledPlugins.shared.title', fallback: 'Title' } },
                { path: 'reviewed.body', title: { key: 'plugins.scmGithub.text.notes', fallback: 'Notes' } },
                { path: 'reviewed.prerelease', title: { key: 'plugins.scmGithub.text.prerelease', fallback: 'Prerelease' } },
                { path: 'makeLatest', title: { key: 'plugins.scmGithub.text.latestChoice', fallback: 'Latest choice' } },
                { path: 'reviewed.repositoryVisibility', title: { key: 'plugins.scmGithub.text.repositoryVisibility', fallback: 'Repository visibility' } },
                { path: 'reviewed.immutable', title: { key: 'plugins.scmGithub.text.immutablePolicy', fallback: 'Immutable policy' } },
                { path: 'reviewed.assets.rows.[].assetId', title: { key: 'plugins.scmGithub.text.assetIds', fallback: 'Asset IDs' } },
                { path: 'reviewed.assets.rows.[].name', title: { key: 'plugins.scmGithub.text.assetNames', fallback: 'Asset names' } },
                { path: 'reviewed.assets.rows.[].label', title: { key: 'plugins.scmGithub.text.assetLabels', fallback: 'Asset labels' } },
                { path: 'reviewed.assets.rows.[].size', title: { key: 'plugins.scmGithub.text.assetSizesInBytes', fallback: 'Asset sizes in bytes' } },
                { path: 'reviewed.assets.rows.[].contentType', title: { key: 'plugins.scmGithub.text.assetContentTypes', fallback: 'Asset content types' } },
                { path: 'reviewed.assets.rows.[].state', title: { key: 'plugins.scmGithub.text.assetStates', fallback: 'Asset states' } },
                { path: 'reviewed.assets.rows.[].digest', title: { key: 'plugins.scmGithub.text.assetDigests', fallback: 'Asset digests' } },
            ],
        },
    },
    [GITHUB_RELEASE_ACTION_IDS_V1.downloadAsset]: {
        ...operation('downloadAsset', 'Download this release asset',
            'Download one selected GitHub release asset to the receiving device’s admitted destination with its explicit overwrite choice.'), dangerLevel: 'writesLocal' as const,
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } } as const,
        hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE, SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID, 'github-downloads'],
        confirmationWhen: { presentUserUi: false } as const,
        confirmation: { title: { key: 'plugins.scmGithub.text.downloadThisReleaseAssetQuestion', fallback: 'Download this release asset?' }, body: { key: 'plugins.scmGithub.text.writeTheSelectedAssetToTheReceiving', fallback: 'Write the selected asset to the receiving device’s admitted destination, preserving its overwrite choice.' }, confirmLabel: { key: 'plugins.scmGithub.text.download', fallback: 'Download' } },
    },
    [GITHUB_RELEASE_MOUNTED_ACTION_ID_V1]: {
        title: { key: 'plugins.scmGithub.text.controlTheMountedReleasesEditor', fallback: 'Control the mounted Releases editor' }, description: 'Read current UI context for the mountId and operandless commands. '
            + 'Typed operations change only the addressed mounted editor. Save and Publish are separate provider Actions.',
        dangerLevel: 'safe' as const, surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'] as const, placementBindings: [],
        execution: { target: 'client', client: { artifactId: 'github-forge-native', exportName: 'activate' }, platforms: ['web', 'ios', 'android'] } as const,
        inputSchema: ForgeReleaseMountedIntentInputV1Schema.jsonSchema, resultSchema: ForgeReleaseMountedIntentResultV1Schema.jsonSchema,
    },
};

const {
    [GITHUB_RELEASE_ACTION_IDS_V1.downloadAsset]: downloadAsset,
    [GITHUB_RELEASE_MOUNTED_ACTION_ID_V1]: mountedEditor,
    ...httpActions
} = releaseActions;

const releaseRoles = defineGithubAccountHttpActions(httpActions, 'inheritPurpose');

export const GITHUB_ACCOUNT_RELEASE_ACTIONS_V1: typeof releaseRoles.account = releaseRoles.account;
export const GITHUB_NATIVE_RELEASE_ACTIONS_V1: typeof releaseRoles.native = releaseRoles.native;
export const GITHUB_RELEASE_ACTIONS_V1: typeof releaseRoles.account & typeof releaseRoles.native & {
    [GITHUB_RELEASE_ACTION_IDS_V1.downloadAsset]: typeof downloadAsset;
    [GITHUB_RELEASE_MOUNTED_ACTION_ID_V1]: typeof mountedEditor;
} = {
    ...GITHUB_ACCOUNT_RELEASE_ACTIONS_V1,
    ...GITHUB_NATIVE_RELEASE_ACTIONS_V1,
    [GITHUB_RELEASE_ACTION_IDS_V1.downloadAsset]: downloadAsset,
    [GITHUB_RELEASE_MOUNTED_ACTION_ID_V1]: mountedEditor,
};
