# Amane Bridge

Amane Bridge lets an unmodified Whisparr v3 instance look up scenes by JAV code using Amane. The bridge uses the normalized code as both the scene title and code. Whisparr handles release matching, quality upgrades, and imports.

## Metadata modes

**Upgrading from Amane-only releases** — the default is now `hybrid`. The existing Whisparr metadata URL can stay pointed at the bridge. Set `METADATA_MODE=amane` before upgrading if search terms and IDs must stay local.

| `METADATA_MODE` | Routing |
| --- | --- |
| `hybrid` (default) | Try Amane for supported scene codes. Forward misses, free-text searches, studio/date queries, movies, performers and other native routes to Whisparr. |
| `amane` | Keep the previous local-only behavior. Unsupported searches return an empty array. |
| `native` | Forward metadata requests directly. Skip Amane, SQLite, scraping and discovery. Locally generated IDs require switching back to hybrid or Amane mode. |

`WHISPARR_METADATA_URL` defaults to `https://api.whisparr.com/v4/`. Use a trusted metadata server with the version prefix. A trailing `{route}` placeholder is accepted. Keep this separate from `WHISPARR_URL`, the local application API used for discovery. Pointing the upstream at the bridge itself creates a loop.

Hybrid and native modes send forwarded search terms, filters and resource IDs to the upstream. The bridge only copies the query fields `q`, `since`, `year`, `studio` and `date`. It sends no incoming cookies, authorization headers or local API keys. It supports GET and the two JSON bulk POST routes for movies and TPDB movies. The upstream timeout is eight seconds. Redirects are disabled.

In hybrid mode the bridge checks its SQLite records for scene and studio IDs before forwarding unknown IDs. Keep the database across upgrades. An Amane scene refresh falls back to the cached record if Amane is unavailable. The scene change feed merges and deduplicates both sources. If the native feed fails, the bridge logs a warning and returns local changes only. Empty scene searches used as health probes stay local.


## Run with Podman

The examples use fish. Pull the image for Linux amd64 or arm64 from GitHub Container Registry.

```fish
set image ghcr.io/ermengchao/amane-bridge:latest
podman pull $image
```

The `latest` tag tracks `main`. Use `sha-<short-commit>` to pin a build. To build locally instead, run the following from the repository root.

```fish
set image localhost/amane-bridge:latest
podman build -f Containerfile -t $image .
```

Set the Amane server URL to an address reachable from the container. The example assumes Amane is listening on the host at port 3010. Enter the token at the prompt to keep it out of shell history.

```fish
read -s -P 'Amane token > ' token
printf '%s' "$token" | podman secret create amane-token -
set -e token
```

Skip secret creation if `amane-token` already exists. Start the bridge with a named volume for SQLite.

```fish
podman run -d --init --name amane-bridge \
    --http-proxy=false \
    -p 127.0.0.1:8080:8080 \
    -v amane-bridge-data:/data \
    -e AMANE_URL=http://host.containers.internal:3010 \
    --secret amane-token,type=env,target=AMANE_TOKEN \
    $image
```

The example disables proxy inheritance so requests to a local Amane server stay local. Omit `--http-proxy=false` if Amane requires the host's HTTP proxy.

The image runs as the unprivileged `bun` user. If you use a bind mount instead of a named volume, make sure that user can write to `/data`. Keep the bridge on a trusted network because its HTTP endpoints have no authentication.

## Configure Whisparr

1. Stop your test instance. In its `config.xml`, add or replace the following element inside `<Config>`. Keep the literal `{route}` placeholder.

   ```xml
   <WhisparrMetadata>http://127.0.0.1:8080/v4/{route}</WhisparrMetadata>
   ```

2. If Whisparr also runs in a container, attach both containers to the same DNS-enabled Podman network and use `http://amane-bridge:8080/v4/{route}` instead. The loopback address inside a container points to that container.
3. Restart Whisparr. Enable **Search Title Only**, disable **Search Studio Date**, and search for an existing Amane code under **Scenes**.
4. For automatic upgrades, enable upgrades in the quality profile and choose a cutoff. For hardlinks, keep downloads and the library on the same filesystem under a single mount.

To test the bridge directly, replace `TEST-123` with a code in your Amane library.

```fish
curl -fsS 'http://127.0.0.1:8080/v4/scene/search?q=TEST-123'
```

## Run locally with Bun

The service uses Bun's built-in HTTP and SQLite APIs. No package installation is required.

```fish
set -gx AMANE_URL http://127.0.0.1:3010
read -sx -P 'Amane token > ' AMANE_TOKEN
bun adapter.ts
```

| Variable | Local default | Container default |
| --- | --- | --- |
| `AMANE_URL` | Required unless native | Required unless native |
| `AMANE_TOKEN` | Required unless native | Required unless native |
| `HOST` | `127.0.0.1` | `0.0.0.0` |
| `PORT` | `8080` | `8080` |
| `DB_PATH` | `bridge.sqlite` | `/data/bridge.sqlite` |

## Optional automation

