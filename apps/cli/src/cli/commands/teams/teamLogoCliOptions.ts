export const TEAM_LOGO_SET_PATH = ['teams', 'logo', 'set'] as const;
export const IMAGE_FILE_FLAG = '--image-file';
export const IMAGE_JSON_FLAG = '--image-json';

export const teamLogoFileOption = {
    label: `${IMAGE_FILE_FLAG} <path>`,
    description: 'Read the logo image from a local file instead of inline JSON',
};
