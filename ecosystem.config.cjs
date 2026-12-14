/**
 * PM2 ecosystem config (CommonJS)
 * Start:
 *   pm2 start ecosystem.config.cjs
 */
const path = require("node:path");

module.exports = {
  apps: [
    {
      name: "bms-backend",
      cwd: path.join(__dirname, "apps", "backend"),
      script: "./src/index.js",
      node_args: "--openssl-legacy-provider",
      watch: false,
      env: {
        NODE_ENV: "production"
      }
    },
    {
      name: "bms-frontend",
      cwd: path.join(__dirname, "apps", "frontend"),
      script: "./server/server.js",
      env: {
        NODE_ENV: "production"
      }
    }
  ]
};
