FROM node:22-bookworm

ARG TZ
ENV TZ="$TZ"

ARG CLAUDE_CODE_VERSION=2.1.332

RUN apt-get update && apt-get install -y --no-install-recommends \
   aggregate \
   bubblewrap \
   dnsutils \
   gh \
   git \
   iproute2 \
   ipset \
   iptables \
   jq \
   less \
   nano \
   procps \
   socat \
   sudo \
   && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

RUN mkdir -p /usr/local/share/npm-global /commandhistory /workspace /home/node/.claude \
   && touch /commandhistory/.bash_history \
   && chown -R node:node /usr/local/share/npm-global /commandhistory /workspace /home/node/.claude

RUN mkdir -p /etc/claude-code \
   && printf '%s\n' '{' \
      '   "sandbox": { "enableWeakerNestedSandbox": true },' \
      '   "permissions": { "disableBypassPermissionsMode": "disable" }' \
      '}' > /etc/claude-code/managed-settings.json

ENV DEVCONTAINER=true
ENV EDITOR=nano
ENV NPM_CONFIG_PREFIX=/usr/local/share/npm-global
ENV PATH=$PATH:/usr/local/share/npm-global/bin

WORKDIR /workspace

USER node
RUN echo "export PROMPT_COMMAND='history -a' && export HISTFILE=/commandhistory/.bash_history" >> /home/node/.bashrc
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

COPY init-firewall.sh /usr/local/bin/
USER root
RUN chmod 0755 /usr/local/bin/init-firewall.sh \
   && echo "node ALL=(root) NOPASSWD: /usr/local/bin/init-firewall.sh" > /etc/sudoers.d/node-firewall \
   && chmod 0440 /etc/sudoers.d/node-firewall
USER node
