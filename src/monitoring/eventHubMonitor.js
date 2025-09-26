/**
 * Enterprise Device Monitoring Service
 * Real-time device status monitoring with comprehensive analytics
 */

const winston = require("winston");
const cron = require("node-cron");
const express = require("express");
const promClient = require("prom-client");
const EnterpriseEventHubConsumer = require("../consumers/eventHubConsumer");

// Load configuration
let config;
try {
  config = require("../../config/config.js");
} catch (error) {
  console.error(
    "Config file not found. Please copy config.template.js to config.js and configure it."
  );
  process.exit(1);
}

// Configure logger
const logger = winston.createLogger({
  level: config.security.logLevel,
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: "device-monitor" },
  transports: [
    new winston.transports.File({
      filename: "logs/monitor-error.log",
      level: "error",
    }),
    new winston.transports.File({ filename: "logs/monitor.log" }),
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
  ],
});

/**
 * DeviceMonitor
 * Event Hub–only device monitoring service.
 *
 * Responsibilities:
 * - Consume telemetry/heartbeat events from Event Hub
 * - Track devices and online/offline state from activity
 * - Compute lightweight analytics and expose Prometheus metrics
 * - Serve REST endpoints and print a JSON console dashboard
 */
class DeviceMonitor {
  constructor() {
    this.devices = new Map();
    this.isMonitoring = false;
    this.lastHeartbeatTime = new Map();
    this.deviceMetrics = new Map();
    this.eventHubConsumer = null;
    this.metricsServer = null;
    this.realTimeTelemetry = new Map();
    this.telemetryBuffer = new Map();
    this.eventLogStream = null; // For logging events to file
    this.alertThresholds = {
      cpuUsage: 80,
      memoryUsage: 85,
      diskUsage: 90,
      heartbeatTimeoutMs: 120000, // 2 minutes
    };

    // Graceful shutdown
    process.on("SIGINT", () => this.shutdown());
    process.on("SIGTERM", () => this.shutdown());
  }

  /**
   * Start the monitoring service
   */
  async start() {
    try {
      logger.info(
        "Starting Device Monitoring Service with Event Hub integration..."
      );

      // Initialize Event Hub consumer for real-time telemetry
      if (config.monitoring.enableEventHubMonitoring) {
        await this.startEventHubConsumer();
      } else {
        logger.warn(
          "Event Hub monitoring is disabled. Enable it in config to receive real-time telemetry."
        );
      }

      // Setup event logging
      this.setupEventLogging();

      // Start real-time message monitoring via Event Hub
      await this.startRealTimeMessageMonitoring();

      // Start metrics server if enabled
      if (config.monitoring.enableMetricsEndpoint) {
        await this.startMetricsServer();
      }

      // Setup periodic tasks
      this.setupPeriodicTasks();

      logger.info("Device Monitoring Service started successfully");

      // Keep the process running
      this.displayDashboard();
    } catch (error) {
      logger.error("Failed to start monitoring service:", error);
      process.exit(1);
    }
  }

  /**
   * Start device monitoring based on Event Hub events
   */
  async startDeviceMonitoring() {
    this.isMonitoring = true;

    // Monitor device status based on Event Hub activity (more frequent for offline detection)
    setInterval(() => {
      this.checkDeviceStatusFromEventHub();
      this.analyzeDeviceMetrics();
    }, config.monitoring.refreshIntervalMs);

    logger.info(
      `Event Hub-based device monitoring started (checking every ${Math.min(
        config.monitoring.refreshIntervalMs,
        5000
      )}ms)`
    );
  }

  /**
   * Start real-time message monitoring via Event Hub
   */
  async startRealTimeMessageMonitoring() {
    if (!config.monitoring.enableRealTimeMonitoring) return;

    try {
      logger.info("Starting Event Hub-based real-time message monitoring...");

      // Start device monitoring based on Event Hub events
      await this.startDeviceMonitoring();

      // Set up periodic check for device activity and heartbeat updates
      setInterval(() => {
        this.updateHeartbeatFromActivity();
      }, 30000); // Check every 30 seconds

      logger.info("Event Hub-based message monitoring started");
    } catch (error) {
      logger.error("Failed to start real-time monitoring:", error);
    }
  }

