import { createContext, useContext } from 'react';
import type { Features } from './plans.ts';

export const FeatureContext = createContext<Features | null>(null);
export function useFeatures() {
  const enabled = useContext(FeatureContext);
  if (!enabled) throw new Error('Pengaturan perusahaan belum tersedia.');
  return enabled;
}

export const GrantContext = createContext<readonly import('./roleAccess.ts').Action[]>([]);
export function useGrants() {
  return useContext(GrantContext);
}
