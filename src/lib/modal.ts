// The keyboard in a dialog (console#262), as an action on its role="dialog" element: it takes the focus on opening
// and gives it back on closing, Tab stays inside, and Esc runs `close` (none given: Esc is the dialog's own, or
// nothing while a write runs). With dialogs on top of each other only the newest one holds the keys.
const open: HTMLElement[] = [];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export function modal(node: HTMLElement, close?: () => void) {
  const before = document.activeElement as HTMLElement | null;
  open.push(node);
  node.tabIndex = -1;
  node.style.outline = "none";
  // an autofocus field inside keeps the focus
  if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });

  function keydown(e: KeyboardEvent) {
    if (open.at(-1) !== node) return;
    if (e.key === "Escape" && close) {
      // not the page's too: its Esc would clear a selection behind the dialog
      e.stopImmediatePropagation();
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const all = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length);
      const at = document.activeElement;
      const inside = node.contains(at) && at !== node;
      const edge = e.shiftKey ? all[0] : all.at(-1);
      if (all.length && inside && at !== edge) return;
      e.preventDefault();
      (e.shiftKey ? all.at(-1) : all[0])?.focus();
    }
  }
  window.addEventListener("keydown", keydown, true);
  return {
    update(c?: () => void) {
      close = c;
    },
    destroy() {
      window.removeEventListener("keydown", keydown, true);
      open.splice(open.indexOf(node), 1);
      if (before?.isConnected) before.focus({ preventScroll: true });
    },
  };
}
