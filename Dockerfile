# The backend only. The extension is not needed at run time, except its shared logic file.
FROM node:22-alpine
WORKDIR /app
COPY server/index.js server/index.js
COPY extension/lib/core.js extension/lib/core.js
RUN mkdir /data && chown node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 USERS_FILE=/data/users.db TRUST_PROXY=1
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "server/index.js"]