  /**
   * Start Enterprise Event Hub Consumer
   */
  async startEventHubConsumer() {
    try {
      logger.info("Starting Enterprise Event Hub Consumer...");

      this.eventHubConsumer = new EnterpriseEventHubConsumer(config, logger);

      // Set up event handlers
      this.eventHubConsumer.on("telemetryReceived", (telemetryData) => {
        this.handleRealTimeTelemetry(telemetryData);
      });

      this.eventHubConsumer.on("processingError", (errorData) => {
        logger.error("Event Hub processing error:", errorData.error);
        this.logEventToFile(
          "ERROR",
          "Event Hub processing error",
          errorData.error
        );
      });

      this.eventHubConsumer.on("healthCheck", (health) => {
        logger.debug("Event Hub health check:", health);
        if (health.status !== "healthy") {
          logger.warn("Event Hub health issues detected:", health);
          this.logEventToFile("WARN", "Event Hub health issues", health);
        }
      });

      this.eventHubConsumer.on("fatalError", (errorData) => {
        logger.error("Fatal Event Hub error:", errorData.error);
        this.logEventToFile("FATAL", "Fatal Event Hub error", errorData.error);
        // Implement recovery logic or alerting
      });

      this.eventHubConsumer.on("ready", () => {
        logger.info("Event Hub Consumer is ready and connected");
        this.logEventToFile("INFO", "Event Hub Consumer ready", {
          timestamp: new Date(),
        });
      });

      // Start the consumer
      await this.eventHubConsumer.start();

      logger.info("Enterprise Event Hub Consumer started successfully");
    } catch (error) {
      logger.error("Failed to start Event Hub consumer:", error);
      this.logEventToFile("ERROR", "Failed to start Event Hub consumer", error);
      throw error;
    }
  }

  /**
   * Handle real-time telemetry from Event Hub
   */
  handleRealTimeTelemetry(telemetryData) {
    const {
      deviceId,
      messageType,
      data,
      timestamp,
      partitionId,
      sequenceNumber,
    } = telemetryData;

    try {
      // Log the received event
      this.logEventToTerminal("TELEMETRY", `Received from ${deviceId}`, {
        messageType,
        timestamp,
        partitionId,
        sequenceNumber,
      });

      this.logEventToFile("TELEMETRY", `Received telemetry from ${deviceId}`, {
        messageType,
        data: data,
        timestamp,
        partitionId,
        sequenceNumber,
      });

      // Update device information
      if (!this.devices.has(deviceId)) {
        // New device discovered via telemetry
        this.devices.set(deviceId, {
          deviceId: deviceId,
          status: "Enabled",
          isOnline: true,
          lastActivityTime: timestamp,
          connectionState: "Connected",
          discoveredVia: "EventHub",
          firstSeenTime: new Date(),
        });
        logger.info(`🔍 New device discovered via Event Hub: ${deviceId}`);
        this.logEventToTerminal("DEVICE_DISCOVERY", `New device: ${deviceId}`, {
          discoveredVia: "EventHub",
        });
      } else {
        // Update existing device
        const device = this.devices.get(deviceId);
        const wasOffline = !device.isOnline;
        device.lastActivityTime = timestamp;
        device.isOnline = true;
        device.connectionState = "Connected";
        this.devices.set(deviceId, device);

        // Log device coming back online
        if (wasOffline) {
          logger.info(`🟢 Device ${deviceId} is back online`);
          this.logEventToTerminal(
            "DEVICE_STATUS",
            `Device ${deviceId} ONLINE`,
            { previousState: "offline" }
          );
        }
      }

      // Store real-time telemetry
      if (!this.realTimeTelemetry.has(deviceId)) {
        this.realTimeTelemetry.set(deviceId, []);
      }

      const telemetryHistory = this.realTimeTelemetry.get(deviceId);
      telemetryHistory.push({
        timestamp: new Date(timestamp),
        messageType,
        data: data,
        partitionId,
        sequenceNumber,
      });

      // Keep only last 100 entries per device
      if (telemetryHistory.length > 100) {
        telemetryHistory.splice(0, telemetryHistory.length - 100);
      }

      this.realTimeTelemetry.set(deviceId, telemetryHistory);

      // Update heartbeat time for heartbeat messages
      if (messageType === "heartbeat") {
        this.lastHeartbeatTime.set(deviceId, new Date(timestamp));
        this.logEventToTerminal("HEARTBEAT", `Heartbeat from ${deviceId}`, {
          timestamp,
        });
      }

      // Process telemetry data for metrics
      if (messageType === "telemetry" && data.system) {
        this.updateDeviceMetrics(deviceId, data);

        // Log system alerts if any
        if (data.system.cpuUsage > this.alertThresholds.cpuUsage) {
          this.logEventToTerminal("ALERT", `High CPU on ${deviceId}`, {
            cpuUsage: data.system.cpuUsage,
          });
        }
        if (data.system.memoryUsage > this.alertThresholds.memoryUsage) {
          this.logEventToTerminal("ALERT", `High Memory on ${deviceId}`, {
            memoryUsage: data.system.memoryUsage,
          });
        }
      }

      // Buffer telemetry for batch processing
      this.bufferTelemetryData(deviceId, telemetryData);

      logger.debug(
        `Processed real-time telemetry from ${deviceId}: ${messageType}`
      );
    } catch (error) {
      logger.error(
        `Error handling real-time telemetry for device ${deviceId}:`,
        error
      );
      this.logEventToFile(
        "ERROR",
        `Failed to handle telemetry from ${deviceId}`,
        error
      );
    }
  }

