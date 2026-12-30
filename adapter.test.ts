import { expect, test } from "bun:test";
import { convert, numberOf, adapter } from "./adapter";

const row = { number: "TEST-123", release: "2022-05-10", studio: "Example" };
test("normalization preserves leading zeroes and rejects partial matches", () => {
  expect(numberOf("test 0123")).toBe("TEST-0123");
  expect(numberOf("test123")).toBe("TEST-123");
  expect(numberOf("TEST-123 extra")).toBeNull();
});
test("stable scene ID independent of title and studio", () => {
  expect(convert(row).foreignIds).toEqual(
    convert({ ...row, studio: "Other" }).foreignIds,
  );
  expect(convert(row).foreignIds).not.toEqual(
    convert({ ...row, number: "TEST-124" }).foreignIds,
  );
  expect(() => convert({ ...row, release: "2022-02-30" })).toThrow();
});
test("authenticated search, exact filter and detail refresh", async () => {
  const amane = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const q = new URL(req.url);
      if (
        req.headers.get("Authorization") !== "Bearer test" ||
        q.pathname !== "/api/metadata"
      )
        return new Response(null, { status: 401 });
      return Response.json({ items: [row, { ...row, number: "TEST-1230" }] });
    },
  });
  try {
    const handle = adapter(amane.url.href, "test", ":memory:");
    async function read(path: string) {
      return (
        await handle(new Request("http://fixture/v4/scene/" + path))
      ).json();
    }
    const results = await read("search?q=test-123");
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe("TEST-123");
    expect(await read(results[0].foreignIds.stashId)).toEqual(results[0]);
    expect(await read("search?q=TEST-125")).toEqual([]);
  } finally {
    amane.stop(true);
  }
});

import { Database } from "bun:sqlite";
import {
  client,
  discovery,
  settings,
  onDemand,
  type Client,
} from "./automation";

test("automation is opt-in and refuses incomplete settings", () => {
  expect(settings({})).toEqual({ waitMs: 0 });
  expect(() => settings({ AUTO_DISCOVER: "true" })).toThrow();
  expect(() =>
    settings({ ON_DEMAND_SCRAPE: "true", SCRAPE_WAIT_SECONDS: "99" }),
  ).toThrow();
});

test("only exact search misses submit a scrape, concurrent searches share the task", async () => {
  let ready = false;
  const requests: any[] = [];
  const amane = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      if (req.headers.get("Authorization") !== "Bearer fixture")
        return new Response(null, { status: 403 });
      const path = new URL(req.url).pathname;
      if (path === "/api/metadata")
        return Response.json({ items: ready ? [row] : [] });
      if (path === "/api/tasks" && req.method === "POST") {
        requests.push(await req.json());
        return Response.json({ id: 8, status: "queued" }, { status: 202 });
      }
      if (path === "/api/tasks/8") {
        ready = true;
        return Response.json({ id: 8, status: "done" });
      }
      return new Response(null, { status: 404 });
    },
  });
  try {
    const app = adapter(amane.url.href, "fixture", ":memory:", {
      waitMs: 2500,
    });
    const search = async (q: string) =>
      (await app(new Request("http://local/v4/scene/search?q=" + q))).json();
    expect(await search("invalid")).toEqual([]);
    const results = await Promise.all([search("TEST123"), search("test-123")]);
    expect(results).toEqual([[convert(row)], [convert(row)]]);
    expect(await search("TEST123")).toEqual([convert(row)]);
    expect(requests).toEqual([{ type: "scrape", number: "TEST-123" }]);
  } finally {
    amane.stop(true);
  }
});

test("pending tasks survive worker recreation and failed jobs cool down", async () => {
  const db = new Database(":memory:");
  let status = "queued";
  const paths: string[] = [];
  const run = () =>
    onDemand(
      db,
      async (path) => {
        paths.push(path);
        return { id: 4, status };
      },
      async () => convert(row),
      1,
    )(row.number);
  expect(await run()).toBeNull();
  status = "running";
  expect(await run()).toBeNull();
  status = "failed";
  await expect(run()).rejects.toThrow();
  expect(await run()).toBeNull();
  expect(paths).toEqual(["api/tasks", "api/tasks/4", "api/tasks/4"]);
  db.close();
});

