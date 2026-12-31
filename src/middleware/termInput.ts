import { z } from 'zod';
import { officeDate } from '../lib/letterDates.ts';

export const termInput = z.object({
  kind: z.enum(['trial', 'subscription']),
  until: z.string().date().refine(date => date >= officeDate()),
}).strict().nullable().optional();
