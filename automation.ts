import { Database } from "bun:sqlite";
import { numberOf, convert } from "./scene";

type Scene = ReturnType<typeof convert>;
type Lookup = (code: string) => Promise<Scene | null>;
export type Client = (path: string, body?: object) => Promise<any>;
export type Discovery = {
  whisparr: Client;
  root: string;
  profile: number;
  search: boolean;
  interval: number;
};

export function client(base: string, headers: Record<string, string>): Client {
  const origin = new URL(base);
  if (
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password
  )
    throw Error("Expected an HTTP(S) base URL without credentials");
  if (!origin.pathname.endsWith("/")) origin.pathname += "/";
  return async (path, body) => {
    const response = await fetch(new URL(path, origin), {
      headers: { ...headers, "Content-Type": "application/json" },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok)
      throw Error(path.split("?")[0] + " HTTP " + response.status);
    return response.json();
  };
}

export function onDemand(
  db: Database,
  amane: Client,
  lookup: Lookup,
  waitMs: number,
) {
  db.run(
    "CREATE TABLE IF NOT EXISTS scrapes(code TEXT PRIMARY KEY, task INTEGER, started INTEGER)",
  );
  const pending = new Map<string, Promise<Scene | null>>();
  async function run(code: string) {
    const now = Date.now();
    const deadline = now + waitMs;
    const previous = db
      .query("SELECT task, started FROM scrapes WHERE code=?")
      .get(code) as { task: number | null; started: number } | null;
    let task;
    if (previous && previous.started > now - 600_000) {
      if (!previous.task) return null;
      task = await amane("api/tasks/" + previous.task);
    } else {
      db.run("DELETE FROM scrapes WHERE started<=?", [now - 600_000]);
      const recent = db
        .query("SELECT count(*) AS n FROM scrapes WHERE started>?")
        .get(now - 60000) as { n: number };
      if (recent.n >= 10) throw Error("Scrape budget exhausted");
      // Reserve before the POST, including when the response is lost.
      db.run("INSERT INTO scrapes VALUES(?,NULL,?)", [code, now]);
      task = await amane("api/tasks", { type: "scrape", number: code });
      if (!Number.isSafeInteger(task.id) || task.id <= 0)
        throw Error("Invalid scrape ID");
      db.run("UPDATE scrapes SET task=? WHERE code=?", [task.id, code]);
    }
    const taskId = task.id;
    while (task.status === "queued" || task.status === "running") {
      if (Date.now() + 1000 > deadline) return null;
      await Bun.sleep(1000);
      task = await amane("api/tasks/" + taskId);
    }
    db.run("UPDATE scrapes SET task=NULL WHERE code=?", [code]);
    if (task.status !== "done") throw Error("Amane scrape did not complete");
    return lookup(code);
  }
  return (code: string) => {
    const active = pending.get(code);
    if (active) return active;
    const work = run(code).finally(() => pending.delete(code));
    pending.set(code, work);
    return work;
  };
}

type Cursor = { stamp: number; id: number };
function newer(a: Cursor, b: Cursor) {
  return a.stamp > b.stamp || (a.stamp === b.stamp && a.id > b.id);
}

export function discovery(
  db: Database,
  amane: Client,
  lookup: Lookup,
  config: Discovery,
) {
  const { whisparr, root, profile, search } = config;
  db.run(
    "CREATE TABLE IF NOT EXISTS discovery_cursor(singleton INTEGER PRIMARY KEY, stamp INTEGER, id INTEGER)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS discoveries(code TEXT PRIMARY KEY, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0)",
  );

  async function collect() {
    const cursor = db
      .query("SELECT stamp,id FROM discovery_cursor WHERE singleton=1")
      .get() as Cursor | null;
    let latest = cursor ?? { stamp: 0, id: 0 };
    const codes = new Set<string>();
    let offset = 0;
    for (;;) {
      const page = await amane(
        "api/metadata?sort_by=created_at&order=desc&limit=200&offset=" + offset,
      );
      if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total))
        throw Error("Invalid metadata page");
      let older = false;
      for (const row of page.items) {
        const point = { stamp: Date.parse(row.created_at), id: row.id };
        if (!Number.isFinite(point.stamp) || !Number.isSafeInteger(point.id))
          throw Error("Invalid metadata cursor");
        if (newer(point, latest)) latest = point;
        if (cursor && point.stamp < cursor.stamp) older = true;
        if (cursor && newer(point, cursor)) {
          const code = numberOf(row.number);
          if (code) codes.add(code);
        }
      }
      offset += page.items.length;
      if (older || offset >= page.total) break;
      if (!page.items.length) throw Error("Incomplete metadata page");
      if (!cursor && Date.parse(page.items.at(-1).created_at) < latest.stamp)
        break;
    }
    db.transaction(() => {
      for (const code of codes)
        db.run("INSERT OR IGNORE INTO discoveries(code) VALUES(?)", [code]);
      db.run("INSERT OR REPLACE INTO discovery_cursor VALUES(1,?,?)", [
        latest.stamp,
        latest.id,
      ]);
    })();
    if (!cursor)
      console.log("Discovery baseline saved. Existing entries skipped.");
  }

  return async () => {
    await collect();
    const jobs = db
      .query(
        "SELECT code,attempts FROM discoveries WHERE due>=0 AND due<=? ORDER BY due,rowid LIMIT 20",
      )
      .all(Date.now()) as { code: string; attempts: number }[];
    if (!jobs.length) return;
    const movies = await whisparr("api/v3/movie");
    if (!Array.isArray(movies)) throw Error("Invalid Whisparr library");
    const known = new Set(
      movies.flatMap((m: any) => [
        m.foreignId,
        numberOf(m.title ?? ""),
        numberOf(m.code ?? ""),
      ]),
    );
    for (const { code, attempts } of jobs) {
      try {
        if (!known.has(code)) {
          const scene = await lookup(code);
          if (!scene) throw Error("Missing Amane record");
          const id = scene.foreignIds.stashId;
          if (!known.has(id)) {
            const hits = await whisparr(
              "api/v3/movie/lookup?term=" +
                encodeURIComponent(code) +
                "&itemType=scene",
            );
            const matches = hits.filter(
              (h: any) =>
                h.foreignId === id &&
                h.itemType === "scene" &&
                h.title === code,
            );
            if (matches.length !== 1)
              throw Error("Expected one matching Whisparr scene");
            if (!matches[0].id) {
              await whisparr("api/v3/movie", {
                ...matches[0],
                rootFolderPath: root,
                qualityProfileId: profile,
                monitored: true,
                minimumAvailability: "released",
                addOptions: { searchForMovie: search },
              });
              console.log("Added one monitored scene");
            }
          }
        }
        db.run("UPDATE discoveries SET due=-1 WHERE code=?", [code]);
      } catch (error) {
        const delay = Math.min(86400, 60 * 2 ** attempts);
        db.run(
          "UPDATE discoveries SET attempts=attempts+1,due=? WHERE code=?",
          [Date.now() + delay * 1000, code],
        );
        console.error("Discovery will retry:", (error as Error).message);
      }
    }
  };
}

