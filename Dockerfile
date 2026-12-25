# The backend only. The extension is not needed at run time, except its shared logic file.
FROM node:22-alpine
WORKDIR /app
COPY server/index.js server/index.js
COPY extension/lib/core.js extension/lib/core.js
ENV HOST=0.0.0.0 PORT=8787 USERS_FILE=/data/users.db
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/health || exit 1
# Hosts mount the volume as root. So: hand it to the unprivileged user, then run as that user.
CMD ["sh", "-c", "chown -R node /data && exec su node -s /bin/sh -c 'exec node server/index.js'"]
