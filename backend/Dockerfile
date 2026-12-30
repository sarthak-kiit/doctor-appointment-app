FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
# Certificate authority that DocumentDB's TLS certificate is signed by
RUN wget -q -O /app/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
COPY src ./src
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
