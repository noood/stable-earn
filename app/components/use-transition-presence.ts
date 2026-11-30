import { useCallback, useLayoutEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";

export function useTransitionPresence<T extends HTMLElement>(
  open: boolean,
  panelRef: RefObject<T | null>,
) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);

  useLayoutEffect(() => {
    if (open || !present) return;
    const panel = panelRef.current;
    const animations = panel?.getAnimations() ?? [];
    if (animations.length === 0) {
      setPresent(false);
      return;
    }

    // Keep the inert panel until the CSS transition finishes or is canceled.
    let active = true;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (active) setPresent(false);
    });
    return () => { active = false; };
  }, [open, panelRef, present]);

  return [present, setPresent] as const;
}

export function usePopoverPresence<T extends HTMLElement>(
  open: boolean,
  setOpen: Dispatch<SetStateAction<boolean>>,
  panelRef: RefObject<T | null>,
) {
  const [present, setPresent] = useTransitionPresence(open, panelRef);
  const dismissImmediately = useCallback(() => {
    setOpen(false);
    setPresent(false);
  }, [setOpen, setPresent]);

  return { present, dismissImmediately };
}
