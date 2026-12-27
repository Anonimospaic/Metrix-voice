FROM node:22-alpine
WORKDIR /app
COPY server.js ./
COPY Package.json ./package.json
COPY INDEX.HTML ./index.html
RUN npm install --omit=dev
CMD ["node", "server.js"]
