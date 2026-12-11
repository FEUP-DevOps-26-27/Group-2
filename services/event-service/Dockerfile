# Build with the repo root as context: docker build -f services/event-service/Dockerfile .
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/auth/package.json packages/auth/
COPY mocks/package.json mocks/
COPY services/event-service/package.json services/event-service/
RUN npm ci --workspace=@group2/event-service --include-workspace-root

FROM deps AS build
COPY packages/contracts packages/contracts
COPY packages/auth packages/auth
COPY services/event-service services/event-service
RUN npm run build -w @group2/contracts && npm run build -w @group2/auth && npm run build -w @group2/event-service

# One-off migration job (compose service `event-migrate`): needs the Prisma CLI (dev dependency).
FROM build AS migrate
WORKDIR /app/services/event-service
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:24-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/auth/package.json packages/auth/
COPY mocks/package.json mocks/
COPY services/event-service/package.json services/event-service/
RUN npm ci --omit=dev --workspace=@group2/event-service

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/packages/auth/package.json packages/auth/package.json
COPY --from=build /app/packages/auth/dist packages/auth/dist
COPY --from=build /app/services/event-service/package.json services/event-service/package.json
COPY --from=build /app/services/event-service/dist services/event-service/dist
WORKDIR /app/services/event-service
USER node
# 3003 is the internal listener (service-to-service): never publish it on a host or behind the gateway.
EXPOSE 3002 3003
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3002)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The worker uses the same image: compose overrides the command with `node --import ./dist/main/telemetry.js dist/main/worker.js`.
CMD ["node", "--import", "./dist/main/telemetry.js", "dist/main/api.js"]
