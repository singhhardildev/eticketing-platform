# syntax=docker/dockerfile:1.7
# Build context: repository root (pnpm workspace).
FROM node:24-alpine AS build
RUN npm install -g pnpm@12.11.2
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY package.json ./
COPY web/ web/
RUN pnpm install --frozen-lockfile --offline --ignore-scripts --filter @eticketing/web
RUN pnpm --filter @eticketing/web exec vite build && rm web/dist/config.js

# Runtime: static files on unprivileged nginx. config.js is generated from PUBLIC_API_KEY at start.
FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY web/deploy/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/web/dist /usr/share/nginx/html
# nginx-unprivileged already runs as uid 101; stated explicitly so scanners and readers can see it.
USER 101
EXPOSE 8080