test("discovery skips history, paginates, retries after restart, respects unmonitored entries", async () => {
  const db = new Database(":memory:");
  const record = (id: number) => ({
    ...row,
    number: "TEST-" + id,
    id,
    created_at: "2025-01-01T00:00:00Z",
  });
  const library = [record(100)];
  const amane: Client = async (path) => {
    const offset = Number(
      new URL(path, "http://test").searchParams.get("offset"),
    );
    return { total: library.length, items: library.slice(offset, offset + 1) };
  };
  let offline = true;
  const additions: any[] = [];
  const whisparr: Client = async (path, body) => {
    if (offline) throw Error("offline");
    if (body) {
      additions.push(body);
      return { id: 1 };
    }
    if (path === "api/v3/movie")
      return [{ title: "TEST-101", monitored: false }];
    const code = new URL(path, "http://test").searchParams.get("term");
    if (code !== "TEST-102") throw Error("Unexpected lookup");
    return [
      {
        title: code,
        foreignId: convert(record(102)).foreignIds.stashId,
        itemType: "scene",
      },
    ];
  };
  const poll = () =>
    discovery(db, amane, async (code) => convert({ ...row, number: code }), {
      root: "/media/test",
      profile: 3,
      search: false,
      whisparr,
      interval: 30000,
    })();
  await poll();
  library.unshift(record(102), record(101));
  await expect(poll()).rejects.toThrow("offline");
  offline = false;
  await poll();
  await poll();
  expect(additions).toHaveLength(1);
  expect(additions[0]).toMatchObject({
    title: "TEST-102",
    monitored: true,
    rootFolderPath: "/media/test",
    qualityProfileId: 3,
    addOptions: { searchForMovie: false },
  });
  db.close();
});

test("HTTP discovery uses the configured Whisparr key and verifies the callback ID before adding", async () => {
  const db = new Database(":memory:");
  let handle: ReturnType<typeof adapter>;
  let valid = false;
  const posts: any[] = [];
  const movies: any[] = [];
  const mock = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.startsWith("/v4/")) return handle(req);
      if (
        u.pathname === "/api/metadata" &&
        req.headers.get("authorization") === "Bearer amane"
      )
        return Response.json({ items: movies, total: movies.length });
      if (
        req.headers.get("x-api-key") !== "whisparr" ||
        req.headers.has("authorization")
      )
        return new Response(null, { status: 403 });
      if (u.pathname === "/api/v3/movie/lookup") {
        const [hit] = await (
          await fetch(
            mock.url.href + "v4/scene/search?q=" + u.searchParams.get("term"),
          )
        ).json();
        return Response.json([
          {
            title: hit.title,
            foreignId: valid ? hit.foreignIds.stashId : "wrong",
            itemType: hit.itemType,
          },
        ]);
      }
      if (u.pathname === "/api/v3/movie") {
        if (req.method === "GET") return Response.json([]);
        posts.push(await req.json());
        return Response.json({ id: 77 });
      }
      return new Response(null, { status: 404 });
    },
  });
  try {
    handle = adapter(mock.url.href, "amane", ":memory:");
    const options = settings({
      AUTO_DISCOVER: "true",
      WHISPARR_URL: mock.url.href,
      WHISPARR_API_KEY: "whisparr",
      WHISPARR_ROOT_FOLDER: "/media/test",
      WHISPARR_QUALITY_PROFILE_ID: "2",
      SEARCH_ON_ADD: "true",
    });
    const amane = client(mock.url.href, { Authorization: "Bearer amane" });
    const poll = discovery(
      db,
      amane,
      async (code) =>
        (
          await (
            await fetch(mock.url.href + "v4/scene/search?q=" + code)
          ).json()
        )[0],
      options.discovery!,
    );
    await poll();
    movies.push({ ...row, id: 1, created_at: "2025-01-01T00:00:00Z" });
    await poll();
    expect(posts).toEqual([]);
    db.run("UPDATE discoveries SET due=0");
    valid = true;
    await poll();
    expect(posts).toHaveLength(1);
    expect(posts[0].addOptions.searchForMovie).toBe(true);
  } finally {
    mock.stop(true);
    db.close();
  }
});
