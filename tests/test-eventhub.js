/**
 * Event Hub Integration Test Script
 * Tests the Event Hub consumer functionality
 */

const EnterpriseEventHubConsumer = require("../src/consumers/eventHubConsumer");
const winston = require("winston");

// Load configuration
let config;
try {
  config = require("../config/config.js");
} catch (error) {
  console.error(
    "Config file not found. Please ensure config.js exists and is properly configured."
  );
  process.exit(1);
}

// Configure test logger
const logger = winston.createLogger({
  level: "debug",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.colorize(),
    winston.format.simple()
  ),
  transports: [new winston.transports.Console()],
});

async function testEventHubConnection() {
  console.log("🧪 Testing Event Hub Connection...\n");

  try {
    // Create Event Hub consumer
    const consumer = new EnterpriseEventHubConsumer(config, logger);

    // Set up event handlers for testing
    consumer.on("ready", () => {
      console.log("✅ Event Hub Consumer is ready and connected!");
    });

    consumer.on("telemetryReceived", (telemetryData) => {
      console.log("📨 Received telemetry:", {
        deviceId: telemetryData.deviceId,
        messageType: telemetryData.messageType,
        timestamp: telemetryData.timestamp,
        partitionId: telemetryData.partitionId,
      });
    });

    consumer.on("processingError", (errorData) => {
      console.error("❌ Processing error:", errorData.error.message);
    });

    consumer.on("healthCheck", (health) => {
      if (health.status === "healthy") {
        console.log("💚 Health check passed:", {
          totalMessages: health.statistics?.totalMessages || 0,
          successRate:
            health.statistics?.successRate?.toFixed(2) + "%" || "N/A",
          uptime: Math.round((health.uptime || 0) / 1000) + "s",
        });
      } else {
        console.log("⚠️ Health check issues:", health);
      }
    });

    consumer.on("fatalError", (errorData) => {
      console.error("💀 Fatal error:", errorData.error.message);
      process.exit(1);
    });

    // Start the consumer
    console.log("🚀 Starting Event Hub Consumer...");
    await consumer.start();

    // Keep running for 2 minutes to test
    console.log(
      "⏱️ Testing for 2 minutes. Send some telemetry from your device...\n"
    );

    setTimeout(() => {
      console.log("\n📊 Test Results:");
      const stats = consumer.getStatistics();
      console.log("- Total Messages Processed:", stats.totalMessages);
      console.log("- Successful Messages:", stats.successfulMessages);
      console.log("- Failed Messages:", stats.failedMessages);
      console.log(
        "- Success Rate:",
        stats.totalMessages > 0
          ? ((stats.successfulMessages / stats.totalMessages) * 100).toFixed(
              2
            ) + "%"
          : "N/A"
      );
      console.log("- Circuit Breaker State:", stats.circuitBreaker.state);
      console.log("- Reconnect Attempts:", stats.reconnectAttempts);

      console.log("\n✅ Test completed successfully!");
      consumer.shutdown();
    }, 120000); // 2 minutes
  } catch (error) {
    console.error("❌ Test failed:", error.message);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on("SIGINT", () => {
  console.log("\n🛑 Test interrupted by user");
  process.exit(0);
});

// Run the test
testEventHubConnection().catch((error) => {
  console.error("❌ Unexpected error:", error);
  process.exit(1);
});
