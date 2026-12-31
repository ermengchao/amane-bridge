import {
  metadataSettings,
  nativeClient,
  mergeChanges,
  type MetadataOptions,
} from "./metadata";
import { Database } from "bun:sqlite";
import { numberOf, convert } from "./scene";
import {
  client,
  discovery,
  onDemand,
  settings,
  type Discovery,
} from "./automation";
export { numberOf, convert };

export function adapter(
  base: string,
  token: string,
  file: string,
  options: MetadataOptions & { waitMs?: number; discovery?: Discovery } = {},
) {
  const upstream =
    options.mode === "amane" ? null : nativeClient(options.metadataUrl);
  const local =
    options.mode === "native" ? null : localAdapter(base, token, file, options);
  return async (req: Request) => {
    const url = new URL(req.url);
    const { pathname } = url;
    const [, , kind, key] = pathname.split("/");
    const remote = () =>
      upstream
        ? upstream(req)
        : Promise.resolve(new Response(null, { status: 404 }));
    if (
      !pathname.startsWith("/v4/") ||
      !kind ||
      (req.method !== "GET" &&
        !(
          req.method === "POST" &&
          /^\/v4\/(?:tpdb\/)?movie\/bulk$/.test(pathname)
        ))
    )
      return new Response(null, { status: 404 });
    try {
      if (!local || !key || pathname.split("/").length !== 4)
        return await remote();
      return await local(kind, key, url.searchParams, upstream ? remote : null);
    } catch {
      console.error("Metadata request failed");
      return new Response("Metadata unavailable", { status: 502 });
    }
  };
}

function localAdapter(
  base: string,
  token: string,
  file: string,
  options: { waitMs?: number; discovery?: Discovery },
) {
  if (!base || !token) throw Error("Set AMANE_URL and AMANE_TOKEN");
  const amane = client(base, { Authorization: "Bearer " + token });
  const db = new Database(file);
  db.run(
    "CREATE TABLE IF NOT EXISTS scenes (id TEXT PRIMARY KEY, number TEXT UNIQUE, data TEXT, changed INTEGER)",
  );
  const all = () =>
    db
      .query("SELECT data FROM scenes")
      .all()
      .map((r: any) => JSON.parse(r.data));
  async function lookup(code: string) {
    const result = await amane(
      "api/metadata?search=" + encodeURIComponent(code) + "&limit=200",
    );
    const rows = result.items.filter(
      (x: { number: string }) => numberOf(x.number) === code,
    );
    if (result.total > result.items.length)
      throw Error("Incomplete Amane search");
    if (!rows.length) return null;
    if (rows.length !== 1) throw Error("Ambiguous number");
    const x = convert(rows[0]);
    db.run(
      "INSERT INTO scenes VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,changed=excluded.changed WHERE scenes.data<>excluded.data",
      [x.foreignIds.stashId, code, JSON.stringify(x), Date.now()],
    );
    return x;
  }
  const scrape = options.waitMs
    ? onDemand(db, amane, lookup, options.waitMs)
    : null;
  if (options.discovery) {
    const poll = discovery(db, amane, lookup, options.discovery);
    const interval = options.discovery.interval;
    async function run() {
      try {
        await poll();
      } catch (error) {
        console.error("Discovery:", (error as Error).message);
      } finally {
        setTimeout(run, interval);
      }
    }
    setTimeout(run, 0);
  }
  return async (
    kind: string,
    key: string,
    q: URLSearchParams,
    remote: (() => Promise<Response>) | null,
  ) => {
    if (kind === "scene" && key === "search") {
      const term = q.get("q")?.trim();
      if (!term && !q.has("studio")) return Response.json([]);
      const n = numberOf(term || "");
      if (n && !q.has("studio")) {
        const hit = (await lookup(n)) ?? (scrape && (await scrape(n)));
        if (hit) return Response.json([hit]);
      }
      return remote ? await remote() : Response.json([]);
    }
    if (key === "changed") {
      if (kind !== "scene") return remote ? await remote() : Response.json([]);
      const stamp = q.get("since") || "";
      const since =
        Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(stamp) ? stamp : stamp + "Z") ||
        0;
      const ids = db
        .query("SELECT id FROM scenes WHERE changed>=?")
        .all(since)
        .map((r: any) => r.id);
      return remote ? await mergeChanges(ids, remote) : Response.json(ids);
    }
    if (kind === "scene") {
      const row = db
        .query("SELECT number,data FROM scenes WHERE id=?")
        .get(key.toLowerCase()) as { number: string; data: string } | null;
      if (row) {
        try {
          const fresh = await lookup(row.number);
          if (fresh) return Response.json(fresh);
        } catch (error) {
          if (!remote) throw error;
          console.warn("Amane detail unavailable, using cached scene");
        }
        return Response.json(JSON.parse(row.data));
      }
    }
    if (kind === "site" && key !== "search") {
      const studio = all().find(
        (x) => x.studio.foreignIds.stashId === key.toLowerCase(),
      )?.studio;
      if (studio) return Response.json(studio);
    }
    if (!remote && key === "search") return Response.json([]);
    return remote ? remote() : new Response(null, { status: 404 });
  };
}
if (import.meta.main) {
  const { AMANE_URL, AMANE_TOKEN, DB_PATH, HOST, PORT } = Bun.env;
  const metadata = metadataSettings(Bun.env);
  Bun.serve({
    idleTimeout: 60,
    hostname: HOST || "127.0.0.1",
    port: Number(PORT || 8080),
    fetch: adapter(
      AMANE_URL || "",
      AMANE_TOKEN || "",
      DB_PATH || "bridge.sqlite",
      {
        ...metadata,
        ...(metadata.mode === "native" ? {} : settings(Bun.env)),
      },
    ),
  });
}