export function settings(env: Record<string, string | undefined>) {
  function enabled(key: string) {
    const value = env[key] ?? "false";
    if (value !== "true" && value !== "false") throw Error("Invalid " + key);
    return value === "true";
  }
  function integer(key: string, fallback: number, min: number, max: number) {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw Error("Invalid " + key);
    return value;
  }
  const waitMs = enabled("ON_DEMAND_SCRAPE")
    ? integer("SCRAPE_WAIT_SECONDS", 8, 1, 20) * 1000
    : 0;
  if (!enabled("AUTO_DISCOVER")) return { waitMs };
  const { WHISPARR_URL, WHISPARR_API_KEY, WHISPARR_ROOT_FOLDER: root } = env;
  if (!WHISPARR_URL || !WHISPARR_API_KEY || !root?.startsWith("/"))
    throw Error(
      "Set WHISPARR_URL, WHISPARR_API_KEY and an absolute WHISPARR_ROOT_FOLDER",
    );
  return {
    waitMs,
    discovery: {
      whisparr: client(WHISPARR_URL, { "X-Api-Key": WHISPARR_API_KEY }),
      root,
      profile: integer("WHISPARR_QUALITY_PROFILE_ID", 0, 1, 2147483647),
      search: enabled("SEARCH_ON_ADD"),
      interval: integer("DISCOVERY_INTERVAL_SECONDS", 300, 30, 86400) * 1000,
    },
  };
}
