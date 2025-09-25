/**
 * Enterprise Event Hub Consumer
 * Industrial-grade real-time telemetry processing with comprehensive error handling,
 * monitoring, and resilience patterns
 */

const { EventHubConsumerClient } = require("@azure/event-hubs");
const { DefaultAzureCredential } = require("@azure/identity");
const winston = require("winston");
const promClient = require("prom-client");
const EventEmitter = require("events");

// Prometheus metrics
const register = new promClient.Registry();
const messagesProcessedCounter = new promClient.Counter({
  name: "eventhub_messages_processed_total",
  help: "Total number of messages processed from Event Hub",
  labelNames: ["device_id", "message_type", "status"],
});

const processingDurationHistogram = new promClient.Histogram({
  name: "eventhub_message_processing_duration_seconds",
  help: "Time spent processing Event Hub messages",
  labelNames: ["device_id", "message_type", "partition_id"],
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
});

const connectionStatusGauge = new promClient.Gauge({
  name: "eventhub_connection_status",
  help: "Event Hub connection status (1 = connected, 0 = disconnected)",
  labelNames: ["partition_id"],
});

const backlogGauge = new promClient.Gauge({
  name: "eventhub_partition_backlog",
  help: "Number of unprocessed messages in partition",
  labelNames: ["partition_id"],
});

// Register metrics
register.registerMetric(messagesProcessedCounter);
register.registerMetric(processingDurationHistogram);
register.registerMetric(connectionStatusGauge);
register.registerMetric(backlogGauge);

class EnterpriseEventHubConsumer extends EventEmitter {
  constructor(config, logger) {
    super();
    this.config = config;
    this.logger = logger;
    this.client = null;
    this.subscriptions = new Map();
    this.isRunning = false;
    this.reconnectAttempts = 0;
    this.partitionOwnership = new Map();
    this.checkpointStore = new Map();
    this.messageBuffer = new Map();
    this.processingStats = {
      totalMessages: 0,
      successfulMessages: 0,
      failedMessages: 0,
      startTime: new Date(),
      lastMessageTime: null,
      partitionStats: new Map(),
    };

    // Circuit breaker pattern
    this.circuitBreaker = {
      state: "CLOSED", // CLOSED, OPEN, HALF_OPEN
      failureCount: 0,
      lastFailureTime: null,
      threshold: 5,
      timeout: 30000, // 30 seconds
    };

    // Rate limiting
    this.rateLimiter = {
      tokens: config.eventHub.maxBatchSize || 100,
      maxTokens: config.eventHub.maxBatchSize || 100,
      refillRate: 10, // tokens per second
      lastRefill: Date.now(),
    };

    // Graceful shutdown
    process.on("SIGINT", () => this.shutdown());
    process.on("SIGTERM", () => this.shutdown());
  }

  /**
   * Initialize and start the Event Hub consumer
   */
  async start() {
    try {
      this.logger.info("Starting Enterprise Event Hub Consumer...");

      // Initialize client with connection string or managed identity
      await this.initializeClient();

      // Start health monitoring
      this.startHealthMonitoring();

      // Start consuming from all partitions
      await this.startConsumption();

      this.isRunning = true;
      this.logger.info("Enterprise Event Hub Consumer started successfully");

      // Emit ready event
      this.emit("ready");
    } catch (error) {
      this.logger.error("Failed to start Event Hub consumer:", error);
      throw error;
    }
  }

