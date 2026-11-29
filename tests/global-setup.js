const { execSync } = require("node:child_process");

module.exports = () => {
  execSync("npx prisma migrate deploy", {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: require("./test-db") },
  });
};
