FROM node:22-alpine
WORKDIR /app
COPY server.mjs auth.mjs login.html ./
COPY public ./public
COPY brand/prosa/assets ./brand/prosa/assets
ENV PORT=8090 DATA_DIR=/data
RUN mkdir -p /data && chown node /data
EXPOSE 8090
USER node
CMD ["node", "server.mjs"]
