// Giving focus back to a trigger after a dialog closes is not a new interaction, so triggers that
// open a tooltip on focus must stay quiet for it. focus() dispatches its events synchronously, which
// lets a module flag cover exactly that call.
let restoring = false;

export function restoreFocus(element: HTMLElement) {
  restoring = true;
  try {
    element.focus({ preventScroll: true });
  } finally {
    restoring = false;
  }
}

export function isRestoringFocus() {
  return restoring;
}
