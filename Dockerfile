FROM node:22-alpine

ENV NODE_ENV=production \
    BREEZELOAD_HOME=/data \
    BREEZELOAD_DOWNLOAD_DIR=/downloads \
    BREEZELOAD_HOST=0.0.0.0 \
    BREEZELOAD_PORT=8787

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public
COPY sdk ./sdk
COPY bin ./bin
COPY README.md LICENSE ./

RUN mkdir -p /data /downloads && chown -R node:node /data /downloads /app

USER node

EXPOSE 8787
VOLUME ["/data", "/downloads"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.BREEZELOAD_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "bin/breezeload.js"]
CMD ["serve"]
