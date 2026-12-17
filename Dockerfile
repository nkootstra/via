# syntax=docker/dockerfile:1

# Runs on the build machine's platform and cross-compiles via for the image's,
# so a multi-platform build needs no emulation.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS build
ARG TARGETARCH
# The release workflow passes the version it tags; `via --version` prints it.
ARG VERSION=0.0.0
WORKDIR /src
# The manifests and lockfile alone first, so a source change reuses the installed dependencies.
COPY --parents package.json bun.lock apps/*/package.json packages/*/package.json npm/package.json ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN bun npm/set-version.ts "$VERSION"
# The admin UI, which the binary embeds from apps/web/dist.
RUN bun run --cwd apps/web build
# Baseline x64 runs on CPUs without AVX2 too, as some servers have.
RUN target=$([ "$TARGETARCH" = arm64 ] && echo linux-arm64 || echo linux-x64-baseline) \
 && bun build apps/cli/src/index.ts --compile --minify --bytecode --format=esm --target=bun-$target --outfile /out/via \
 && mkdir /out/data

# glibc and ca-certificates, no shell, and a non-root user.
FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
COPY --from=build /out/via /usr/local/bin/via
COPY --from=build --chown=65532:65532 /out/data /data
# Accounts, keys, config.yaml and cooldowns: mount a volume here to keep them.
ENV VIA_HOME=/data
VOLUME /data
EXPOSE 8317
ENTRYPOINT ["via"]
CMD ["serve", "--host", "0.0.0.0"]
