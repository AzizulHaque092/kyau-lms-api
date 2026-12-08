process.env.NODE_ENV = "test";
process.env.DATABASE_URL = require("./test-db");
process.env.JWT_ACCESS_SECRET = "test-access-secret-test-access-secret";
process.env.CSRF_SECRET = "test-csrf-secret-test-csrf-secret-00";
process.env.APP_URL = "http://localhost:3000";
