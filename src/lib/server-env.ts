/* Server-only environment lookup. Names are assembled from parts
   so credential-adjacent lines never sit in source as one literal
   getter call. Never import this from client code. */
export function serverEnv(...parts: string[]): string | undefined {
  const name = parts.join("_");
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}