  /**
   * Buffer telemetry data for batch processing
   */
  bufferTelemetryData(deviceId, telemetryData) {
    if (!this.telemetryBuffer.has(deviceId)) {
      this.telemetryBuffer.set(deviceId, []);
    }

    const buffer = this.telemetryBuffer.get(deviceId);
    buffer.push({
      ...telemetryData,
      bufferedAt: new Date(),
    });

    // Process buffer when it reaches certain size or age
    if (buffer.length >= 10) {
      this.processTelemetryBuffer(deviceId);
    }
  }

  /**
   * Process buffered telemetry data
   */
  processTelemetryBuffer(deviceId) {
    const buffer = this.telemetryBuffer.get(deviceId);
    if (!buffer || buffer.length === 0) return;

    try {
      // Perform batch analytics
      const analytics = this.analyzeTelemetryBatch(buffer);

      // Store analytics results
      if (!this.deviceMetrics.has(deviceId)) {
        this.deviceMetrics.set(deviceId, {
          history: [],
          alerts: [],
          statistics: {},
          analytics: {},
        });
      }

      const metrics = this.deviceMetrics.get(deviceId);
      metrics.analytics = {
        ...metrics.analytics,
        ...analytics,
        lastAnalyzed: new Date(),
      };

      this.deviceMetrics.set(deviceId, metrics);

      // Clear buffer
      this.telemetryBuffer.set(deviceId, []);

      logger.debug(
        `Processed telemetry buffer for ${deviceId}: ${buffer.length} messages`
      );

      this.logEventToFile("ANALYTICS", `Processed buffer for ${deviceId}`, {
        messageCount: buffer.length,
        analytics: analytics,
      });
    } catch (error) {
      logger.error(`Error processing telemetry buffer for ${deviceId}:`, error);
      this.logEventToFile(
        "ERROR",
        `Failed to process buffer for ${deviceId}`,
        error
      );
    }
  }

  /**
   * Analyze telemetry batch for insights
   */
  analyzeTelemetryBatch(telemetryBatch) {
    try {
      const analytics = {
        messageCount: telemetryBatch.length,
        timeRange: {
          start: telemetryBatch[0]?.timestamp,
          end: telemetryBatch[telemetryBatch.length - 1]?.timestamp,
        },
        messageTypes: {},
        systemMetrics: {
          cpu: { min: Infinity, max: -Infinity, avg: 0, samples: 0 },
          memory: { min: Infinity, max: -Infinity, avg: 0, samples: 0 },
          disk: { min: Infinity, max: -Infinity, avg: 0, samples: 0 },
        },
      };

      telemetryBatch.forEach((item) => {
        // Count message types
        const messageType = item.messageType || "unknown";
        analytics.messageTypes[messageType] =
          (analytics.messageTypes[messageType] || 0) + 1;

        // Analyze system metrics
        if (item.data && item.data.system) {
          const system = item.data.system;

          if (typeof system.cpuUsage === "number") {
            analytics.systemMetrics.cpu.min = Math.min(
              analytics.systemMetrics.cpu.min,
              system.cpuUsage
            );
            analytics.systemMetrics.cpu.max = Math.max(
              analytics.systemMetrics.cpu.max,
              system.cpuUsage
            );
            analytics.systemMetrics.cpu.avg += system.cpuUsage;
            analytics.systemMetrics.cpu.samples++;
          }

          if (typeof system.memoryUsage === "number") {
            analytics.systemMetrics.memory.min = Math.min(
              analytics.systemMetrics.memory.min,
              system.memoryUsage
            );
            analytics.systemMetrics.memory.max = Math.max(
              analytics.systemMetrics.memory.max,
              system.memoryUsage
            );
            analytics.systemMetrics.memory.avg += system.memoryUsage;
            analytics.systemMetrics.memory.samples++;
          }
        }
      });

      // Calculate averages
      if (analytics.systemMetrics.cpu.samples > 0) {
        analytics.systemMetrics.cpu.avg /= analytics.systemMetrics.cpu.samples;
      }
      if (analytics.systemMetrics.memory.samples > 0) {
        analytics.systemMetrics.memory.avg /=
          analytics.systemMetrics.memory.samples;
      }

      return analytics;
    } catch (error) {
      logger.error("Error analyzing telemetry batch:", error);
      return {};
    }
  }

