import { useEffect, useMemo, useRef } from "react";

// Leaving the tab or window blurs the focused element while document.activeElement keeps pointing at
// it, and the browser re-fires `focus` on that element when the page becomes active again. Neither
// event is a user interaction, so popovers that open on focus must not treat the second one as one.
//
// Call `blur` from the trigger's blur handler and `focus` from its focus handler:
//  - `blur(element, restore)` notes a window blur. `restore` says whether the popover should come
//    back on return (only a popover that keyboard focus was showing).
//  - `focus()` returns null for an ordinary focus, otherwise whether to restore on this return.
export function useWindowRefocus() {
  const pending = useRef<boolean | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // The re-fired focus lands in the same activation. If none did (the element was disabled or
    // removed meanwhile), drop the note so the next real focus is not swallowed.
    function settle() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { pending.current = null; }, 100);
    }
    window.addEventListener("focus", settle);
    return () => {
      window.removeEventListener("focus", settle);
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  return useMemo(() => ({
    blur(element: HTMLElement, restore: boolean) {
      const windowBlur = !document.hasFocus() || document.activeElement === element;
      pending.current = windowBlur ? restore : null;
    },
    focus(): boolean | null {
      const restore = pending.current;
      pending.current = null;
      return restore;
    },
  }), []);
}