  /**
   * Initialize Event Hub client with proper authentication
   */
  async initializeClient() {
    try {
      const { connectionString, hubName } = this.config.eventHub;

      if (
        connectionString &&
        connectionString !== "YOUR_EVENT_HUB_CONNECTION_STRING"
      ) {
        // Using connection string
        this.client = new EventHubConsumerClient(
          this.config.eventHub.consumerGroup || "$Default",
          connectionString,
          hubName
        );
        this.logger.info("Event Hub client initialized with connection string");
      } else {
        // Using managed identity (for production)
        const credential = new DefaultAzureCredential();
        const fullyQualifiedNamespace = this.extractNamespace(connectionString);

        this.client = new EventHubConsumerClient(
          this.config.eventHub.consumerGroup || "$Default",
          fullyQualifiedNamespace,
          hubName,
          credential
        );
        this.logger.info("Event Hub client initialized with managed identity");
      }

      // Get Event Hub properties
      const properties = await this.client.getEventHubProperties();
      this.logger.info(
        `Connected to Event Hub: ${properties.name}, Partitions: ${properties.partitionIds.length}`
      );
    } catch (error) {
      this.logger.error("Failed to initialize Event Hub client:", error);
      throw error;
    }
  }

  /**
   * Start consuming messages from all partitions
   */
  async startConsumption() {
    try {
      const options = {
        maxBatchSize: this.config.eventHub.maxBatchSize || 100,
        maxWaitTimeInSeconds: this.config.eventHub.maxWaitTimeInSeconds || 60,
        prefetchCount: this.config.eventHub.prefetchCount || 300,
        startPosition: { enqueuedOn: new Date(Date.now() - 5 * 60 * 1000) }, // Start from 5 minutes ago
      };

      // Subscribe to all partitions
      const subscription = this.client.subscribe(
        {
          processEvents: async (events, context) => {
            await this.processEventBatch(events, context);
          },
          processError: async (err, context) => {
            await this.handleError(err, context);
          },
        },
        options
      );

      this.subscriptions.set("main", subscription);
      this.logger.info(
        `Started consuming from Event Hub with options:`,
        options
      );
    } catch (error) {
      this.logger.error("Failed to start consumption:", error);
      throw error;
    }
  }