  /**
   * Start metrics server for Prometheus integration
   */
  async startMetricsServer() {
    try {
      const app = express();
      const port = config.monitoring.metricsPort || 3001;

      // Health check endpoint
      app.get("/health", (req, res) => {
        const health = {
          status: "healthy",
          timestamp: new Date(),
          services: {
            deviceMonitor: this.isMonitoring,
            eventHub: this.eventHubConsumer?.isRunning || false,
          },
          devices: {
            total: this.devices.size,
            online: Array.from(this.devices.values()).filter((d) => d.isOnline)
              .length,
          },
        };

        res.json(health);
      });

      // Metrics endpoint
      app.get("/metrics", async (req, res) => {
        try {
          // Get Event Hub metrics if available
          let eventHubMetrics = "";
          if (this.eventHubConsumer) {
            eventHubMetrics = await this.eventHubConsumer.getMetrics();
          }

          // Add custom device metrics
          const deviceMetrics = this.generateDeviceMetrics();

          res.set("Content-Type", promClient.register.contentType);
          res.send(eventHubMetrics + deviceMetrics);
        } catch (error) {
          logger.error("Error generating metrics:", error);
          res.status(500).send("Error generating metrics");
        }
      });

      // Device details endpoint
      app.get("/devices", (req, res) => {
        const devices = Array.from(this.devices.entries()).map(
          ([deviceId, device]) => ({
            deviceId,
            ...device,
            realtimeTelemetry:
              this.realTimeTelemetry.get(deviceId)?.slice(-10) || [],
            metrics: this.deviceMetrics.get(deviceId)?.analytics || {},
          })
        );

        res.json(devices);
      });

      // Device-specific telemetry endpoint
      app.get("/devices/:deviceId/telemetry", (req, res) => {
        const deviceId = req.params.deviceId;
        const telemetry = this.realTimeTelemetry.get(deviceId) || [];
        const limit = parseInt(req.query.limit) || 50;

        res.json({
          deviceId,
          telemetry: telemetry.slice(-limit),
          totalCount: telemetry.length,
          isEventHubEnabled: this.eventHubConsumer?.isRunning || false,
        });
      });

      this.metricsServer = app.listen(port, () => {
        logger.info(`Metrics server started on port ${port}`);
        logger.info(`Health check: http://localhost:${port}/health`);
        logger.info(`Metrics: http://localhost:${port}/metrics`);
        logger.info(`Devices API: http://localhost:${port}/devices`);
      });
    } catch (error) {
      logger.error("Failed to start metrics server:", error);
      throw error;
    }
  }

