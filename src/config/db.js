const { log } = require("../services/log");
const mongoose = require("mongoose");
async function connectToDB() {
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    log.info("MongoDB connected");
  } catch (error) {
    log.error({ type: error.name }, "MongoDB connection failed");
    throw error;
  }
}
module.exports = connectToDB;
