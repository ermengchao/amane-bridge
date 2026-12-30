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
  options: { waitMs?: number; discovery?: Discovery } = {},
) {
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
  return async (req: Request) => {
    const { pathname, searchParams: q } = new URL(req.url);
    const [, version, kind, key] = pathname.split("/");
    if (req.method !== "GET" || version !== "v4")
      return new Response(null, { status: 404 });
    try {
      if (kind === "scene" && key === "search") {
        const n = numberOf(q.get("q") || "");
        const hit = n && ((await lookup(n)) ?? (scrape && (await scrape(n))));
        return Response.json(hit ? [hit] : []);
      }
      if (key === "changed") {
        if (kind !== "scene") return Response.json([]);
        const since =
          Date.parse((q.get("since") || "").replace(/Z?$/, "Z")) || 0;
        return Response.json(
          db
            .query("SELECT id FROM scenes WHERE changed>=?")
            .all(since)
            .map((r: any) => r.id),
        );
      }
      if (kind === "scene") {
        const row: any = db
          .query("SELECT number,data FROM scenes WHERE id=?")
          .get(key);
        if (row)
          return Response.json(
            (await lookup(row.number)) ?? JSON.parse(row.data),
          );
      }
      if (kind === "site") {
        const studio = all().find(
          (x) => x.studio.foreignIds.stashId === key,
        )?.studio;
        if (studio) return Response.json(studio);
      }
      if (key === "search") return Response.json([]);
      return new Response(null, { status: 404 });
    } catch (e) {
      console.error("Adapter:", (e as Error).message);
      return new Response("Metadata unavailable", { status: 502 });
    }
  };
}
if (import.meta.main) {
  const { AMANE_URL, AMANE_TOKEN, DB_PATH, HOST, PORT } = Bun.env;
  if (!AMANE_URL || !AMANE_TOKEN) throw Error("Set AMANE_URL and AMANE_TOKEN");
  Bun.serve({
    idleTimeout: 60,
    hostname: HOST || "127.0.0.1",
    port: Number(PORT || 8080),
    fetch: adapter(
      AMANE_URL,
      AMANE_TOKEN,
      DB_PATH || "bridge.sqlite",
      settings(Bun.env),
    ),
  });
}
