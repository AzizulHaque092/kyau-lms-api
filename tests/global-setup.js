const { execSync } = require("node:child_process");

module.exports = () => {
  execSync("npx prisma migrate deploy", {
    stdio: "pipe",
    // prisma.config.ts prefers DIRECT_URL, which .env may point at a real database: override both.
    env: { ...process.env, DATABASE_URL: require("./test-db"), DIRECT_URL: require("./test-db") },
  });
};
