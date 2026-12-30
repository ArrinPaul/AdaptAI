# The backend only. The extension is not needed at run time, except its shared logic file.
FROM node:22-alpine
WORKDIR /app
COPY server/index.js server/index.js
COPY extension/lib/core.js extension/lib/core.js
USER node
ENV HOST=0.0.0.0 PORT=8787
EXPOSE 8787
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:$PORT/health" || exit 1
CMD ["node", "server/index.js"]
