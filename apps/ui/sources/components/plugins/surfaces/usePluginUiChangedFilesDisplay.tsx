import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierTreeDisclosure, resolveHappierTreeRowIndentPx } from '@happier-dev/plugin-ui/presentation';
import type { HostChangedFilesDisplay } from '@happier-dev/plugin-ui/hostApi';

import { ChangedFilesLayoutSwitch, useGitDisplaySettings } from '@/components/sessions/panes/git/display/GitDisplayMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { buildChangedOnlyTreeNodes } from '@/components/workspaces/files/repositoryTree/buildChangedFilesOutlineTree';

const planTree: HostChangedFilesDisplay['planTree'] = (files, closedFolders) =>
    buildChangedOnlyTreeNodes(files, closedFolders).map((node) => ({
        kind: node.type === 'directory' ? 'folder' : 'file',
        path: node.path,
        name: node.name,
        depth: node.depth,
        expanded: node.isExpanded,
    }));

/** A plugin's changed files are drawn as this person's own change lists are: same choice, switch, folders and glyphs. */
export function usePluginUiChangedFilesDisplay(): HostChangedFilesDisplay {
    const { changesLayout } = useGitDisplaySettings();
    const { theme } = useUnistyles();
    const color = theme.colors.text.secondary;
    return React.useMemo(() => ({
        layout: changesLayout,
        layoutSwitch: <ChangedFilesLayoutSwitch testIDPrefix="plugin-changed-files-layout" />,
        planTree,
        renderTreeRowLead: (row) => (
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingStart: resolveHappierTreeRowIndentPx(row.depth, { basePaddingPx: 0 }) }}>
                <HappierTreeDisclosure kind={row.kind === 'folder' ? 'branch' : 'leaf'} expanded={row.expanded} color={color} />
                {row.kind === 'folder'
                    ? <Icon name="folder" size={16} color={color} />
                    : <FileIcon fileName={row.name} size={16} appearance="line" />}
            </View>
        ),
    }), [changesLayout, color]);
}
