# Build with the repo root as context: docker build -f mocks/Dockerfile .
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/auth/package.json packages/auth/
COPY mocks/package.json mocks/
RUN npm ci --workspace=@group2/mocks --include-workspace-root

FROM deps AS build
COPY packages/auth packages/auth
COPY mocks mocks
RUN npm run build -w @group2/auth && npm run build -w @group2/mocks

FROM node:24-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/auth/package.json packages/auth/
COPY mocks/package.json mocks/
RUN npm ci --omit=dev --workspace=@group2/mocks

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/auth/package.json packages/auth/package.json
COPY --from=build /app/packages/auth/dist packages/auth/dist
COPY --from=build /app/mocks/package.json mocks/package.json
COPY --from=build /app/mocks/dist mocks/dist
WORKDIR /app/mocks
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||4000)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
