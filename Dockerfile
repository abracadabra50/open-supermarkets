FROM node:24-slim

WORKDIR /app

# Keep the API on loopback; use host networking or a proxy sharing this network namespace (docs/API.md#docker).
ENV GROC_API_HOST=127.0.0.1
ENV GROC_API_PORT=7876

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

EXPOSE 7876
CMD ["npm", "run", "api"]
