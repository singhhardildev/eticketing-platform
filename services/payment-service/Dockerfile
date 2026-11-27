# syntax=docker/dockerfile:1.7
# Build context: repository root (pnpm workspace).
FROM node:24-alpine AS build
RUN npm install -g pnpm@12.11.2
WORKDIR /repo
# Dependency layer keyed on the lockfile alone: source edits are a full cache hit.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY package.json ./
COPY services/payment-service/ services/payment-service/
RUN pnpm install --frozen-lockfile --offline --ignore-scripts --filter @eticketing/payment-service
RUN pnpm --filter @eticketing/payment-service run build

# Runtime: the esbuild bundle, SQL migrations and Swagger UI assets. No TypeScript source, no node_modules.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/payment-service/dist ./dist
COPY --from=build /repo/services/payment-service/dist/static ./static
COPY --from=build /repo/services/payment-service/drizzle ./drizzle
USER node
EXPOSE 8080
CMD ["node", "--enable-source-maps", "dist/main.js"]
