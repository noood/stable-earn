/** Keyboard tab stops inside a container: focusable, enabled, visible and not inert. */
export function getTabStops(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")]
    .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
}
