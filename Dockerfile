FROM node:22-alpine
WORKDIR /app
COPY server.mjs ./
COPY public ./public
COPY brand/prosa/assets ./brand/prosa/assets
ENV PORT=8090
EXPOSE 8090
USER node
CMD ["node", "server.mjs"]
