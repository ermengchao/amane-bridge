import assert from "node:assert/strict";
const queries: string[] = [];
import { feed, titles } from "./feed";
import * as fs from "node:fs";
async function command(name: string, args = {}) {
  const c = await api("command", { name, ...args });
  for (let i = 0; i < 80; i++) {
    await Bun.sleep(250);
    const x = await api("command/" + c.id);
    if (x.status === "completed") return;
    if (x.status === "failed") throw Error(name + ": " + x.message);
  }
  throw Error("timeout: " + name);
}
import { adapter } from "./adapter";
import { api } from "./api";
const code = "TEST-123";
const handle = adapter("http://127.0.0.1:8080", "fixture", ":memory:", { mode: "amane" });
const server = Bun.serve({
  port: 8080,
  async fetch(req) {
    const u = new URL(req.url);
    if (
      u.pathname === "/api/metadata" &&
      req.headers.get("Authorization") === "Bearer fixture"
    )
      return Response.json({
        items: [
          {
            number: code,
            release: "2022-05-10",
            studio: "Example",
            runtime: 30,
          },
        ],
        total: 1,
      });
    console.log(u.pathname, u.searchParams.get("q") || "");
    if (u.pathname.startsWith("/tor")) {
      const q = u.searchParams.get("q");
      if (q) queries.push(q);
      return feed(u);
    }
    return handle(req);
  },
});
try {
  for (let i = 0; i < 100; i++) {
    try {
      await api("system/status");
      break;
    } catch {
      await Bun.sleep(400);
    }
  }
  assert.deepEqual(
    fs.readdirSync("/data/media"),
    [],
    "Run in a clean lab volume",
  );
  console.log("version", (await api("system/status")).version);
  const [hit] = await api("movie/lookup?term=" + code + "&itemType=scene");
  assert.equal(hit?.title, code);
  console.log(hit?.title, hit?.foreignId, hit?.itemType);
  if (!(await api("rootfolder")).length)
    await api("rootfolder", { path: "/data/media" });
  const m =
    (await api("movie"))[0] ??
    (await api("movie", {
      ...hit,
      rootFolderPath: "/data/media",
      qualityProfileId: 1,
      monitored: true,
      minimumAvailability: "released",
      addOptions: { searchForMovie: false },
    }));
  assert.equal(m.foreignId, hit.foreignId);
  console.log("added", m.id, m.path);
  const conf = await api("config/indexer");
  await api(
    "config/indexer/1",
    { ...conf, searchTitleOnly: true, searchStudioDate: false },
    "PUT",
  );
  const profile = await api("qualityprofile/1");
  await api(
    "qualityprofile/1",
    { ...profile, upgradeAllowed: true, cutoff: 1003 },
    "PUT",
  );
  async function setup(p: string, t: string, values: Record<string, unknown>) {
    if ((await api(p)).length) return;
    const x = (await api(p + "/schema")).find((x) => x.implementation === t);
    for (const f of x.fields) if (f.name in values) f.value = values[f.name];
    await api(p, {
      ...x,
      name: "Local" + t,
      enable: true,
      removeCompletedDownloads: false,
      enableRss: true,
      enableAutomaticSearch: true,
      enableInteractiveSearch: true,
      priority: 1,
    });
  }
  await setup("downloadclient", "TorrentBlackhole", {
    torrentFolder: "/data/grab",
    watchFolder: "/data/watch",
    saveMagnetFiles: true,
    magnetFileExtension: "magnet",
    readOnly: true,
  });
  await setup("indexer", "Torznab", {
    baseUrl: "http://bridge:8080/tor",
    apiPath: "/api",
    apiKey: "fixture",
    categories: [6000],
  });
  function sample(path: string, h: number) {
    fs.mkdirSync(path.substring(0, path.lastIndexOf("/")), { recursive: true });
    fs.copyFileSync("fixtures/" + h + ".mkv", path);
    fs.truncateSync(path, 300_000_000);
    fs.utimesSync(path, 1700000000, 1700000000);
  }
  if (!(await api("movie/" + m.id)).hasFile)
    sample(m.path + "/TEST-123.1080p.WEB-DL.H264-GRP.mkv", 1080);
  await command("RescanMovie", { movieId: m.id });
  const file = async () => (await api("moviefile?movieId=" + m.id))[0];
  const original = await file();
  assert.equal(original?.quality.quality.resolution, 1080);
  console.log("current", original.quality.quality.name);
  const list = await api("release?movieId=" + m.id);
  console.log(
    "results",
    list.map((r) => [r.title, r.rejected, r.rejections]),
  );
  assert(queries.some((q) => /^TEST[- ]123$/i.test(q)));
  assert.deepEqual(
    list.filter((r) => !r.rejected).map((r) => r.title),
    [titles[0]],
  );
  for (const t of titles.slice(1))
    assert(list.some((r) => r.title === t && r.rejected));
  await command("RssSync");
  const grabs = fs.readdirSync("/data/grab");
  console.log("RSS grab", grabs);
  assert.deepEqual(grabs, [titles[0] + ".magnet"]);
  const src = "/data/watch/" + titles[0] + ".mkv";
  sample(src, 2160);
  await command("RefreshMonitoredDownloads");
  // TorrentBlackhole requires an unchanged file for at least 30 seconds.
  await Bun.sleep(32000);
  await command("RefreshMonitoredDownloads");
  for (
    let n = 0;
    n < 25 && (await file())?.quality.quality.resolution !== 2160;
    n++
  )
    await Bun.sleep(400);
  const upgraded = await file();
  assert.equal(upgraded?.quality.quality.resolution, 2160);
  assert(!fs.existsSync(original.path));
  const a = fs.statSync(src),
    b = fs.statSync(upgraded.path);
  assert(a.ino === b.ino && a.dev === b.dev && a.nlink >= 2);
  console.log(
    "PASS",
    upgraded.quality.quality.name,
    "inode",
    a.ino,
    b.ino,
    "links",
    a.nlink,
  );
} finally {
  server.stop(true);
}
