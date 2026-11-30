import { applicationId } from 'expo-application';
import { Directory, File, Paths } from 'expo-file-system';
import { writeAsStringAsync } from 'expo-file-system/legacy';
import { requireOptionalNativeModule } from 'expo-modules-core';

import type { HomeWidgetStorage } from './homeWidgetPublisher';

export function openIosHomeWidgetStorage(): HomeWidgetStorage | null {
    const widgets = requireOptionalNativeModule<{ reloadAllWidgets: () => void }>('ExpoWidgets');
    if (typeof widgets?.reloadAllWidgets !== 'function' || !applicationId) return null;
    // expo-widgets defaults to group.<containing app bundle id>.
    const group = Paths.appleSharedContainers[`group.${applicationId}`];
    if (!group) return null;
    const directory = new Directory(group, 'happier-home-widgets-v1');
    directory.create({ idempotent: true, intermediates: true });
    return {
        async read(name) {
            const file = new File(directory, name);
            return file.exists ? file.text() : null;
        },
        list: () => directory.list().flatMap(file => file instanceof File ? [file.name] : []),
        // SDK 55's iOS legacy writer uses Data.write(options: .atomic) for a full replacement.
        replace: (name, contents) => writeAsStringAsync(new File(directory, name).uri, contents),
        remove: name => new File(directory, name).delete(),
        reload: () => widgets.reloadAllWidgets(),
    };
}
