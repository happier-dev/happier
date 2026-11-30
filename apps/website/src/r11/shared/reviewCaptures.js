// The Reviews detail capture shared by every page that shows a review finding (Reviews, Software Factory).
export const REVIEW_FINDINGS = {
  lab: 'reviews/detail-findings',
  size: [2880, 4004],
};

// The same review on a 390px phone (a 2x capture of the real phone layout).
export const REVIEW_FINDINGS_PHONE = { lab: 'reviews/detail-findings-390', size: [780, 1688] };

// The focused finding for phones (source px): the verified blocker's title, its Claude-and-Codex badges, the description,
// the suggested-fix lines and how it was verified, near-square so it fills a phone frame at reading size.
export const FINDING_PHONE = [770, 1625, 1100, 850];
