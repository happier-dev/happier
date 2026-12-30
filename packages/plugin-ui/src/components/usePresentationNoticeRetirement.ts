import { useEffect, useRef, useState } from 'react';

/** What a notice offers decides how long it stands: one with Undo needs the time to change one's mind. */
const LIFETIME_MS = { plain: 4_000, undo: 9_000 } as const;

/** A notice gets a fresh reading interval once neither pointer nor keyboard is using it. `null`: it stays. */
export function usePresentationNoticeRetirement(identity: unknown, lifetime: keyof typeof LIFETIME_MS | null, retire: () => void) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const retireRef = useRef(retire);
  retireRef.current = retire;

  useEffect(() => {
    if (lifetime === null || focused || hovered) return;
    const timeout = setTimeout(() => retireRef.current(), LIFETIME_MS[lifetime]);
    return () => clearTimeout(timeout);
  }, [lifetime, focused, hovered, identity]);

  return { setFocused, setHovered };
}
