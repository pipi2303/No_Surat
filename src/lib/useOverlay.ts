import { useEffect, useRef } from 'react';

// Keep keyboard navigation inside the visible layer and restore the trigger on close.
export function useOverlay<T extends HTMLElement>(open: boolean, dismiss: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(dismiss);
  useEffect(() => { close.current = dismiss; }, [dismiss]);
  useEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const controls = () => Array.from(panel.querySelectorAll<HTMLElement>(
      'button, input, select, textarea, a[href], [tabindex]'
    )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') &&
      !el.closest('[inert]') && el.getClientRects().length);
    (panel.querySelector<HTMLElement>('[data-dismiss]') ?? panel).focus({preventScroll:true});
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      } else if (event.key === 'Tab') {
        const items = controls();
        const index = items.findIndex(el => el === document.activeElement);
        if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
          event.preventDefault();
          (items[event.shiftKey ? items.length - 1 : 0] ?? ref.current)?.focus();
        }
      }
    }
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
    };
  }, [open]);
  return ref;
}