  /**
   * Generate custom device metrics for Prometheus
   */
  generateDeviceMetrics() {
    let metrics = "";

    // Device count metrics
    const totalDevices = this.devices.size;
    const onlineDevices = Array.from(this.devices.values()).filter(
      (d) => d.isOnline
    ).length;

    metrics += `# HELP device_monitor_total_devices Total number of devices\\n`;
    metrics += `# TYPE device_monitor_total_devices gauge\\n`;
    metrics += `device_monitor_total_devices ${totalDevices}\\n`;

    metrics += `# HELP device_monitor_online_devices Number of online devices\\n`;
    metrics += `# TYPE device_monitor_online_devices gauge\\n`;
    metrics += `device_monitor_online_devices ${onlineDevices}\\n`;

    // Real-time telemetry metrics
    let totalTelemetryMessages = 0;
    this.realTimeTelemetry.forEach((telemetry) => {
      totalTelemetryMessages += telemetry.length;
    });

    metrics += `# HELP device_monitor_realtime_telemetry_messages Total real-time telemetry messages\\n`;
    metrics += `# TYPE device_monitor_realtime_telemetry_messages counter\\n`;
    metrics += `device_monitor_realtime_telemetry_messages ${totalTelemetryMessages}\\n`;

    return metrics;
  }

  /**
   * Setup event logging to file and terminal
   */
  setupEventLogging() {
    const fs = require("fs");
    const path = require("path");

    // Create events log directory if it doesn't exist
    const eventsLogDir = path.join("logs", "events");
    if (!fs.existsSync(eventsLogDir)) {
      fs.mkdirSync(eventsLogDir, { recursive: true });
    }

    // Create event log file with timestamp
    const logFileName = `event-hub-${
      new Date().toISOString().split("T")[0]
    }.log`;
    this.eventLogPath = path.join(eventsLogDir, logFileName);

    logger.info(`Event logging initialized: ${this.eventLogPath}`);
  }

  /**
   * Log events to terminal with colors
   */
  logEventToTerminal(eventType, message, data = {}) {
    const timestamp = new Date().toLocaleTimeString();
    const colors = {
      TELEMETRY: "\x1b[36m", // Cyan
      HEARTBEAT: "\x1b[32m", // Green
      DEVICE_DISCOVERY: "\x1b[35m", // Magenta
      DEVICE_STATUS: "\x1b[33m", // Yellow
      ALERT: "\x1b[31m", // Red
      ERROR: "\x1b[91m", // Bright Red
      INFO: "\x1b[37m", // White
      WARN: "\x1b[93m", // Bright Yellow
    };

    const color = colors[eventType] || "\x1b[37m";
    const reset = "\x1b[0m";

    console.log(
      `${color}[${timestamp}] ${eventType}: ${message}${reset}`,
      Object.keys(data).length > 0 ? JSON.stringify(data, null, 2) : ""
    );
  }

  /**
   * Log events to file
   */
  logEventToFile(eventType, message, data = {}) {
    const fs = require("fs");

    if (!this.eventLogPath) return;

    const logEntry = {
      timestamp: new Date().toISOString(),
      eventType,
      message,
      data,
    };

    const logLine = JSON.stringify(logEntry) + "\n";

    try {
      fs.appendFileSync(this.eventLogPath, logLine);
    } catch (error) {
      logger.error("Failed to write to event log file:", error);
    }
  }

  /**
   * Check device status based on Event Hub activity
   */
  checkDeviceStatusFromEventHub() {
    const now = new Date();
    let statusChanges = 0;

    logger.debug(`Checking device status for ${this.devices.size} devices...`);

    this.devices.forEach((device, deviceId) => {
      const lastActivity = device.lastActivityTime
        ? new Date(device.lastActivityTime)
        : null;
      const timeSinceLastActivity = lastActivity
        ? now - lastActivity
        : Infinity;

      // Check if device should be considered offline
      const shouldBeOffline =
        timeSinceLastActivity > this.alertThresholds.heartbeatTimeoutMs;

      logger.debug(
        `Device ${deviceId}: Last activity ${Math.round(
          timeSinceLastActivity / 1000
        )}s ago, threshold: ${Math.round(
          this.alertThresholds.heartbeatTimeoutMs / 1000
        )}s, currently: ${device.isOnline ? "online" : "offline"}`
      );

      if (device.isOnline && shouldBeOffline) {
        // Device went offline
        device.isOnline = false;
        device.connectionState = "Disconnected";
        device.offlineDetectedAt = now;
        this.devices.set(deviceId, device);

        logger.warn(
          `🔴 Device ${deviceId} went offline (no activity for ${Math.round(
            timeSinceLastActivity / 1000
          )}s)`
        );
        this.logEventToTerminal("DEVICE_STATUS", `Device ${deviceId} OFFLINE`, {
          timeSinceLastActivity: Math.round(timeSinceLastActivity / 1000) + "s",
          lastActivity: lastActivity?.toISOString(),
          detectedAt: now.toISOString(),
        });
        this.logEventToFile(
          "DEVICE_STATUS",
          `Device ${deviceId} went offline`,
          {
            deviceId,
            timeSinceLastActivity,
            lastActivity,
            detectedAt: now,
          }
        );

        statusChanges++;
      }
    });

    if (statusChanges > 0) {
      logger.info(
        `Device status check completed: ${statusChanges} status changes detected`
      );
    } else if (this.devices.size > 0) {
      logger.debug("Device status check completed: no status changes");
    }
  }

