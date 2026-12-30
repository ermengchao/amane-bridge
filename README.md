# Amane → Whisparr v3 番号适配 PoC

在 macOS arm64 + OrbStack 上，未修改的 Hotio Whisparr 3.6.5.1886 通过了搜索、匹配、RSS 洗版与硬链接测试。两个容器镜像均在 compose.yaml 中锁定摘要。适配器只依赖 Bun 内置模块。

## 重跑隔离测试

在本目录执行。第一次拉取镜像需要联网，运行时 Compose 使用内部网络，无宿主机端口，无真实媒体库挂载。测试会启动临时 Whisparr，使用独立卷和一次性配置。请保持测试项目名独立。最后一条命令会删除该测试项目的容器和测试卷，再次运行前需要清空该卷。

```fish
bun test
docker compose -p amane_poc_41db up --exit-code-from bridge --attach bridge -t 1
docker compose -p amane_poc_41db down -v -t 1
```

这台 Mac 的 docker 在 ~/.orbstack/bin 下，若当前 shell 找不到命令，可先运行 `set -gx PATH $HOME/.orbstack/bin $PATH`。测试通常需要约一分钟，包含 TorrentBlackhole 的 30 秒文件稳定期。以 PASS 和退出码 0 为准。若中途失败，可先查看 `docker compose -p amane_poc_41db logs bridge`。

## 验证结果

- Bun 单元测试 3 项通过。覆盖番号规范化、稳定 ID、日期校验、Bearer、精确匹配和详情读取。
- lab.ts 在断网环境提供模拟 Amane API 和模拟 Torznab 索引器。真实 Whisparr 查询 scene/search，添加 TEST-123，并用本地 UUID 读取详情。Title 与 Code 均为标准番号。开启 Search Title Only，关闭 Search Studio Date。
- 库内扫描实际识别 WEBDL-1080p。交互式检索发出 TEST 123。模拟索引故意返回三条固定结果，包括不相关资源，以测试 Whisparr 自身的筛选。无法由此推断真实站点召回率。
- 以 API 触发一次 RssSync，无人工选择资源。原生 Any 配置开启升级，截止为 WEB 2160p。Whisparr 拒绝 TEST-124 的 2160p 和 TEST-123 的 720p，仅向 TorrentBlackhole 写出 TEST-123 的 2160p 测试 magnet。未连接任何下载网络。
- 测试脚本将合成黑色视频放入完成目录，触发 RefreshMonitoredDownloads。Whisparr 导入 2160p 并移除库内旧文件。实测输出 `PASS WEBDL-2160p inode 832257 832257 links 2`。复跑时 inode 会变化。两个夹具为本地合成的低帧率黑屏和静音轨，导入时用稀疏文件扩展体积。源文件和库路径位于同一卷。TorrentBlackhole 使用 readOnly=true 及 removeCompletedDownloads=false，测试中仅设置前者仍可能删除源文件。
- 未验证真实 Amane、Prowlarr、PT、qBittorrent、长期定时任务、旧种保留或非标准发布名。实验仅证明这条原版 Whisparr 处理链可行。

## 单独运行适配器

先在独立测试实例中使用，勿直接覆盖现有混合片库的全局元数据地址。compose.yaml 仅用于自动测试。以下命令供本机运行，AMANE_URL 使用真实服务根地址，令牌不会写入命令历史。

```fish
set -gx AMANE_URL http://127.0.0.1:8000
read -s -P 'Amane token > ' AMANE_TOKEN
set -gx AMANE_TOKEN
bun adapter.ts
```

默认监听 127.0.0.1:8080，SQLite 文件默认为 bridge.sqlite，可用 HOST、PORT、DB_PATH 调整。适配器本身没有访问控制，请只在可信私网使用。停止同机测试 Whisparr，在 config.xml 的 Config 下添加或替换唯一的 WhisparrMetadata 节点并重启。容器内需改为可达的适配器地址。

```xml
<WhisparrMetadata>http://127.0.0.1:8080/v4/{route}</WhisparrMetadata>
```

保留 {route}。选择 Scene 搜索，开启 Search Title Only。先用已在 Amane 中存在的标准番号验证。仅查询 GET /api/metadata?search=...&limit=200，精确匹配首批结果。要求片商及 YYYY-MM-DD 日期。无匹配返回空，歧义或元数据不完整返回 502。支持 2 至 5 位字母加 3 至 5 位数字，保留前导零。UUID 属于本地命名空间，不是真实 StashDB ID。需要保留 SQLite 以便从 ID 反查番号。详情在 Amane 无记录时保留缓存，changed 仅报告已查询到的本地变化，不主动轮询。未实现自动刮削、海报、演员、欧美上游透传或全量同步。

参考 [Whisparr 元数据客户端](https://github.com/Whisparr/Whisparr-Eros/blob/eros-develop/src/NzbDrone.Core/MetadataSource/SkyHook/SkyHookProxy.cs) 和 [Amane API](https://github.com/sqzw-x/amane/blob/main/docs/dev/api.md)。