Both features are off by default. Run one bridge per persistent database. Protect the HTTP listener **before** enabling automation. A caller who can reach scene search can cause Amane to scrape and, if discovery is enabled, cause Whisparr to monitor a scene. Use a private network or firewall rules for both IPv4 and IPv6. Only enable discovery for an Amane library whose new entries you want monitored.

### Scrape missing codes

Set `ON_DEMAND_SCRAPE=true` to submit an Amane scrape on an exact, valid scene search miss. Existing matches, detail refreshes, empty queries and unsupported codes never submit tasks. Ensure the token can submit and inspect tasks.

The bridge posts `{"type":"scrape","number":"TEST-123"}` to `/api/tasks`, polls `/api/tasks/{id}` and repeats the exact lookup after completion. The polling window defaults to 8 seconds (`SCRAPE_WAIT_SECONDS`, 1–20). Individual HTTP calls have separate six-second timeouts. If the task is still queued or running, hybrid mode tries the native search and Amane-only mode returns an empty result. Search again later. Amane continues working independently. A failed task returns HTTP 502. Concurrent requests share work. SQLite suppresses repeat submissions for ten minutes per code and limits new submissions to ten per minute.

### Discover new Amane records

Enable automatic scraping on an [Amane subscription](https://sqzw-x.github.io/amane/user/scraping/) or submit a scrape in Amane. Discovery watches **all** newly created Amane entries, including manual and on-demand scrapes. It does not read RSS directly. The first successful poll establishes a baseline without importing existing records. Wait for the baseline log before testing. Later polls use creation time and numeric ID. Editing a pre-existing record does not make it new.

Set these variables on the bridge container. Use a Whisparr API key from Settings → General, an existing root folder as seen **inside Whisparr**, and an existing quality profile ID. Example Podman arguments to insert before `$image` in the run command above, assuming you already created the `whisparr-api-key` Podman secret:

```fish
    -e ON_DEMAND_SCRAPE=true \
    -e AUTO_DISCOVER=true \
    -e WHISPARR_URL=http://host.containers.internal:3036 \
    --secret whisparr-api-key,type=env,target=WHISPARR_API_KEY \
    -e WHISPARR_ROOT_FOLDER=/media/adult \
    -e WHISPARR_QUALITY_PROFILE_ID=1 \
    -e DISCOVERY_INTERVAL_SECONDS=300 \
    -e SEARCH_ON_ADD=false \
```

Whisparr must be able to call back to this bridge through its metadata URL. Every 300 seconds by default (range 30–86400), the bridge queues new supported codes and processes up to 20 pending entries. It skips existing movies even when unmonitored, checks the returned scene title and foreign ID, and adds exact matches as monitored. With `SEARCH_ON_ADD=false`, Whisparr can still grab future releases via RSS. Set it to `true` to request an immediate search, which may start downloads.

Pending jobs survive restarts. Failed additions retry with exponential backoff up to one day. Removing a successfully processed entry from Whisparr does not requeue it. Disabling discovery pauses polling. Re-enabling with the same SQLite database catches up from the saved cursor. Use a separate database when changing libraries. The bridge never changes Whisparr profiles or root folders.

## Matching and storage

- Codes contain 2–5 letters and 3–5 digits. The bridge normalizes case and separators while preserving leading zeroes.
- The bridge checks the first 200 results from `GET /api/metadata` for an exact normalized match. Hybrid mode forwards unresolved misses after optional scraping. Amane errors and ambiguous records do not trigger a native search. Searches with more than 200 candidates fail closed. Ambiguous matches, missing studios, invalid release dates, and upstream failures return HTTP 502. Dates must use `YYYY-MM-DD`.
- Scene IDs are stable local UUIDs. Keep the SQLite database so detail requests can resolve IDs back to codes. If Amane returns no matching row during a detail refresh, the bridge uses the cached record.
- Amane records still omit artwork and performer data. Native responses retain their original metadata. Discovery only imports newly created Amane records.

## Tests

Run `bun test` for normalization, ID stability, date validation, authenticated lookup, exact filtering, detail refresh, task handling, discovery, metadata routing, credential isolation and change merging against simulated HTTP services.

[lab.ts](lab.ts) is a separate integration harness for disposable environments. It modifies Whisparr settings and writes synthetic media under `/data`. Never point it at a production instance. The application image excludes the lab harness.

The original isolated test used Whisparr 3.6.5.1886 with simulated Amane and Torznab endpoints. Whisparr rejected an unrelated code and a 720p downgrade, selected the matching 2160p release through RSS, and replaced the 1080p library file. The imported file and the simulated download shared an inode. TorrentBlackhole used `readOnly=true` and `removeCompletedDownloads=false`. This test did not exercise live trackers, qBittorrent, or long-term seeding.

See the [Whisparr metadata client](https://github.com/Whisparr/Whisparr-Eros/blob/eros-develop/src/NzbDrone.Core/MetadataSource/SkyHook/SkyHookProxy.cs) and the [Amane API documentation](https://github.com/sqzw-x/amane/blob/main/docs/dev/api.md).
