// Only explicitly user-facing validation failures may cross the API boundary.
export class PublicError extends Error {}
export function publicMessage(error: unknown, fallback: string) {
  return error instanceof PublicError ? error.message : fallback;
}
