FROM docker.io/oven/bun:1@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8

WORKDIR /app
COPY adapter.ts automation.ts scene.ts metadata.ts ./
RUN mkdir -p /data && chown bun:bun /data

ENV HOST=0.0.0.0 PORT=8080 DB_PATH=/data/bridge.sqlite
EXPOSE 8080
USER bun
CMD ["bun", "adapter.ts"]
