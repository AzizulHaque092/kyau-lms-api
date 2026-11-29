// Same server as development, separate database. Tests delete all users, so never point this at real data.
module.exports = "postgresql://lms:lms_dev_password@localhost:5434/kyau_lms_test";