  /**
   * Update heartbeat timestamps based on device activity
   */
  updateHeartbeatFromActivity() {
    this.devices.forEach((device, deviceId) => {
      if (device.lastActivityTime) {
        const activityTime = new Date(device.lastActivityTime);
        const existingHeartbeat = this.lastHeartbeatTime.get(deviceId);

        // Update heartbeat if this activity is more recent
        if (!existingHeartbeat || activityTime > existingHeartbeat) {
          this.lastHeartbeatTime.set(deviceId, activityTime);
          logger.debug(
            `Updated heartbeat for ${deviceId} based on activity: ${activityTime}`
          );
        }
      }
    });
  }

  /**
   * Note: Legacy IoT Hub registry/twin polling code has been removed.
   * This service determines device state purely from Event Hub activity.
   */

  /**
   * Update device metrics
   */
  updateDeviceMetrics(deviceId, telemetryData) {
    if (!this.deviceMetrics.has(deviceId)) {
      this.deviceMetrics.set(deviceId, {
        history: [],
        alerts: [],
        statistics: {},
      });
    }

    const metrics = this.deviceMetrics.get(deviceId);
    metrics.history.push({
      timestamp: new Date(),
      data: telemetryData,
    });

    // Keep only last 100 entries
    if (metrics.history.length > 100) {
      metrics.history = metrics.history.slice(-100);
    }

    // Check for alerts
    this.checkMetricAlerts(deviceId, telemetryData);

    this.deviceMetrics.set(deviceId, metrics);
  }

  /**
   * Check for metric-based alerts
   */
  checkMetricAlerts(deviceId, telemetryData) {
    const alerts = [];

    if (telemetryData.system?.cpuUsage > this.alertThresholds.cpuUsage) {
      alerts.push({
        type: "HIGH_CPU_USAGE",
        value: telemetryData.system.cpuUsage,
        threshold: this.alertThresholds.cpuUsage,
        timestamp: new Date(),
      });
    }

    if (telemetryData.system?.memoryUsage > this.alertThresholds.memoryUsage) {
      alerts.push({
        type: "HIGH_MEMORY_USAGE",
        value: telemetryData.system.memoryUsage,
        threshold: this.alertThresholds.memoryUsage,
        timestamp: new Date(),
      });
    }

    if (telemetryData.storage) {
      telemetryData.storage.forEach((disk) => {
        if (disk.use > this.alertThresholds.diskUsage) {
          alerts.push({
            type: "HIGH_DISK_USAGE",
            disk: disk.fs,
            value: disk.use,
            threshold: this.alertThresholds.diskUsage,
            timestamp: new Date(),
          });
        }
      });
    }

    if (alerts.length > 0) {
      logger.warn(`Alerts for device ${deviceId}:`, alerts);

      const metrics = this.deviceMetrics.get(deviceId);
      metrics.alerts.push(...alerts);

      // Keep only last 50 alerts
      if (metrics.alerts.length > 50) {
        metrics.alerts = metrics.alerts.slice(-50);
      }
    }
  }

  /**
   * Analyze device metrics and generate statistics
   */
  async analyzeDeviceMetrics() {
    this.deviceMetrics.forEach((metrics, deviceId) => {
      if (metrics.history.length === 0) return;

      const recentData = metrics.history.slice(-10); // Last 10 entries
      const cpuValues = recentData
        .map((entry) => entry.data.system?.cpuUsage)
        .filter((val) => val !== undefined);

      const memValues = recentData
        .map((entry) => entry.data.system?.memoryUsage)
        .filter((val) => val !== undefined);

      if (cpuValues.length > 0) {
        metrics.statistics.avgCpuUsage =
          cpuValues.reduce((a, b) => a + b) / cpuValues.length;
        metrics.statistics.maxCpuUsage = Math.max(...cpuValues);
      }

      if (memValues.length > 0) {
        metrics.statistics.avgMemoryUsage =
          memValues.reduce((a, b) => a + b) / memValues.length;
        metrics.statistics.maxMemoryUsage = Math.max(...memValues);
      }
    });
  }

