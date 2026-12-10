FROM node:22-alpine AS build

WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ ./

ARG VITE_API_BASE_URL=/api
ARG VITE_AI_API_BASE_URL=/api
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
ENV VITE_AI_API_BASE_URL=${VITE_AI_API_BASE_URL}

RUN npm run build

FROM nginx:stable-alpine

COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY deploy/nginx/bootstrap.conf.template /etc/nginx/visa-bootstrap.conf.template
COPY deploy/nginx/production.conf.template /etc/nginx/visa-production.conf.template
COPY deploy/nginx/select-config.sh /docker-entrypoint.d/10-select-nginx-config.sh
RUN chmod +x /docker-entrypoint.d/10-select-nginx-config.sh

EXPOSE 80 443 8081
