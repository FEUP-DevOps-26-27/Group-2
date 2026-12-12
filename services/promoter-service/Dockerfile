# Build with the repo root as context: docker build -f services/promoter-service/Dockerfile .
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/auth/package.json packages/auth/
COPY services/promoter-service/package.json services/promoter-service/
RUN npm ci --workspace=@group2/promoter-service --include-workspace-root

FROM deps AS build
COPY packages/auth packages/auth
COPY services/promoter-service services/promoter-service
RUN npm exec -w @group2/promoter-service -- prisma generate --schema prisma/schema.prisma
RUN npm run build -w @group2/auth && npm run build -w @group2/promoter-service

FROM build AS migrate
WORKDIR /app/services/promoter-service
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:24-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/auth/package.json packages/auth/
COPY services/promoter-service/package.json services/promoter-service/package.json
RUN npm ci --omit=dev --workspace=@group2/promoter-service

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/services/promoter-service ./services/promoter-service
COPY --from=build /app/packages/auth/package.json packages/auth/package.json
COPY --from=build /app/packages/auth/dist packages/auth/dist
COPY --from=build /app/services/promoter-service/dist ./services/promoter-service/dist
WORKDIR /app/services/promoter-service
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3001)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","dist/main/api.js"]
