FROM node:22-trixie-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates unzip xz-utils fonts-noto-core fonts-dejavu-core \
    libfontconfig1 libfreetype6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run install:tools && npm run build && npm prune --omit=dev

FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/app/data \
    TYPST_BIN=/app/.tools/typst WORDCRAFT_BIN=/app/.tools/wordcraft-cli
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/.tools ./.tools
COPY package.json ./
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "dist/src/index.js"]
