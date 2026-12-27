FROM node:24-bookworm-slim AS web
WORKDIR /apps/web
COPY apps/web/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit
COPY apps/web/index.html apps/web/tsconfig.json ./
COPY apps/web/src src
RUN npm run build

FROM maven:3.9-eclipse-temurin-21 AS api
WORKDIR /apps/api
COPY apps/api/pom.xml ./
COPY apps/api/src src
COPY --from=web /apps/web/dist ../web/dist
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:21-jre
COPY --from=api /apps/api/target/studio.jar /studio.jar
COPY deploy/launch.sh /launch.sh
USER 10001:10001
ENTRYPOINT ["/bin/bash", "/launch.sh"]
