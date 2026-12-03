# Container image for registry builds (Glama builds and runs the server in a
# sandbox to introspect its tools). The server speaks MCP over stdio.
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY bin ./bin
COPY src ./src
COPY data ./data

# No ports: stdio transport.
ENTRYPOINT ["node", "bin/aicostdesk-mcp.js"]
