import { createContext, useContext, useEffect, useMemo, useRef } from 'react';

export function useBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}

export function usePageGuard() {
  const state = useRef({ dirty: false, saving: false });
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!state.current.dirty && !state.current.saving) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  return useMemo(() => ({
    mark: () => { state.current.dirty = true; },
    saved: () => { state.current.dirty = false; },
    canLeave: () => !state.current.saving && (!state.current.dirty ||
      window.confirm('Perubahan belum disimpan. Buang perubahan dan lanjutkan?')),
    saving: (value: boolean) => { state.current.saving = value; },
  }), []);
}

export const FormGuard = createContext<ReturnType<typeof usePageGuard> | null>(null);

export function useFormGuard(saving: boolean) {
  const guard = useContext(FormGuard)!;
  useEffect(() => {
    guard.saving(saving);
    return () => guard.saving(false);
  }, [guard, saving]);
  return guard;
}