  /**
   * Process a batch of events with enterprise patterns
   */
  async processEventBatch(events, context) {
    const startTime = Date.now();
    const partitionId = context.partitionId;

    try {
      // Check circuit breaker
      if (this.circuitBreaker.state === "OPEN") {
        if (
          Date.now() - this.circuitBreaker.lastFailureTime >
          this.circuitBreaker.timeout
        ) {
          this.circuitBreaker.state = "HALF_OPEN";
          this.logger.info(
            `Circuit breaker transitioning to HALF_OPEN for partition ${partitionId}`
          );
        } else {
          this.logger.warn(
            `Circuit breaker OPEN, skipping batch for partition ${partitionId}`
          );
          return;
        }
      }

      // Apply rate limiting
      if (!this.checkRateLimit(events.length)) {
        this.logger.warn(
          `Rate limit exceeded, delaying processing for partition ${partitionId}`
        );
        await this.delay(1000);
        return;
      }

      if (events.length === 0) {
        connectionStatusGauge.set({ partition_id: partitionId }, 1);
        return;
      }

      this.logger.debug(
        `Processing ${events.length} events from partition ${partitionId}`
      );

      // Process events in parallel with controlled concurrency
      const processPromises = events.map((event) =>
        this.processSingleEvent(event, context)
      );
      const results = await Promise.allSettled(processPromises);

      // Analyze results
      let successCount = 0;
      let failureCount = 0;

      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          successCount++;
          messagesProcessedCounter.inc({
            device_id: result.value?.deviceId || "unknown",
            message_type: result.value?.messageType || "unknown",
            status: "success",
          });
        } else {
          failureCount++;
          this.logger.error(`Failed to process event ${index}:`, result.reason);
          messagesProcessedCounter.inc({
            device_id: "unknown",
            message_type: "unknown",
            status: "error",
          });
        }
      });

      // Update statistics
      this.updatePartitionStats(partitionId, successCount, failureCount);

      // Update connection status
      connectionStatusGauge.set({ partition_id: partitionId }, 1);

      // Circuit breaker logic
      if (failureCount > 0) {
        this.circuitBreaker.failureCount += failureCount;
        if (this.circuitBreaker.failureCount >= this.circuitBreaker.threshold) {
          this.circuitBreaker.state = "OPEN";
          this.circuitBreaker.lastFailureTime = Date.now();
          this.logger.error(
            `Circuit breaker OPEN for partition ${partitionId} due to ${this.circuitBreaker.failureCount} failures`
          );
        }
      } else if (this.circuitBreaker.state === "HALF_OPEN") {
        this.circuitBreaker.state = "CLOSED";
        this.circuitBreaker.failureCount = 0;
        this.logger.info(`Circuit breaker CLOSED for partition ${partitionId}`);
      }

      // Update checkpoint periodically (every 100 messages or 30 seconds)
      const shouldCheckpoint =
        successCount > 0 &&
        (this.processingStats.totalMessages % 100 === 0 ||
          Date.now() - (this.checkpointStore.get(partitionId) || 0) > 30000);

      if (shouldCheckpoint && events.length > 0) {
        try {
          await context.updateCheckpoint(events[events.length - 1]);
          this.checkpointStore.set(partitionId, Date.now());
          this.logger.debug(`Checkpoint updated for partition ${partitionId}`);
        } catch (checkpointError) {
          this.logger.error(
            `Failed to update checkpoint for partition ${partitionId}:`,
            checkpointError
          );
        }
      }

      // Record processing duration
      const duration = (Date.now() - startTime) / 1000;
      processingDurationHistogram.observe(
        {
          device_id: "batch",
          message_type: "batch",
          partition_id: partitionId,
        },
        duration
      );

      this.logger.debug(
        `Batch processed: ${successCount} success, ${failureCount} failures, ${duration}s duration`
      );
    } catch (error) {
      this.logger.error(
        `Error processing event batch for partition ${partitionId}:`,
        error
      );
      connectionStatusGauge.set({ partition_id: partitionId }, 0);
      throw error;
    }
  }

  /**
   * Process a single event with comprehensive error handling
   */
  async processSingleEvent(event, context) {
    const startTime = Date.now();

    try {
      // Parse event data
      const eventData = this.parseEventData(event);
      if (!eventData) {
        throw new Error("Failed to parse event data");
      }

      // Validate event structure
      this.validateEventData(eventData);

      // Extract device information
      const deviceId =
        eventData.deviceId ||
        event.systemProperties?.["iothub-connection-device-id"];
      const messageType =
        eventData.messageType || this.detectMessageType(eventData);

      // Record processing metrics
      const duration = (Date.now() - startTime) / 1000;
      processingDurationHistogram.observe(
        {
          device_id: deviceId || "unknown",
          message_type: messageType || "unknown",
          partition_id: context.partitionId || "unknown",
        },
        duration
      );

      // Emit processed event for downstream handling
      this.emit("telemetryReceived", {
        deviceId,
        messageType,
        data: eventData,
        timestamp: event.enqueuedTimeUtc,
        partitionId: context.partitionId,
        sequenceNumber: event.sequenceNumber,
        systemProperties: event.systemProperties,
      });

      // Update statistics
      this.processingStats.successfulMessages++;
      this.processingStats.totalMessages++;
      this.processingStats.lastMessageTime = new Date();

      return { deviceId, messageType, status: "success" };
    } catch (error) {
      this.processingStats.failedMessages++;
      this.processingStats.totalMessages++;

      this.logger.error("Error processing single event:", {
        error: error.message,
        partitionId: context.partitionId,
        sequenceNumber: event.sequenceNumber,
        enqueuedTime: event.enqueuedTimeUtc,
      });

      // Emit error event
      this.emit("processingError", {
        error,
        event,
        context,
      });

      throw error;
    }
  }

  /**
   * Parse event data with multiple format support
   */
  parseEventData(event) {
    try {
      if (!event.body) {
        return null;
      }

      // Handle different body types
      let bodyData;
      if (Buffer.isBuffer(event.body)) {
        bodyData = event.body.toString("utf8");
      } else if (typeof event.body === "string") {
        bodyData = event.body;
      } else {
        bodyData = JSON.stringify(event.body);
      }

      // Try to parse as JSON
      try {
        return JSON.parse(bodyData);
      } catch (jsonError) {
        // If not JSON, return as string data
        return { rawData: bodyData, dataType: "string" };
      }
    } catch (error) {
      this.logger.error("Failed to parse event data:", error);
      return null;
    }
  }

  /**
   * Validate event data structure
   */
  validateEventData(eventData) {
    if (!eventData) {
      throw new Error("Event data is null or undefined");
    }

    // Add custom validation logic based on your telemetry structure
    if (typeof eventData === "object" && !eventData.rawData) {
      // Validate expected telemetry fields
      const requiredFields = ["deviceId", "timestamp"];
      for (const field of requiredFields) {
        if (!(field in eventData)) {
          this.logger.warn(`Missing required field: ${field}`);
        }
      }
    }
  }

  /**
   * Detect message type from event data
   */
  detectMessageType(eventData) {
    if (eventData.messageType) {
      return eventData.messageType;
    }

    // Heuristic detection
    if (eventData.system && eventData.network) {
      return "telemetry";
    }
    if (eventData.status === "online" || eventData.status === "offline") {
      return "heartbeat";
    }
    if (eventData.alert || eventData.alertType) {
      return "alert";
    }

    return "unknown";
  }

  /**
   * Handle errors with comprehensive logging and recovery
   */
  async handleError(error, context) {
    const partitionId = context.partitionId;

    this.logger.error(`Event Hub error for partition ${partitionId}:`, {
      error: error.message,
      code: error.code,
      partitionId: partitionId,
      consumerGroup: context.consumerGroup,
    });

    // Update connection status
    connectionStatusGauge.set({ partition_id: partitionId }, 0);

    // Implement exponential backoff for reconnection
    if (this.isRetryableError(error)) {
      await this.handleRetryableError(error, context);
    } else {
      this.emit("fatalError", { error, context });
    }
  }

  /**
   * Check if error is retryable
   */
  isRetryableError(error) {
    const retryableCodes = [
      "ECONNRESET",
      "ENOTFOUND",
      "ETIMEDOUT",
      "ServiceUnavailable",
      "InternalServerError",
    ];

    return retryableCodes.some(
      (code) => error.code === code || error.message.includes(code)
    );
  }

  /**
   * Handle retryable errors with exponential backoff
   */
  async handleRetryableError(error, context) {
    this.reconnectAttempts++;

    if (this.reconnectAttempts > this.config.monitoring.maxReconnectAttempts) {
      this.logger.error("Max reconnection attempts exceeded, giving up");
      this.emit("fatalError", { error, context });
      return;
    }

    const delay = Math.min(
      this.config.monitoring.eventHubReconnectDelayMs *
        Math.pow(2, this.reconnectAttempts - 1),
      30000 // Max 30 seconds
    );

    this.logger.info(
      `Attempting reconnection ${this.reconnectAttempts}/${this.config.monitoring.maxReconnectAttempts} in ${delay}ms`
    );

    await this.delay(delay);

    // The Event Hub client will automatically attempt to reconnect
    // We just need to reset our internal state
    this.circuitBreaker.state = "CLOSED";
    this.circuitBreaker.failureCount = 0;
  }

  /**
   * Rate limiting implementation
   */
  checkRateLimit(requestedTokens) {
    const now = Date.now();
    const timePassed = (now - this.rateLimiter.lastRefill) / 1000;

    // Refill tokens
    this.rateLimiter.tokens = Math.min(
      this.rateLimiter.maxTokens,
      this.rateLimiter.tokens + timePassed * this.rateLimiter.refillRate
    );
    this.rateLimiter.lastRefill = now;

    // Check if we have enough tokens
    if (this.rateLimiter.tokens >= requestedTokens) {
      this.rateLimiter.tokens -= requestedTokens;
      return true;
    }

    return false;
  }

  /**
   * Update partition-specific statistics
   */
  updatePartitionStats(partitionId, successCount, failureCount) {
    if (!this.processingStats.partitionStats.has(partitionId)) {
      this.processingStats.partitionStats.set(partitionId, {
        totalMessages: 0,
        successfulMessages: 0,
        failedMessages: 0,
        lastProcessedTime: new Date(),
      });
    }

    const stats = this.processingStats.partitionStats.get(partitionId);
    stats.totalMessages += successCount + failureCount;
    stats.successfulMessages += successCount;
    stats.failedMessages += failureCount;
    stats.lastProcessedTime = new Date();
  }

  /**
   * Start health monitoring
   */
  startHealthMonitoring() {
    setInterval(() => {
      this.performHealthCheck();
    }, this.config.monitoring.healthCheckIntervalMs || 30000);

    this.logger.info("Health monitoring started");
  }

  /**
   * Perform comprehensive health check
   */
  async performHealthCheck() {
    try {
      const health = {
        status: "healthy",
        timestamp: new Date(),
        uptime: Date.now() - this.processingStats.startTime.getTime(),
        statistics: {
          totalMessages: this.processingStats.totalMessages,
          successfulMessages: this.processingStats.successfulMessages,
          failedMessages: this.processingStats.failedMessages,
          successRate:
            this.processingStats.totalMessages > 0
              ? (this.processingStats.successfulMessages /
                  this.processingStats.totalMessages) *
                100
              : 0,
          lastMessageTime: this.processingStats.lastMessageTime,
        },
        circuitBreaker: {
          state: this.circuitBreaker.state,
          failureCount: this.circuitBreaker.failureCount,
        },
        partitions: Array.from(
          this.processingStats.partitionStats.entries()
        ).map(([id, stats]) => ({
          partitionId: id,
          ...stats,
        })),
      };

      // Check for issues
      const timeSinceLastMessage = this.processingStats.lastMessageTime
        ? Date.now() - this.processingStats.lastMessageTime.getTime()
        : null;

      if (timeSinceLastMessage && timeSinceLastMessage > 300000) {
        // 5 minutes
        health.status = "degraded";
        health.issues = ["No messages received in last 5 minutes"];
      }

      if (
        health.statistics.successRate < 95 &&
        this.processingStats.totalMessages > 100
      ) {
        health.status = "degraded";
        health.issues = health.issues || [];
        health.issues.push(
          `Low success rate: ${health.statistics.successRate.toFixed(2)}%`
        );
      }

      this.emit("healthCheck", health);

      if (health.status !== "healthy") {
        this.logger.warn("Health check detected issues:", health);
      } else {
        this.logger.debug("Health check passed:", health.statistics);
      }
    } catch (error) {
      this.logger.error("Health check failed:", error);
      this.emit("healthCheck", {
        status: "unhealthy",
        error: error.message,
        timestamp: new Date(),
      });
    }
  }

  /**
   * Extract namespace from connection string
   */
  extractNamespace(connectionString) {
    const match = connectionString.match(
      /Endpoint=sb:\/\/([^\.]+)\.servicebus\.windows\.net/
    );
    return match ? `${match[1]}.servicebus.windows.net` : null;
  }

  /**
   * Utility delay function
   */
  delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Get processing statistics
   */
  getStatistics() {
    return {
      ...this.processingStats,
      circuitBreaker: { ...this.circuitBreaker },
      rateLimiter: { ...this.rateLimiter },
      isRunning: this.isRunning,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  /**
   * Get Prometheus metrics
   */
  getMetrics() {
    return register.metrics();
  }

  /**
   * Graceful shutdown
   */
  async shutdown() {
    this.logger.info("Shutting down Enterprise Event Hub Consumer...");
    this.isRunning = false;

    try {
      // Close all subscriptions
      for (const [name, subscription] of this.subscriptions) {
        this.logger.info(`Closing subscription: ${name}`);
        await subscription.close();
      }

      // Close client
      if (this.client) {
        await this.client.close();
        this.logger.info("Event Hub client closed");
      }

      this.emit("shutdown");
      this.logger.info("Enterprise Event Hub Consumer shutdown complete");
    } catch (error) {
      this.logger.error("Error during shutdown:", error);
    }
  }
}

module.exports = EnterpriseEventHubConsumer;
