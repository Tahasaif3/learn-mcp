// Fetches a client's Client ID Metadata Document. The client chooses the URL, so this
// is a request an outsider can make our server send. Better Auth's own fetcher pins
// DNS using Node APIs that Workers do not provide; a Worker's fetch cannot reach a
// private network, so what is left to enforce is HTTPS and no redirects.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadata(
  input: RequestInfo | URL,
  init?: RequestInit,
  send: typeof fetch = fetch,
): Promise<Response> {
  const request = new Request(input, init);
  if (new URL(request.url).protocol !== "https:") throw new TypeError("Client metadata must be fetched over HTTPS");
  const response = await send(new Request(request, { redirect: "manual" }));
  // 304 Not Modified is not a redirect: Better Auth uses it to revalidate a cached document.
  if (REDIRECTS.has(response.status)) throw new TypeError("Client metadata URL must not redirect");
  return response;
}
