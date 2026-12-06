# Build with the repo root as context:
#   docker build -f services/promoter-service/Dockerfile .
ARG NODE_IMAGE=node:24-alpine

# ---- all deps (for building) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY services/promoter-service/package.json services/promoter-service/package.json
# If there is no lockfile, `npm ci` fails: use `npm install` instead.
RUN npm ci --workspace=@group2/promoter-service --include-workspace-root

# ---- build ----
FROM deps AS build
COPY services/promoter-service services/promoter-service
# ---- build ----
FROM deps AS build
COPY services/promoter-service services/promoter-service
RUN npm exec -w @group2/promoter-service -- prisma generate --schema prisma/schema.prisma
RUN npm run build -w @group2/promoter-service

# ---- production deps only ----
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY services/promoter-service/package.json services/promoter-service/package.json
RUN npm ci --omit=dev --workspace=@group2/promoter-service

# ---- runtime ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Hoisted deps live in the root node_modules; copy the whole workspace dir from
# prod-deps too, so a workspace-local node_modules is picked up if present.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/services/promoter-service ./services/promoter-service
COPY --from=build /app/services/promoter-service/dist ./services/promoter-service/dist
#COPY --from=build /app/services/promoter-service/node_modules/.prisma ./services/promoter-service/node_modules/.prisma
COPY --from=build /app/services/promoter-service/prisma ./services/promoter-service/prisma
WORKDIR /app/services/promoter-service
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3001)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","dist/main/api.js"]
