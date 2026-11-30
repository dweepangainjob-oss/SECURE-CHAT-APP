# 🟢 Base image
FROM node:18-alpine

# 📦 Install dumb-init for proper signal handling
RUN apk add --no-cache dumb-init

# 📁 Set working directory
WORKDIR /app

# 👤 Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nextjs -u 1001

# 📦 Copy package files
COPY package*.json ./

# 📦 Install dependencies
RUN npm ci --only=production && npm cache clean --force

# 📂 Copy application code
COPY --chown=nextjs:nodejs . .

# 🔐 Copy keys
COPY --chown=nextjs:nodejs keys/ ./keys/

# 🗄 Create logs directory
RUN mkdir -p logs && chown -R nextjs:nodejs logs

# 👤 Switch to non-root user
USER nextjs

# 🌍 Expose backend port
EXPOSE 3000

# 🏥 Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/metrics || exit 1

# 🏁 Start the server with dumb-init
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]