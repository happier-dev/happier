import * as React from 'react';
import { View } from 'react-native';
import { CloudCodeSelectionContent, type CloudCodeRepositoryChoice, type CloudCodeFolderChoice } from './CloudCodeSelectionContent';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useUnistyles } from 'react-native-unistyles';

const source: CloudCodeRepositoryChoice['source'] = {
    provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'acme/web', defaultBranch: 'main' }, protocol: 'https',
};
const projects: CloudCodeRepositoryChoice[] = [{ id: 'web', label: 'Acme Web', subtitle: 'acme/web', source, branch: 'main' }];
const githubAccounts = [{ accountLabel: 'Maya', repositories: [{ id: 'api', label: 'acme/api',
    source: { ...source, repository: { nameWithOwner: 'acme/api', defaultBranch: 'develop' } }, branch: 'develop' }] }];
const folders: CloudCodeFolderChoice[] = [{ id: 'notes', label: 'Notes', subtitle: '/Users/maya/Notes',
    source: { target: { serverId: 'home', machineId: 'laptop' }, directory: '/Users/maya/Notes' },
    workspaceRef: { id: 'notes', serverId: 'home', machineId: 'laptop', rootPath: '/Users/maya/Notes',
        label: 'Notes', createdAtMs: 1 } }];

/** Real picker states in a stable dev shell for wide and phone visual review. */
export function CloudCodeSpecimen() {
    const { theme } = useUnistyles();
    const [selected, setSelected] = React.useState<{ source: CloudCodeRepositoryChoice['source']; branch: string } | null>(null);
    const [selectedFolder, setSelectedFolder] = React.useState<CloudCodeFolderChoice['source'] | null>(null);
    const [noFolderSelected, setNoFolderSelected] = React.useState(false);
    return <View style={{ flex: 1, padding: 24, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: '100%', maxWidth: 480, gap: 12 }}>
            <Text variant="title" style={{ color: theme.colors.text.primary }}>{t('projects.pages.code')}</Text>
            <CloudCodeSelectionContent projects={projects} folders={folders} githubAccounts={githubAccounts} selected={selected}
                selectedFolder={selectedFolder} noFolderSelected={noFolderSelected}
                onSelectRepository={choice => { if (choice.branch) { setSelected({ source: choice.source, branch: choice.branch }); setSelectedFolder(null); setNoFolderSelected(false); } }}
                onSelectFolder={choice => { setSelectedFolder(choice.source); setSelected(null); setNoFolderSelected(false); }}
                onChangeBranch={branch => setSelected(current => current ? { ...current, branch } : current)}
                onSelectNoFolder={() => { setSelected(null); setSelectedFolder(null); setNoFolderSelected(true); }} maxHeight={560} onRequestClose={() => {}} />
        </View>
    </View>;
}
