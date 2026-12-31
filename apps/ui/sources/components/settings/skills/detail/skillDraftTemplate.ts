/** The frontmatter agents read, with the words a person replaces. */
export const SKILL_DRAFT_FRONTMATTER = `---
name: new-skill
description: Say when an agent should use this skill.
---

`;

/** What a new skill starts as: that frontmatter, then the instructions people write. */
export const SKILL_DRAFT_TEMPLATE = `${SKILL_DRAFT_FRONTMATTER}## When to use
- The situations where this skill applies.

## How
1. The steps an agent follows.
`;
