FROM denoland/deno:2.7.7

WORKDIR /app
COPY apps/mpeg-v ./apps/mpeg-v 
COPY apps/bot ./apps/bot
# Shared, runtime-neutral modules: settings, stats and stream helpers.
COPY apps/web/utils/core ./apps/web/utils/core

EXPOSE 3000
WORKDIR /app/apps/bot
CMD ["run","--allow-sys","--allow-net","--allow-read","--allow-write","--allow-env","--allow-ffi","main.ts"]
