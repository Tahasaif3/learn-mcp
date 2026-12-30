// What may be written to a log or sent back in an error. A database or library error can carry a connection string,
// a host name, a user name or a token, so every message that leaves the server goes through here first.

/** The message of an error with credentials and long secret-looking strings taken out, and a length limit. */
export function describeError(err: unknown, max = 200): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "unknown error";
  return redact(raw, max);
}

export function redact(text: string, max = 200): string {
  return text
    // connection strings and any URL with a user:password@ part
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*@[^\s"'<>]*/gi, "[hidden url]")
    // postgres errors name the user and the host
    .replace(/(for user|role|user)\s+"[^"]*"/gi, '$1 "[hidden]"')
    .replace(/\b[a-z0-9-]+\.[a-z0-9-]+\.[a-z0-9.-]*(neon\.tech|workers\.dev|cloudflare\.com)\b/gi, "[hidden host]")
    // anything that looks like a key or token: a long run of letters, digits, dashes, dots and underscores
    .replace(/[A-Za-z0-9_\-.]{32,}/g, "[hidden]")
    .slice(0, max);
}
