FROM node:24-bookworm-slim AS web
WORKDIR /packages/compose-core
COPY packages/compose-core/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --omit=dev --no-audit
WORKDIR /apps/web
COPY apps/web/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit
COPY apps/web/index.html apps/web/tsconfig.json ./
COPY packages/compose-core/src /packages/compose-core/src
COPY docs/examples/ /docs/examples/
COPY apps/web/src src
# The full verification entry point already ran this lockfile's tsc.
ARG STUDIO_WEB_CHECKED=false
RUN if [ "$STUDIO_WEB_CHECKED" = true ]; then npm run bundle; else npm run build; fi

FROM maven:3.9-eclipse-temurin-21 AS api
WORKDIR /apps/api
COPY apps/api/pom.xml ./
COPY apps/api/src src
COPY --from=web /apps/web/dist ../web/dist
RUN --mount=type=cache,target=/root/.m2/repository,sharing=locked mvn -B -ntp package

FROM eclipse-temurin:21-jre
COPY --from=web /usr/local/bin/node /usr/local/bin/node
COPY --from=web /packages/compose-core /packages/compose-core
COPY --from=api /apps/api/target/studio.jar /studio.jar
COPY deploy/launch.sh /launch.sh
USER 10001:10001
ENTRYPOINT ["/bin/bash", "/launch.sh"]
