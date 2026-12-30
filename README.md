# Amane Bridge

Amane Bridge lets an unmodified Whisparr v3 instance look up scenes by JAV code in an existing Amane library. The bridge uses the normalized code as both the scene title and code. Whisparr handles release matching, quality upgrades, and imports.

**Use a dedicated Whisparr instance.** The metadata URL applies to the entire instance. This proof of concept only implements a subset of the metadata API and does not forward requests to the official service.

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
| `AMANE_URL` | Required | Required |
| `AMANE_TOKEN` | Required | Required |
| `HOST` | `127.0.0.1` | `0.0.0.0` |
| `PORT` | `8080` | `8080` |
| `DB_PATH` | `bridge.sqlite` | `/data/bridge.sqlite` |

## Matching and storage

- Codes contain 2–5 letters and 3–5 digits. The bridge normalizes case and separators while preserving leading zeroes.
- The bridge checks the first 200 results from `GET /api/metadata` for an exact normalized match. No match returns an empty list. Ambiguous matches, missing studios, invalid release dates, and upstream failures return HTTP 502. Dates must use `YYYY-MM-DD`.
- Scene IDs are stable local UUIDs. Keep the SQLite database so detail requests can resolve IDs back to codes. If Amane returns no matching row during a detail refresh, the bridge uses the cached record.
- Change tracking reflects local lookups only. The bridge does not poll Amane, initiate scraping, synchronize an entire library, or provide artwork and performer records.

## Tests

Run `bun test` for normalization, ID stability, date validation, authenticated lookup, exact filtering, and detail refresh.

[lab.ts](lab.ts) is a separate integration harness for disposable environments. It modifies Whisparr settings and writes synthetic media under `/data`. Never point it at a production instance. The application image contains only the adapter.

The original isolated test used Whisparr 3.6.5.1886 with simulated Amane and Torznab endpoints. Whisparr rejected an unrelated code and a 720p downgrade, selected the matching 2160p release through RSS, and replaced the 1080p library file. The imported file and the simulated download shared an inode. TorrentBlackhole used `readOnly=true` and `removeCompletedDownloads=false`. This test did not exercise live trackers, qBittorrent, or long-term seeding.

See the [Whisparr metadata client](https://github.com/Whisparr/Whisparr-Eros/blob/eros-develop/src/NzbDrone.Core/MetadataSource/SkyHook/SkyHookProxy.cs) and the [Amane API documentation](https://github.com/sqzw-x/amane/blob/main/docs/dev/api.md).
