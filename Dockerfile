# Scout — Agentware T4 Browser Agent
# Node 22 + Playwright Chromium. Runs the $0 fixture demo by default.
# No secrets, no keys, no network beyond localhost at run time.
FROM node:22-bookworm-slim

WORKDIR /app

# Dependencies first (better layer caching).
COPY package.json package-lock.json ./
RUN npm ci

# App code, then Chromium + its system dependencies.
COPY . .
RUN npx playwright install --with-deps chromium

# Monitor status page (binds 127.0.0.1 inside the container).
EXPOSE 7777

CMD ["npm", "run", "demo"]
