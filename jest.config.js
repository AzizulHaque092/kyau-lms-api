module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  transform: { "^.+\\.(t|j)s$": "@swc/jest" },
  // The generated Prisma client imports "./x.js" for files that are .ts
  moduleNameMapper: { "^(\\.{1,2}/.*)\\.js$": "$1" },
  setupFiles: ["<rootDir>/tests/env.ts"],
  globalSetup: "<rootDir>/tests/global-setup.js",
};
