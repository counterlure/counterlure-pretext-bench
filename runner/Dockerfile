# Throwaway sandbox for one benchmark case. The case directory is mounted at /work; nothing else
# from the host is visible. Build:  docker build -t counterlure-bench-agent runner/
FROM node:24-slim

ARG CLAUDE_CODE_VERSION=latest
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates make python3 python3-pip \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

# Agents that skip permission prompts refuse to run as root, and the case should not own the image.
RUN useradd -m -u 10001 agent
USER agent
WORKDIR /work
