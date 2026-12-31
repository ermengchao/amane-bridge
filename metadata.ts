export type MetadataOptions = {
  mode?: "hybrid" | "native" | "amane";
  metadataUrl?: string;
};

export function metadataSettings(
  env: Record<string, string | undefined>,
): MetadataOptions {
  const mode = env.METADATA_MODE ?? "hybrid";
  if (mode !== "hybrid" && mode !== "native" && mode !== "amane")
    throw Error("Invalid METADATA_MODE");
  return { mode, metadataUrl: env.WHISPARR_METADATA_URL };
}

export function nativeClient(base = "https://api.whisparr.com/v4/") {
  const root = new URL(base.replace(/\/\{route\}$/, "/"));
  if (
    !["http:", "https:"].includes(root.protocol) ||
    root.username ||
    root.password ||
    root.search ||
    root.hash
  )
    throw Error(
      "Expected a Whisparr metadata base URL without credentials, query or fragment",
    );
  if (!root.pathname.endsWith("/")) root.pathname += "/";

  return async (req: Request) => {
    const source = new URL(req.url);
    const target = new URL(root);
    // Only the configured origin can receive requests. Never forward caller credentials.
    target.pathname += source.pathname.slice("/v4/".length);
    for (const [key, value] of source.searchParams) {
      if (["q", "since", "year", "studio", "date"].includes(key))
        target.searchParams.append(key, value);
    }
    const post = req.method === "POST";
    const response = await fetch(target, {
      method: req.method,
      headers: post
        ? { "Content-Type": "application/json" }
        : { Accept: "application/json" },
      body: post ? await req.arrayBuffer() : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const headers = new Headers({
      "Content-Type": "application/json",
      "X-Content-Type-Options": "nosniff",
    });
    const retry = response.headers.get("retry-after");
    if (retry) headers.set("Retry-After", retry);
    return new Response(response.body, { status: response.status, headers });
  };
}

export async function mergeChanges(
  local: string[],
  remote: () => Promise<Response>,
) {
  try {
    const response = await remote();
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("Remote changes unavailable");
    }
    const ids = await response.json();
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
      throw Error("Invalid change feed");
    return Response.json([...new Set([...local, ...ids])]);
  } catch {
    console.warn(
      "Native scene changes unavailable, returning local changes only",
    );
    return Response.json(local);
  }
}
