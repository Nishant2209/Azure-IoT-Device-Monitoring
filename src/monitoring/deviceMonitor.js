/**
 * Enterprise Device Monitoring Service
 * Real-time device status monitoring with comprehensive analytics
 */

const { Client, Registry } = require("azure-iothub");
const winston = require("winston");
const cron = require("node-cron");
const express = require("express");
const promClient = require("prom-client");
// const EnterpriseEventHubConsumer = require("../consumers/eventHubConsumer"); // Commented out Event Hub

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

class DeviceMonitor {
  constructor() {
    this.iotHubClient = null;
    this.registry = null;
    this.devices = new Map();
    this.isMonitoring = false;
    this.lastHeartbeatTime = new Map();
    this.deviceMetrics = new Map();
    // this.eventHubConsumer = null; // Commented out Event Hub
    this.metricsServer = null;
    // this.realTimeTelemetry = new Map(); // Commented out Event Hub
    // this.telemetryBuffer = new Map(); // Commented out Event Hub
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
      logger.info("Starting Device Monitoring Service...");

      // Initialize IoT Hub client and registry
      this.iotHubClient = Client.fromConnectionString(
        config.iotHub.connectionString
      );
      this.registry = Registry.fromConnectionString(
        config.iotHub.connectionString
      );

      // Open the connections
      await new Promise((resolve, reject) => {
        this.iotHubClient.open((err) => {
          if (err) {
            logger.error("Failed to connect to IoT Hub:", err);
            reject(err);
          } else {
            logger.info("Connected to IoT Hub successfully");
            resolve();
          }
        });
      });

      // Start monitoring
      await this.startDeviceMonitoring();
      await this.startRealTimeMessageMonitoring();

      // Start Event Hub consumer if enabled - COMMENTED OUT
      // if (config.monitoring.enableEventHubMonitoring) {
      //   await this.startEventHubConsumer();
      // }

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
   * Start device monitoring
   */
  async startDeviceMonitoring() {
    this.isMonitoring = true;

    // Initial device discovery
    await this.discoverDevices();

    // Monitor device status periodically
    setInterval(async () => {
      await this.checkDeviceStatus();
      await this.analyzeDeviceMetrics();
    }, config.monitoring.refreshIntervalMs);

    logger.info("Device monitoring started");
  }

  /**
   * Start real-time message monitoring
   */
  async startRealTimeMessageMonitoring() {
    if (!config.monitoring.enableRealTimeMonitoring) return;

    try {
      logger.info("Starting message monitoring via device twin updates...");

      // Set up periodic check for device activity
      setInterval(() => {
        this.updateHeartbeatFromActivity();
      }, 30000); // Check every 30 seconds

      logger.info("Message monitoring started (using device twin activity)");
    } catch (error) {
      logger.error("Failed to start real-time monitoring:", error);
    }
  }

  /**
   * Start Enterprise Event Hub Consumer - COMMENTED OUT
   */
  // async startEventHubConsumer() {
  //   try {
  //     logger.info("Starting Enterprise Event Hub Consumer...");

  //     this.eventHubConsumer = new EnterpriseEventHubConsumer(config, logger);

  //     // Set up event handlers
  //     this.eventHubConsumer.on("telemetryReceived", (telemetryData) => {
  //       this.handleRealTimeTelemetry(telemetryData);
  //     });

  //     this.eventHubConsumer.on("processingError", (errorData) => {
  //       logger.error("Event Hub processing error:", errorData.error);
  //     });

  //     this.eventHubConsumer.on("healthCheck", (health) => {
  //       logger.debug("Event Hub health check:", health);
  //       if (health.status !== "healthy") {
  //         logger.warn("Event Hub health issues detected:", health);
  //       }
  //     });

  //     this.eventHubConsumer.on("fatalError", (errorData) => {
  //       logger.error("Fatal Event Hub error:", errorData.error);
  //       // Implement recovery logic or alerting
  //     });

  //     // Start the consumer
  //     await this.eventHubConsumer.start();

  //     logger.info("Enterprise Event Hub Consumer started successfully");
  //   } catch (error) {
  //     logger.error("Failed to start Event Hub consumer:", error);
  //     throw error;
  //   }
  // }

  /**
   * Handle real-time telemetry from Event Hub - COMMENTED OUT
   */
  // handleRealTimeTelemetry(telemetryData) {
  //   const { deviceId, messageType, data, timestamp } = telemetryData;

  //   try {
  //     // Update device information
  //     if (!this.devices.has(deviceId)) {
  //       // New device discovered via telemetry
  //       this.devices.set(deviceId, {
  //         deviceId: deviceId,
  //         status: "Enabled",
  //         isOnline: true,
  //         lastActivityTime: timestamp,
  //         connectionState: "Connected",
  //         discoveredVia: "EventHub",
  //       });
  //       logger.info(`New device discovered via Event Hub: ${deviceId}`);
  //     } else {
  //       // Update existing device
  //       const device = this.devices.get(deviceId);
  //       device.lastActivityTime = timestamp;
  //       device.isOnline = true;
  //       device.connectionState = "Connected";
  //       this.devices.set(deviceId, device);
  //     }

  //     // Store real-time telemetry
  //     if (!this.realTimeTelemetry.has(deviceId)) {
  //       this.realTimeTelemetry.set(deviceId, []);
  //     }

  //     const telemetryHistory = this.realTimeTelemetry.get(deviceId);
  //     telemetryHistory.push({
  //       timestamp: new Date(timestamp),
  //       messageType,
  //       data: data,
  //     });

  //     // Keep only last 100 entries per device
  //     if (telemetryHistory.length > 100) {
  //       telemetryHistory.splice(0, telemetryHistory.length - 100);
  //     }

  //     this.realTimeTelemetry.set(deviceId, telemetryHistory);

  //     // Update heartbeat time for heartbeat messages
  //     if (messageType === "heartbeat") {
  //       this.lastHeartbeatTime.set(deviceId, new Date(timestamp));
  //     }

  //     // Process telemetry data for metrics
  //     if (messageType === "telemetry" && data.system) {
  //       this.updateDeviceMetrics(deviceId, data);
  //     }

  //     // Buffer telemetry for batch processing
  //     this.bufferTelemetryData(deviceId, telemetryData);

  //     logger.debug(
  //       `Processed real-time telemetry from ${deviceId}: ${messageType}`
  //     );
  //   } catch (error) {
  //     logger.error(
  //       `Error handling real-time telemetry for device ${deviceId}:`,
  //       error
  //     );
  //   }
  // }

  /**
   * Buffer telemetry data for batch processing - COMMENTED OUT
   */
  // bufferTelemetryData(deviceId, telemetryData) {
  //   if (!this.telemetryBuffer.has(deviceId)) {
  //     this.telemetryBuffer.set(deviceId, []);
  //   }

  //   const buffer = this.telemetryBuffer.get(deviceId);
  //   buffer.push({
  //     ...telemetryData,
  //     bufferedAt: new Date(),
  //   });

  //   // Process buffer when it reaches certain size or age
  //   if (buffer.length >= 10) {
  //     this.processTelemetryBuffer(deviceId);
  //   }
  // }

  /**
   * Process buffered telemetry data - COMMENTED OUT
   */
  // processTelemetryBuffer(deviceId) {
  //   const buffer = this.telemetryBuffer.get(deviceId);
  //   if (!buffer || buffer.length === 0) return;

  //   try {
  //     // Perform batch analytics
  //     const analytics = this.analyzeTelemetryBatch(buffer);

  //     // Store analytics results
  //     if (!this.deviceMetrics.has(deviceId)) {
  //       this.deviceMetrics.set(deviceId, {
  //         history: [],
  //         alerts: [],
  //         statistics: {},
  //         analytics: {},
  //       });
  //     }

  //     const metrics = this.deviceMetrics.get(deviceId);
  //     metrics.analytics = {
  //       ...metrics.analytics,
  //       ...analytics,
  //       lastAnalyzed: new Date(),
  //     };

  //     this.deviceMetrics.set(deviceId, metrics);

  //     // Clear buffer
  //     this.telemetryBuffer.set(deviceId, []);

  //     logger.debug(
  //       `Processed telemetry buffer for ${deviceId}: ${buffer.length} messages`
  //     );
  //   } catch (error) {
  //     logger.error(`Error processing telemetry buffer for ${deviceId}:`, error);
  //   }
  // }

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
            // eventHub: this.eventHubConsumer?.isRunning || false, // Commented out Event Hub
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
          // Get Event Hub metrics if available - COMMENTED OUT
          let eventHubMetrics = "";
          // if (this.eventHubConsumer) {
          //   eventHubMetrics = await this.eventHubConsumer.getMetrics();
          // }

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
            // realtimeTelemetry:
            //   this.realTimeTelemetry.get(deviceId)?.slice(-10) || [], // Commented out Event Hub
            metrics: this.deviceMetrics.get(deviceId)?.analytics || {},
          })
        );

        res.json(devices);
      });

      // Device-specific telemetry endpoint - COMMENTED OUT (Event Hub)
      app.get("/devices/:deviceId/telemetry", (req, res) => {
        const deviceId = req.params.deviceId;
        // const telemetry = this.realTimeTelemetry.get(deviceId) || []; // Commented out Event Hub
        // const limit = parseInt(req.query.limit) || 50;

        res.json({
          deviceId,
          // telemetry: telemetry.slice(-limit), // Commented out Event Hub
          // totalCount: telemetry.length, // Commented out Event Hub
          message:
            "Real-time telemetry requires Event Hub integration (currently disabled)",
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

    // Real-time telemetry metrics - COMMENTED OUT (Event Hub)
    // let totalTelemetryMessages = 0;
    // this.realTimeTelemetry.forEach((telemetry) => {
    //   totalTelemetryMessages += telemetry.length;
    // });

    // metrics += `# HELP device_monitor_realtime_telemetry_messages Total real-time telemetry messages\\n`;
    // metrics += `# TYPE device_monitor_realtime_telemetry_messages counter\\n`;
    // metrics += `device_monitor_realtime_telemetry_messages ${totalTelemetryMessages}\\n`;

    return metrics;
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
   * Discover all devices in IoT Hub
   */
  async discoverDevices() {
    return new Promise((resolve, reject) => {
      // Use the registry to get all devices
      this.registry.list((err, deviceList) => {
        if (err) {
          logger.error("Failed to discover devices:", err);
          reject(err);
          return;
        }

        if (!deviceList || deviceList.length === 0) {
          logger.info("No devices found in IoT Hub");
          resolve();
          return;
        }

        deviceList.forEach((device) => {
          const deviceInfo = {
            deviceId: device.deviceId,
            status: device.status,
            lastActivityTime: device.lastActivityTime,
            connectionState: device.connectionState,
            cloudToDeviceMessageCount: device.cloudToDeviceMessageCount || 0,
            authenticationType: device.authentication?.type || "unknown",
            properties: device.properties || {},
          };

          this.devices.set(device.deviceId, deviceInfo);
          logger.info(
            `Discovered device: ${device.deviceId} (${device.status})`
          );
        });

        logger.info(`Discovered ${this.devices.size} devices`);
        resolve();
      });
    });
  }

  /**
   * Check device status and connectivity
   */
  async checkDeviceStatus() {
    const promises = Array.from(this.devices.keys()).map((deviceId) =>
      this.checkSingleDeviceStatus(deviceId)
    );

    await Promise.allSettled(promises);
  }

  /**
   * Check status of a single device
   */
  async checkSingleDeviceStatus(deviceId) {
    return new Promise((resolve) => {
      this.registry.getTwin(deviceId, (err, twin) => {
        if (err) {
          logger.error(`Failed to get twin for device ${deviceId}:`, err);
          resolve();
          return;
        }

        const device = this.devices.get(deviceId);
        if (!device) {
          resolve();
          return;
        }

        // Update device information
        device.connectionState = twin.connectionState;
        device.lastActivityTime = twin.lastActivityTime;
        device.properties = twin.properties;

        // Check if device is online based on connection state and recent activity
        const lastHeartbeat = this.lastHeartbeatTime.get(deviceId);
        const now = new Date();

        // Use connection state as primary indicator, heartbeat as secondary
        const isConnected = twin.connectionState === "Connected";
        const hasRecentActivity =
          twin.lastActivityTime &&
          now - new Date(twin.lastActivityTime) <
            this.alertThresholds.heartbeatTimeoutMs;
        const hasHeartbeat =
          lastHeartbeat &&
          now - lastHeartbeat < this.alertThresholds.heartbeatTimeoutMs;

        // Device is online if connected OR has recent activity OR has heartbeat
        device.isOnline = isConnected || hasRecentActivity || hasHeartbeat;
        device.lastHeartbeat = lastHeartbeat;
        device.lastActivityTime = twin.lastActivityTime;

        // Update device metrics if available
        if (twin.properties?.reported?.telemetry) {
          this.updateDeviceMetrics(
            deviceId,
            twin.properties.reported.telemetry
          );
        }

        this.devices.set(deviceId, device);
        resolve();
      });
    });
  }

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
   * Get Event Hub endpoint from IoT Hub connection string
   */
  async getEventHubEndpoint() {
    // In a real implementation, you would extract the Event Hub compatible endpoint
    // from the IoT Hub and set up Event Hub consumer client
    return null;
  }

  /**
   * Setup periodic maintenance tasks
   */
  setupPeriodicTasks() {
    // Device discovery every 5 minutes
    cron.schedule("*/5 * * * *", async () => {
      logger.info("Running periodic device discovery...");
      await this.discoverDevices();
    });

    // Cleanup old data every hour
    cron.schedule("0 * * * *", () => {
      logger.info("Running data cleanup...");
      this.cleanupOldData();
    });

    // Generate health report every 15 minutes
    cron.schedule("*/15 * * * *", () => {
      this.generateHealthReport();
    });

    logger.info("Periodic tasks scheduled");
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
   * Display real-time dashboard
   */
  displayDashboard() {
    setInterval(() => {
      console.clear();
      console.log(
        "╔══════════════════════════════════════════════════════════════╗"
      );
      console.log(
        "║                    IoT Device Monitor Dashboard              ║"
      );
      console.log(
        "╠══════════════════════════════════════════════════════════════╣"
      );

      const report = this.generateHealthReport();

      console.log(
        `║ Total Devices: ${report.totalDevices
          .toString()
          .padEnd(10)} System Health: ${report.systemHealth.padEnd(12)} ║`
      );
      console.log(
        `║ Online: ${report.onlineDevices
          .toString()
          .padEnd(15)} Offline: ${report.offlineDevices
          .toString()
          .padEnd(15)} ║`
      );
      console.log(
        `║ Devices with Alerts: ${report.devicesWithAlerts
          .toString()
          .padEnd(8)} Total Alerts: ${report.totalAlerts
          .toString()
          .padEnd(8)} ║`
      );
      console.log(
        "╠══════════════════════════════════════════════════════════════╣"
      );
      console.log(
        "║                        Device Status                         ║"
      );
      console.log(
        "╠══════════════════════════════════════════════════════════════╣"
      );

      this.devices.forEach((device, deviceId) => {
        const status = device.isOnline ? "🟢 ONLINE " : "🔴 OFFLINE";
        const metrics = this.deviceMetrics.get(deviceId);
        const alertCount = metrics ? metrics.alerts.length : 0;
        const alertIcon = alertCount > 0 ? "⚠️ " : "  ";

        // Show connection state and last activity
        const connectionState = device.connectionState || "Unknown";
        const lastActivity = device.lastActivityTime
          ? new Date(device.lastActivityTime).toLocaleTimeString()
          : "Never";

        const line = `║ ${alertIcon}${deviceId.padEnd(
          15
        )} ${status} ${connectionState.padEnd(12)} ║`;
        console.log(line.substring(0, 66) + "║");

        if (device.lastActivityTime) {
          const activityLine = `║     Last Activity: ${lastActivity.padEnd(
            25
          )} ║`;
          console.log(activityLine.substring(0, 66) + "║");
        }
      });

      console.log(
        "╚══════════════════════════════════════════════════════════════╝"
      );
      console.log(`Last Updated: ${new Date().toLocaleString()}`);
      console.log("Press Ctrl+C to exit");
    }, config.monitoring.refreshIntervalMs);
  }

  /**
   * Send direct method to device
   */
  async sendDirectMethod(deviceId, methodName, payload = {}) {
    return new Promise((resolve, reject) => {
      const methodParams = {
        methodName: methodName,
        payload: payload,
        responseTimeoutInSeconds: 30,
      };

      this.iotHubClient.invokeDeviceMethod(
        deviceId,
        methodParams,
        (err, result) => {
          if (err) {
            logger.error(
              `Failed to invoke method '${methodName}' on device '${deviceId}':`,
              err
            );
            reject(err);
          } else {
            logger.info(
              `Method '${methodName}' invoked successfully on device '${deviceId}'`
            );
            resolve(result);
          }
        }
      );
    });
  }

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

    if (this.iotHubClient) {
      this.iotHubClient.close();
    }

    // Shutdown Event Hub consumer - COMMENTED OUT
    // if (this.eventHubConsumer) {
    //   await this.eventHubConsumer.shutdown();
    // }

    // Close metrics server
    if (this.metricsServer) {
      this.metricsServer.close();
      logger.info("Metrics server closed");
    }

    // Registry doesn't need explicit closing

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
