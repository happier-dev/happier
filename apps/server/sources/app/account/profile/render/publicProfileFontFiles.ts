export const INTER_FONT_FILES = {
    regular: 'Inter-Regular.ttf',
    medium: 'Inter-Medium.ttf',
    semiBold: 'Inter-SemiBold.ttf',
} as const;

export const PROFILE_FALLBACK_FONT_FILES = {
    cjk: 'NotoSansCJKsc-Regular.otf',
    arabic: 'NotoSansArabic-Regular.ttf',
    emoji: 'NotoEmoji[wght].ttf',
} as const;

const REPORT_FONT_FILES = {
    arabicSemiBold: 'NotoSansArabic-SemiBold.ttf',
    hebrew: 'NotoSansHebrew-Regular.ttf',
    hebrewSemiBold: 'NotoSansHebrew-SemiBold.ttf',
    thai: 'NotoSansThai-Regular.ttf',
    thaiSemiBold: 'NotoSansThai-SemiBold.ttf',
    devanagari: 'NotoSansDevanagari-Regular.ttf',
    devanagariSemiBold: 'NotoSansDevanagari-SemiBold.ttf',
} as const;

export const PUBLIC_PROFILE_FONT_FILES = { ...INTER_FONT_FILES, ...PROFILE_FALLBACK_FONT_FILES, ...REPORT_FONT_FILES };
