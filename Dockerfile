# syntax=docker/dockerfile:1
# punta&clicca: private web arcade for classic point-and-click adventures.
# Stage 1 compiles ScummVM to WebAssembly (the output is architecture-independent, so it always
# runs natively on the build host); stage 2 is a tiny zero-dependency Node server.
ARG EMSDK_VERSION=4.0.10

# emsdk publishes separate tags for amd64 and arm64.
FROM --platform=linux/amd64 emscripten/emsdk:${EMSDK_VERSION} AS emsdk-amd64
FROM --platform=linux/arm64 emscripten/emsdk:${EMSDK_VERSION}-arm64 AS emsdk-arm64

FROM emsdk-${BUILDARCH} AS engine
ARG SCUMMVM_REF=v2026.4.0
ARG ENGINES=scumm,scumm_7_8,sky,queen,lure,drascula,sword1,sword2,agos,agos2,sci,agi,kyra,tinsel,toon,touche,gob,saga,neverhood,dreamweb,ags,cine,cruise,tsage,sherlock,teenagent,draci,tucker,mohawk,myst,mystme,sword25
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends pkg-config brotli autoconf automake libtool >/dev/null \
 && rm -rf /var/lib/apt/lists/*
RUN git clone -q --depth 1 --branch "${SCUMMVM_REF}" https://github.com/scummvm/scummvm.git /build/scummvm
COPY engine/ /build/patches/
RUN ENGINES="${ENGINES}" SRC=/build/scummvm OUT=/out bash /build/patches/build.sh

FROM node:22-alpine
RUN apk add --no-cache su-exec 7zip libarchive-tools
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data ENGINE_DIR=/app/engine PUID=1000 PGID=1000
WORKDIR /app
COPY --from=engine /out/ /app/engine/
COPY docker-entrypoint.sh /usr/local/bin/
COPY app/ /app/
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/login >/dev/null || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
