# Built from the repository root, as the other services are:
#   docker build -t mpeg-v-hooks -f apps/hooks/Dockerfile .
FROM denoland/deno:alpine-2.7.7

WORKDIR /app/apps/hooks
COPY apps/hooks ./
RUN deno cache main.ts

EXPOSE 3000

CMD ["run","--allow-env","--allow-net","main.ts"]