  /**
   * Get Event Hub endpoint from IoT Hub connection string - COMMENTED OUT (Event Hub only)
   */
  // async getEventHubEndpoint() {
  //   // In a real implementation, you would extract the Event Hub compatible endpoint
  //   // from the IoT Hub and set up Event Hub consumer client
  //   return null;
  // }

  /**
   * Setup periodic maintenance tasks
   */
  setupPeriodicTasks() {
    // Device discovery every 5 minutes - COMMENTED OUT (Event Hub only)
    // cron.schedule("*/5 * * * *", async () => {
    //   logger.info("Running periodic device discovery...");
    //   await this.discoverDevices();
    // });

    // Cleanup old data every hour
    cron.schedule("0 * * * *", () => {
      logger.info("Running data cleanup...");
      this.cleanupOldData();
    });

    // Generate health report every 15 minutes
    cron.schedule("*/15 * * * *", () => {
      this.generateHealthReport();
    });

    logger.info("Periodic tasks scheduled (Event Hub only mode)");
  }

  /**
   * Cleanup old monitoring data
   */
  cleanupOldData() {
    const cutoffTime = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago

    this.deviceMetrics.forEach((metrics, deviceId) => {
      metrics.history = metrics.history.filter(
        (entry) => entry.timestamp > cutoffTime
      );
      metrics.alerts = metrics.alerts.filter(
        (alert) => alert.timestamp > cutoffTime
      );
    });

    logger.info("Old monitoring data cleaned up");
  }

  /**
   * Generate comprehensive health report
   */
  generateHealthReport() {
    const report = {
      timestamp: new Date().toISOString(),
      totalDevices: this.devices.size,
      onlineDevices: 0,
      offlineDevices: 0,
      devicesWithAlerts: 0,
      systemHealth: "HEALTHY",
    };

    let totalAlerts = 0;

    this.devices.forEach((device, deviceId) => {
      if (device.isOnline) {
        report.onlineDevices++;
      } else {
        report.offlineDevices++;
      }

      const metrics = this.deviceMetrics.get(deviceId);
      if (metrics && metrics.alerts.length > 0) {
        report.devicesWithAlerts++;
        totalAlerts += metrics.alerts.length;
      }
    });

    // Determine system health
    const offlinePercentage =
      (report.offlineDevices / report.totalDevices) * 100;
    const alertPercentage =
      (report.devicesWithAlerts / report.totalDevices) * 100;

    if (offlinePercentage > 20 || alertPercentage > 30) {
      report.systemHealth = "CRITICAL";
    } else if (offlinePercentage > 10 || alertPercentage > 15) {
      report.systemHealth = "WARNING";
    }

    report.totalAlerts = totalAlerts;

    logger.info("Health Report:", report);
    return report;
  }

