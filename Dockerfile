FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8090

# Run as unprivileged user for safer cloud hosting.
USER node

EXPOSE 8090
CMD ["node", "src/server.js"]
