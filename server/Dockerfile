FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY lw-core.js index.js ./
ENV PORT=8788 HEALTH_PORT=8789
EXPOSE 8788 8789
CMD ["node", "index.js"]
