# Ava's image: builds the interface (Vite), then a runtime image with only the dependencies needed.
# Build context: the root of the repository (deploy/deploy.sh sends only the files needed). Published for each version on
# ghcr.io/harkham/ava (.github/workflows/release.yml), for docker-compose.yml. No BuildKit-only syntax: a server without
# buildx must still be able to build it.
FROM node:24-alpine AS build
# First, so that every step carries it: deploy/deploy.sh finds this stage by its label to remove it.
LABEL ava.stage=build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY languages languages
COPY web web
ARG AVA_COMMIT
RUN AVA_COMMIT="$AVA_COMMIT" npm run build

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Node 24 runs TypeScript directly: no compilation, the code served is that of the repository.
COPY src src
COPY harnesses harnesses
COPY agents agents
COPY languages languages
COPY --from=build /src/web/dist web/dist
# A Docker volume takes the owner of the folder it covers. On Kubernetes, the Deployment sets the same variables.
RUN mkdir -p /data/home && chown -R node:node /data
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data HOME=/data/home
USER node
EXPOSE 8080
# HOME is on the volume (npx cache for the MCP servers started by Ava): make sure it exists.
CMD ["sh", "-c", "mkdir -p \"$HOME\" && exec node --disable-warning=ExperimentalWarning src/server.ts"]
