import { z } from 'zod';

const smtp = z
  .object({
    from: z.string().trim().email(),
    password: z
      .string()
      .min(1)
      .refine((value) => !!value.trim()),
    host: z
      .string()
      .regex(/^[a-z0-9.-]+$/i)
      .default('smtp.gmail.com'),
    port: z.union([z.literal(465), z.literal(587)]).default(465),
  })
  .strict();

export function resetMailConfig(env: NodeJS.ProcessEnv = process.env, slug = '') {
  try {
    const url = new URL(env.APP_URL || '');
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (local && env.NODE_ENV === 'production') return;
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return;
    const origin = url.origin;
    // Only server operators configure senders. Never trust a company contact address as SMTP identity.
    const overrides = JSON.parse(env.TENANT_RESET_SMTP || '{}');
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return;
    const custom = !!slug && Object.hasOwn(overrides, slug);
    if (!custom && env.RESET_MAIL_PROVIDER === 'resend') {
      const key = env.RESEND_API_KEY?.trim();
      const from = env.RESET_EMAIL_FROM?.trim();
      if (!key || /\s/.test(key) || !from || !z.string().email().safeParse(from).success) return;
      return { origin, provider: 'resend' as const, from, key };
    }
    const parsed = smtp.safeParse(
      custom
        ? overrides[slug]
        : {
            from: env.GMAIL_USER || 'pinus.admin888@gmail.com',
            password: env.GMAIL_APP_PASSWORD?.replace(/\s/g, ''),
          },
    );
    if (!parsed.success) return;
    return { origin, provider: 'smtp' as const, ...parsed.data };
  } catch {
    return;
  }
}
