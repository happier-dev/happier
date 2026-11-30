const fs = require('node:fs/promises');
const path = require('node:path');
const { withBaseMod } = require('expo/config-plugins');

module.exports = function withLiveActivityStrings(config) {
    return withBaseMod(config, {
        platform: 'ios',
        mod: 'xcodeproj',
        async action(config) {
            const mod = await config.modRequest.nextMod(config);
            const project = mod.modResults;
            const targetName = 'ExpoWidgetsTarget';
            const target = project.findTargetKey(targetName);
            if (!target) throw new Error('The Live Activity string catalog requires the Expo widget extension');

            const catalog = 'LiveActivity.xcstrings';
            const resource = path.posix.join(targetName, catalog);
            await fs.copyFile(
                path.join(mod.modRequest.projectRoot, 'widgets', 'native', catalog),
                path.join(mod.modRequest.platformProjectRoot, resource),
            );
            const file = project.addFile(resource, project.getFirstProject().firstProject.mainGroup, {
                lastKnownFileType: 'text.json.xcstrings',
            });
            if (file) {
                const phaseType = 'PBXResourcesBuildPhase';
                const phases = project.pbxNativeTargetSection()[target].buildPhases;
                if (!phases.some(({ value }) => project.getPBXObject(phaseType)?.[value])) {
                    project.addBuildPhase([], phaseType, 'Resources', target);
                }
                file.uuid = project.generateUuid();
                file.target = target;
                project.addToPbxBuildFileSection(file);
                project.addToPbxResourcesBuildPhase(file);
            }
            return mod;
        },
    });
};
