FROM node:26.14.0-trixie-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY auth.mjs computer.mjs companion.mjs connections.mjs workspace.mjs server.mjs ./
COPY public ./public
USER node
ENV BOTDECK_BIND=0.0.0.0
CMD ["node","server.mjs"]
