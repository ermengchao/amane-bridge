import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

export function numberOf(input: string) {
  const m = /^([a-z]{2,5})[- _.]?(\d{3,5})$/i.exec(input.trim());
  return m ? m[1].toUpperCase() + "-" + m[2] : null;
}
function id(key: string) {
  const bytes = createHash("sha256")
    .update("amane-bridge:v1:" + key)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes
    .toString("hex")
    .replace(/(.{8})(.{4})(.{4})(.{4})(.+)/, "$1-$2-$3-$4-$5");
}
type Entry = {
  number: string;
  studio?: string;
  release: string;
  runtime?: number;
  plot?: string;
  title?: string;
};
export function convert(row: Entry) {
  const code = numberOf(row.number);
  if (!code || !/^\d{4}-\d\d-\d\d$/.test(row.release) || !row.studio?.trim())
    throw Error("Incomplete record");
  const date = new Date(row.release + "T00:00:00Z").toISOString();
  if (!date.startsWith(row.release)) throw Error("Invalid date");
  const studio = {
    title: row.studio,
    foreignIds: { stashId: id("studio:" + row.studio) },
    images: [],
    aliases: [],
  };
  return {
    title: code,
    code,
    itemType: "scene",
    foreignIds: { stashId: id("scene:" + code) },
    studio,
    releaseDateUtc: date,
    releaseDate: row.release,
    year: Number(date.slice(0, 4)),
    duration: row.runtime ?? 0,
    overview: row.plot || row.title || code,
    images: [],
    credits: [],
    genres: [],
    tags: [],
    alternativeTitles: [],
  };
}
export function adapter(base: string, token: string, file: string) {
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
    const url = new URL("/api/metadata", base);
    url.searchParams.set("search", code);
    url.searchParams.set("limit", "200");
    const r = await fetch(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw Error("Amane HTTP " + r.status);
    const rows = (await r.json()).items.filter(
      (x: Entry) => numberOf(x.number) === code,
    );
    if (!rows.length) return null;
    if (rows.length !== 1) throw Error("Ambiguous number");
    const x = convert(rows[0]);
    db.run(
      "INSERT INTO scenes VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,changed=excluded.changed WHERE scenes.data<>excluded.data",
      [x.foreignIds.stashId, code, JSON.stringify(x), Date.now()],
    );
    return x;
  }
  return async (req: Request) => {
    const { pathname, searchParams: q } = new URL(req.url);
    const [, version, kind, key] = pathname.split("/");
    if (req.method !== "GET" || version !== "v4")
      return new Response(null, { status: 404 });
    try {
      if (kind === "scene" && key === "search") {
        const n = numberOf(q.get("q") || "");
        const hit = n && (await lookup(n));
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
    hostname: HOST || "127.0.0.1",
    port: Number(PORT || 8080),
    fetch: adapter(AMANE_URL, AMANE_TOKEN, DB_PATH || "bridge.sqlite"),
  });
}
