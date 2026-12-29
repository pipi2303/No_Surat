import { z } from 'zod';

// Existing credentials stay usable. Enforce the policy when setting a new password.
export const newPassword = z
  .string()
  .max(128, 'Kata sandi maksimal 128 karakter.')
  .refine(
    (value) => value.trim().length >= 12,
    'Kata sandi minimal 12 karakter di luar spasi awal dan akhir.',
  );
