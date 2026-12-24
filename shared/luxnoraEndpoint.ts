// Set this only after verifying ownership of the Free Worker. Never read the
// endpoint from a query parameter or localStorage: it receives an ID token.
export function workerOrigin(account: string): string {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(account)
    ? "https://pcs-luxnora."+account+".workers.dev" : "";
}
export const luxnoraOrigin = workerOrigin("1453manamana5");
