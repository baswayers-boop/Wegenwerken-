# Wegenwerken Interface – geen dependencies, geen build-stap.
FROM node:22-alpine
ENV NODE_ENV=production DATA_FILE=/data/db.json PORT=3000
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts
# Niet als root draaien; /data is het enige schrijfbare pad (mount hier een volume).
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server.js"]
