# The container that one project's agents share.
# Keep CLAUDE_CODE_VERSION equal to "claudeCodeVersion" in the pinned
# @anthropic-ai/claude-agent-sdk package.
FROM node:24-bookworm

ARG CLAUDE_CODE_VERSION=2.1.358

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl git jq less procps \
    python3 python3-pip python3-venv ripgrep sudo tini \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" pnpm \
  && claude --version

# Claude Code refuses full-permission mode for root, so agents run as "node".
RUN echo 'node ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/node \
  && chmod 0440 /etc/sudoers.d/node \
  && mkdir -p /workspace/claude /workspace/repo /workspace/agents \
  && chown -R node:node /workspace

# Code, working copies, and Claude's session files all live on this volume.
VOLUME /workspace

ENV CLAUDE_CONFIG_DIR=/workspace/claude \
    DISABLE_AUTOUPDATER=1

USER node
WORKDIR /workspace

# tini cleans up finished child processes. Agents are started with docker exec.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sleep", "infinity"]
