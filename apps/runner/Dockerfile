# Termi runner image (build context: apps/runner)
#
# Contains Claude Code and Codex as their makers publish them. Termi doesn't
# publish this image: whoever runs Termi builds it, under their own agreement
# with Anthropic and OpenAI (see README, "Claude Code and Codex").

FROM node:24-bookworm-slim AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

# nftables: network rules. tini: collects what ended programs leave behind.
# util-linux (setpriv) is part of the base.
RUN apt-get update && apt-get install -y --no-install-recommends nftables tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=latest
ARG CODEX_VERSION=latest
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} @openai/codex@${CODEX_VERSION} \
 && npm cache clean --force && claude --version && codex --version

COPY etc/claude-managed-settings.json /etc/claude-code/managed-settings.json
COPY etc/codex-config.toml /etc/codex/config.toml
COPY etc/codex-requirements.toml /etc/codex/requirements.toml
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules

VOLUME /data
EXPOSE 22082

# Starts as root to give each person their own Linux user and to set the
# network rules; the programs themselves never run as root.
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/index.js"]