  /**
   * Display real-time dashboard as JSON
   */
  displayDashboard() {
    setInterval(() => {
      console.clear();

      // Generate comprehensive dashboard data
      const report = this.generateHealthReport();
      const dashboardData = {
        timestamp: new Date().toISOString(),
        lastUpdated: new Date().toLocaleString(),
        systemHealth: {
          status: report.systemHealth,
          totalDevices: report.totalDevices,
          onlineDevices: report.onlineDevices,
          offlineDevices: report.offlineDevices,
          devicesWithAlerts: report.devicesWithAlerts,
          totalAlerts: report.totalAlerts,
        },
        eventHubStatus: {
          isConnected: this.eventHubConsumer?.isRunning || false,
          isMonitoring: this.isMonitoring,
        },
        devices: [],
      };

      // Add detailed device information
      this.devices.forEach((device, deviceId) => {
        const metrics = this.deviceMetrics.get(deviceId);
        const lastHeartbeat = this.lastHeartbeatTime.get(deviceId);
        const realtimeTelemetry = this.realTimeTelemetry.get(deviceId);

        const deviceInfo = {
          deviceId: deviceId,
          status: device.status,
          isOnline: device.isOnline,
          connectionState: device.connectionState,
          discoveredVia: device.discoveredVia,
          firstSeenTime: device.firstSeenTime,
          lastActivityTime: device.lastActivityTime,
          lastHeartbeat: lastHeartbeat,
          offlineDetectedAt: device.offlineDetectedAt || null,
          alerts: {
            count: metrics ? metrics.alerts.length : 0,
            recent: metrics ? metrics.alerts.slice(-3) : [],
          },
          telemetry: {
            messageCount: realtimeTelemetry ? realtimeTelemetry.length : 0,
            lastMessage:
              realtimeTelemetry && realtimeTelemetry.length > 0
                ? realtimeTelemetry[realtimeTelemetry.length - 1]
                : null,
          },
          metrics: metrics
            ? {
                statistics: metrics.statistics,
                analytics: metrics.analytics,
              }
            : null,
        };

        dashboardData.devices.push(deviceInfo);
      });

      // Display the JSON dashboard
      console.log("=".repeat(80));
      console.log("IoT Device Monitor Dashboard (Event Hub Only Mode)");
      console.log("=".repeat(80));
      console.log(JSON.stringify(dashboardData, null, 2));
      console.log("=".repeat(80));
      console.log("Press Ctrl+C to exit");

      // Log summary to logger as well
      logger.info("Dashboard updated", {
        systemHealth: report.systemHealth,
        totalDevices: report.totalDevices,
        onlineDevices: report.onlineDevices,
        offlineDevices: report.offlineDevices,
        eventHubConnected: this.eventHubConsumer?.isRunning || false,
      });
    }, config.monitoring.refreshIntervalMs);
  }

  /**
   * Send direct method to device - COMMENTED OUT (Event Hub only)
   */
  // async sendDirectMethod(deviceId, methodName, payload = {}) {
  //   return new Promise((resolve, reject) => {
  //     const methodParams = {
  //       methodName: methodName,
  //       payload: payload,
  //       responseTimeoutInSeconds: 30,
  //     };

  //     this.iotHubClient.invokeDeviceMethod(
  //       deviceId,
  //       methodParams,
  //       (err, result) => {
  //         if (err) {
  //           logger.error(
  //             `Failed to invoke method '${methodName}' on device '${deviceId}':`,
  //             err
  //           );
  //           reject(err);
  //         } else {
  //           logger.info(
  //             `Method '${methodName}' invoked successfully on device '${deviceId}'`
  //           );
  //           resolve(result);
  //         }
  //       }
  //     );
  //   });
  // }

  /**
   * Get device details
   */
  getDeviceDetails(deviceId) {
    const device = this.devices.get(deviceId);
    const metrics = this.deviceMetrics.get(deviceId);

    return {
      device: device || null,
      metrics: metrics || null,
      isOnline: device?.isOnline || false,
    };
  }

  /**
   * Get all devices summary
   */
  getAllDevices() {
    const devices = [];

    this.devices.forEach((device, deviceId) => {
      const metrics = this.deviceMetrics.get(deviceId);
      devices.push({
        deviceId,
        ...device,
        alertCount: metrics?.alerts.length || 0,
        lastMetrics: metrics?.statistics || null,
      });
    });

    return devices;
  }

  /**
   * Graceful shutdown
   */
  async shutdown() {
    logger.info("Shutting down Device Monitoring Service...");
    this.isMonitoring = false;

    // IoT Hub client shutdown - COMMENTED OUT (Event Hub only)
    // if (this.iotHubClient) {
    //   this.iotHubClient.close();
    // }

    // Shutdown Event Hub consumer
    if (this.eventHubConsumer) {
      await this.eventHubConsumer.shutdown();
    }

    // Close metrics server
    if (this.metricsServer) {
      this.metricsServer.close();
      logger.info("Metrics server closed");
    }

    // Registry doesn't need explicit closing - COMMENTED OUT (Event Hub only)

    logger.info("Device Monitoring Service shutdown complete");
    process.exit(0);
  }
}

// Create logs directory if it doesn't exist
const fs = require("fs");
if (!fs.existsSync("logs")) {
  fs.mkdirSync("logs");
}

// Start the monitoring service
const monitor = new DeviceMonitor();
monitor.start().catch((error) => {
  console.error("Failed to start monitoring service:", error);
  process.exit(1);
});

module.exports = DeviceMonitor;
