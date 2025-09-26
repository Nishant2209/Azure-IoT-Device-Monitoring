/**
 * Clean IoT Device Monitoring Service
 *
 * This service monitors IoT devices connected to Azure IoT Hub by:
 * - Discovering all registered devices
 * - Checking their connection status and health
 * - Monitoring device metrics and generating alerts
 * - Providing a real-time dashboard and REST API endpoints
 * - Performing periodic maintenance tasks
 *
 * Key Features:
 * - Real-time device status monitoring
 * - Health alerts based on configurable thresholds
 * - Prometheus metrics integration
 * - REST API for device information
 * - Automatic device discovery
 * - Graceful shutdown handling
 */

const { Client, Registry } = require("azure-iothub");
const winston = require("winston");
const cron = require("node-cron");
const express = require("express");
const promClient = require("prom-client");
const fs = require("fs");

// Load configuration file
let config;
try {
  config = require("../../config/config.js");
} catch (error) {
  console.error(
    "Config file not found. Please copy config.template.js to config.js and configure it."
  );
  process.exit(1);
}

// Configure Winston logger for structured logging
const logger = winston.createLogger({
  level: config.security.logLevel,
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: "device-monitor" },
  transports: [
    // Log errors to separate file
    new winston.transports.File({
      filename: "logs/monitor-error.log",
      level: "error",
    }),
    // Log all messages to general log file
    new winston.transports.File({ filename: "logs/monitor.log" }),
    // Display colored logs in console
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
  ],
});

/**
 * Main Device Monitoring Service Class
 *
 * Manages the complete lifecycle of device monitoring including:
 * - Connection to Azure IoT Hub
 * - Device discovery and status tracking
 * - Metrics collection and analysis
 * - Alert generation and health reporting
 * - Web server for API endpoints
 */
class CleanDeviceMonitor {
  constructor() {
    // Azure IoT Hub connections
    this.iotHubClient = null; // For invoking device methods
    this.registry = null; // For device management operations

    // Data storage
    this.devices = new Map(); // Device information cache
    this.deviceMetrics = new Map(); // Device performance metrics
    this.lastHeartbeatTime = new Map(); // Last heartbeat timestamps

    // Service state
    this.isMonitoring = false; // Monitoring service status
    this.metricsServer = null; // Express server for API endpoints

    // Alert thresholds - configurable limits for generating alerts
    this.alertThresholds = {
      cpuUsage: 80, // CPU usage percentage
      memoryUsage: 85, // Memory usage percentage
      diskUsage: 90, // Disk usage percentage
      heartbeatTimeoutMs: 120000, // 2 minutes without heartbeat
    };

    // Setup graceful shutdown handlers
    process.on("SIGINT", () => this.shutdown());
    process.on("SIGTERM", () => this.shutdown());
  }

  /**
   * Initialize and start the monitoring service
   *
   * This is the main entry point that:
   * 1. Connects to Azure IoT Hub
   * 2. Starts device monitoring
   * 3. Launches the metrics server
   * 4. Sets up periodic tasks
   * 5. Displays the dashboard
   */
  async start() {
    try {
      logger.info("Starting Clean Device Monitoring Service...");

      // Step 1: Initialize Azure IoT Hub connections
      await this.initializeIoTHubConnections();

      // Step 2: Start core monitoring functionality
      await this.startDeviceMonitoring();
      await this.startRealTimeMessageMonitoring();

      // Step 3: Start web server for API endpoints (if enabled)
      if (config.monitoring.enableMetricsEndpoint) {
        await this.startMetricsServer();
      }

      // Step 4: Setup automated maintenance tasks
      this.setupPeriodicTasks();

      logger.info("Clean Device Monitoring Service started successfully");

      // Step 5: Display real-time dashboard
      this.displayDashboard();
    } catch (error) {
      logger.error("Failed to start monitoring service:", error);
      process.exit(1);
    }
  }

  /**
   * Initialize connections to Azure IoT Hub
   *
   * Creates both a service client (for device methods) and registry client
   * (for device management operations) using the connection string from config
   */
  async initializeIoTHubConnections() {
    // Create IoT Hub service client for invoking device methods
    this.iotHubClient = Client.fromConnectionString(
      config.iotHub.connectionString
    );

    // Create registry client for device management operations
    this.registry = Registry.fromConnectionString(
      config.iotHub.connectionString
    );

    // Open the service client connection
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
  }

  /**
   * Start the core device monitoring functionality
   *
   * Performs initial device discovery and sets up periodic status checks
   */
  async startDeviceMonitoring() {
    this.isMonitoring = true;

    // Discover all devices currently registered in IoT Hub
    await this.discoverDevices();

    // Set up periodic device status checks and metrics analysis
    setInterval(async () => {
      await this.checkAllDevicesStatus();
      await this.analyzeDeviceMetrics();
    }, config.monitoring.refreshIntervalMs);

    logger.info("Device monitoring started");
  }

  /**
   * Start real-time message monitoring
   *
   * Sets up periodic checks to update device heartbeat information
   * based on device activity (when devices send messages)
   */
  async startRealTimeMessageMonitoring() {
    if (!config.monitoring.enableRealTimeMonitoring) {
      logger.info("Real-time monitoring is disabled in configuration");
      return;
    }

    try {
      logger.info("Starting message monitoring via device twin updates...");

      // Check for device activity every 30 seconds
      setInterval(() => {
        this.updateHeartbeatFromActivity();
      }, 30000);

      logger.info("Message monitoring started successfully");
    } catch (error) {
      logger.error("Failed to start real-time monitoring:", error);
    }
  }

  /**
   * Start the metrics and API server
   *
   * Creates an Express server that provides:
   * - Health check endpoint
   * - Prometheus metrics endpoint
   * - Device information API
   * - Device telemetry API
   */
  async startMetricsServer() {
    try {
      const app = express();
      const port = config.monitoring.metricsPort || 3001;

      // Health check endpoint - returns service status
      app.get("/health", (req, res) => {
        const health = {
          status: "healthy",
          timestamp: new Date(),
          services: {
            deviceMonitor: this.isMonitoring,
          },
          devices: {
            total: this.devices.size,
            online: Array.from(this.devices.values()).filter((d) => d.isOnline)
              .length,
          },
        };
        res.json(health);
      });

      // Prometheus metrics endpoint - for monitoring integration
      app.get("/metrics", async (req, res) => {
        try {
          const deviceMetrics = this.generatePrometheusMetrics();
          res.set("Content-Type", promClient.register.contentType);
          res.send(deviceMetrics);
        } catch (error) {
          logger.error("Error generating metrics:", error);
          res.status(500).send("Error generating metrics");
        }
      });

      // Device list endpoint - returns all devices with their status
      app.get("/devices", (req, res) => {
        const devices = Array.from(this.devices.entries()).map(
          ([deviceId, device]) => ({
            deviceId,
            ...device,
            alertCount: this.deviceMetrics.get(deviceId)?.alerts.length || 0,
            lastMetrics: this.deviceMetrics.get(deviceId)?.statistics || null,
          })
        );
        res.json(devices);
      });

      // Device-specific telemetry endpoint
      app.get("/devices/:deviceId/telemetry", (req, res) => {
        const deviceId = req.params.deviceId;
        const device = this.devices.get(deviceId);
        const metrics = this.deviceMetrics.get(deviceId);

        if (!device) {
          return res.status(404).json({ error: "Device not found" });
        }

        res.json({
          deviceId,
          device,
          metrics: metrics?.statistics || {},
          recentAlerts: metrics?.alerts.slice(-5) || [],
        });
      });

      // Start the server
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
   * Generate Prometheus-compatible metrics
   *
   * Creates metrics in Prometheus format for monitoring tools
   * Includes device counts and system health indicators
   */
  generatePrometheusMetrics() {
    let metrics = "";

    // Calculate device statistics
    const totalDevices = this.devices.size;
    const onlineDevices = Array.from(this.devices.values()).filter(
      (d) => d.isOnline
    ).length;

    // Total devices metric
    metrics += `# HELP device_monitor_total_devices Total number of registered devices\n`;
    metrics += `# TYPE device_monitor_total_devices gauge\n`;
    metrics += `device_monitor_total_devices ${totalDevices}\n`;

    // Online devices metric
    metrics += `# HELP device_monitor_online_devices Number of currently online devices\n`;
    metrics += `# TYPE device_monitor_online_devices gauge\n`;
    metrics += `device_monitor_online_devices ${onlineDevices}\n`;

    // Offline devices metric
    metrics += `# HELP device_monitor_offline_devices Number of currently offline devices\n`;
    metrics += `# TYPE device_monitor_offline_devices gauge\n`;
    metrics += `device_monitor_offline_devices ${
      totalDevices - onlineDevices
    }\n`;

    return metrics;
  }

  /**
   * Update device heartbeat timestamps based on activity
   *
   * Checks each device's last activity time and updates heartbeat
   * information if the activity is more recent than stored heartbeat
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
   * Discover all devices registered in IoT Hub
   *
   * Queries the IoT Hub registry to get all registered devices
   * and stores their basic information in the devices cache
   */
  async discoverDevices() {
    return new Promise((resolve, reject) => {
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

        // Process each discovered device
        deviceList.forEach((device) => {
          const deviceInfo = {
            deviceId: device.deviceId,
            status: device.status, // Enabled/Disabled
            lastActivityTime: device.lastActivityTime,
            connectionState: device.connectionState, // Connected/Disconnected
            cloudToDeviceMessageCount: device.cloudToDeviceMessageCount || 0,
            authenticationType: device.authentication?.type || "unknown",
            properties: device.properties || {},
            isOnline: false, // Will be determined by status checks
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
   * Check the status of all devices
   *
   * Iterates through all known devices and checks their current status
   * Updates connection state, activity time, and online status
   */
  async checkAllDevicesStatus() {
    const statusCheckPromises = Array.from(this.devices.keys()).map(
      (deviceId) => this.checkSingleDeviceStatus(deviceId)
    );

    // Wait for all status checks to complete (or fail)
    await Promise.allSettled(statusCheckPromises);
  }

  /**
   * Check the status of a single device
   *
   * Gets the device twin information from IoT Hub and updates:
   * - Connection state
   * - Last activity time
   * - Online status (based on connection and heartbeat)
   * - Device properties and metrics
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

        // Update device information from twin
        device.connectionState = twin.connectionState;
        device.lastActivityTime = twin.lastActivityTime;
        device.properties = twin.properties;

        // Determine if device is online
        const lastHeartbeat = this.lastHeartbeatTime.get(deviceId);
        const now = new Date();

        // Check various indicators of device being online
        const isConnected = twin.connectionState === "Connected";
        const hasRecentActivity =
          twin.lastActivityTime &&
          now - new Date(twin.lastActivityTime) <
            this.alertThresholds.heartbeatTimeoutMs;
        const hasRecentHeartbeat =
          lastHeartbeat &&
          now - lastHeartbeat < this.alertThresholds.heartbeatTimeoutMs;

        // Device is considered online if any of these conditions are true
        device.isOnline =
          isConnected || hasRecentActivity || hasRecentHeartbeat;
        device.lastHeartbeat = lastHeartbeat;

        // Update device metrics if telemetry data is available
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
   * Update metrics for a specific device
   *
   * Stores telemetry data in device metrics history and checks for alerts
   * Maintains a rolling history of the last 100 metric entries per device
   */
  updateDeviceMetrics(deviceId, telemetryData) {
    // Initialize metrics storage for new devices
    if (!this.deviceMetrics.has(deviceId)) {
      this.deviceMetrics.set(deviceId, {
        history: [], // Historical telemetry data
        alerts: [], // Generated alerts
        statistics: {}, // Calculated statistics
      });
    }

    const metrics = this.deviceMetrics.get(deviceId);

    // Add new telemetry data to history
    metrics.history.push({
      timestamp: new Date(),
      data: telemetryData,
    });

    // Keep only the last 100 entries to prevent memory growth
    if (metrics.history.length > 100) {
      metrics.history = metrics.history.slice(-100);
    }

    // Check if any metrics exceed alert thresholds
    this.checkMetricAlerts(deviceId, telemetryData);

    this.deviceMetrics.set(deviceId, metrics);
  }

  /**
   * Check telemetry data against alert thresholds
   *
   * Examines device metrics and generates alerts when values exceed
   * configured thresholds for CPU, memory, or disk usage
   */
  checkMetricAlerts(deviceId, telemetryData) {
    const alerts = [];

    // Check CPU usage alert
    if (telemetryData.system?.cpuUsage > this.alertThresholds.cpuUsage) {
      alerts.push({
        type: "HIGH_CPU_USAGE",
        value: telemetryData.system.cpuUsage,
        threshold: this.alertThresholds.cpuUsage,
        timestamp: new Date(),
      });
    }

    // Check memory usage alert
    if (telemetryData.system?.memoryUsage > this.alertThresholds.memoryUsage) {
      alerts.push({
        type: "HIGH_MEMORY_USAGE",
        value: telemetryData.system.memoryUsage,
        threshold: this.alertThresholds.memoryUsage,
        timestamp: new Date(),
      });
    }

    // Check disk usage alerts for all storage devices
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

    // Store alerts if any were generated
    if (alerts.length > 0) {
      logger.warn(`Alerts generated for device ${deviceId}:`, alerts);

      const metrics = this.deviceMetrics.get(deviceId);
      metrics.alerts.push(...alerts);

      // Keep only the last 50 alerts to prevent memory growth
      if (metrics.alerts.length > 50) {
        metrics.alerts = metrics.alerts.slice(-50);
      }
    }
  }

  /**
   * Analyze device metrics and calculate statistics
   *
   * Processes recent telemetry data to calculate average and maximum
   * values for CPU and memory usage across all devices
   */
  async analyzeDeviceMetrics() {
    this.deviceMetrics.forEach((metrics, deviceId) => {
      if (metrics.history.length === 0) return;

      // Get the last 10 entries for analysis
      const recentData = metrics.history.slice(-10);

      // Extract CPU usage values
      const cpuValues = recentData
        .map((entry) => entry.data.system?.cpuUsage)
        .filter((val) => val !== undefined);

      // Extract memory usage values
      const memValues = recentData
        .map((entry) => entry.data.system?.memoryUsage)
        .filter((val) => val !== undefined);

      // Calculate CPU statistics
      if (cpuValues.length > 0) {
        metrics.statistics.avgCpuUsage =
          cpuValues.reduce((a, b) => a + b) / cpuValues.length;
        metrics.statistics.maxCpuUsage = Math.max(...cpuValues);
      }

      // Calculate memory statistics
      if (memValues.length > 0) {
        metrics.statistics.avgMemoryUsage =
          memValues.reduce((a, b) => a + b) / memValues.length;
        metrics.statistics.maxMemoryUsage = Math.max(...memValues);
      }
    });
  }

  /**
   * Setup periodic maintenance tasks
   *
   * Configures cron jobs for:
   * - Device discovery every 5 minutes
   * - Data cleanup every hour
   * - Health report generation every 15 minutes
   */
  setupPeriodicTasks() {
    // Rediscover devices every 5 minutes to catch new registrations
    cron.schedule("*/5 * * * *", async () => {
      logger.info("Running periodic device discovery...");
      await this.discoverDevices();
    });

    // Clean up old data every hour to prevent memory growth
    cron.schedule("0 * * * *", () => {
      logger.info("Running data cleanup...");
      this.cleanupOldData();
    });

    // Generate health reports every 15 minutes
    cron.schedule("*/15 * * * *", () => {
      this.generateHealthReport();
    });

    logger.info("Periodic maintenance tasks scheduled");
  }

  /**
   * Clean up old monitoring data
   *
   * Removes telemetry history and alerts older than 24 hours
   * to prevent unlimited memory growth
   */
  cleanupOldData() {
    const cutoffTime = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago

    this.deviceMetrics.forEach((metrics, deviceId) => {
      // Remove old history entries
      metrics.history = metrics.history.filter(
        (entry) => entry.timestamp > cutoffTime
      );

      // Remove old alerts
      metrics.alerts = metrics.alerts.filter(
        (alert) => alert.timestamp > cutoffTime
      );
    });

    logger.info("Old monitoring data cleaned up");
  }

  /**
   * Generate comprehensive health report
   *
   * Creates a summary of system health including:
   * - Total device counts
   * - Online/offline status
   * - Alert statistics
   * - Overall system health assessment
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

    // Count device statuses and alerts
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

    // Determine overall system health based on percentages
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

    logger.info("Health Report Generated:", report);
    return report;
  }

  /**
   * Display real-time dashboard in console
   *
   * Creates a formatted console display that updates every refresh interval
   * showing device status, connection states, and system health
   */
  displayDashboard() {
    setInterval(() => {
      console.clear();
      console.log(
        "╔══════════════════════════════════════════════════════════════╗"
      );
      console.log(
        "║                Clean IoT Device Monitor Dashboard            ║"
      );
      console.log(
        "╠══════════════════════════════════════════════════════════════╣"
      );

      const report = this.generateHealthReport();

      // Display summary statistics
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

      // Display individual device status
      this.devices.forEach((device, deviceId) => {
        const status = device.isOnline ? "🟢 ONLINE " : "🔴 OFFLINE";
        const metrics = this.deviceMetrics.get(deviceId);
        const alertCount = metrics ? metrics.alerts.length : 0;
        const alertIcon = alertCount > 0 ? "⚠️ " : "  ";

        const connectionState = device.connectionState || "Unknown";
        const lastActivity = device.lastActivityTime
          ? new Date(device.lastActivityTime).toLocaleTimeString()
          : "Never";

        // Display device status line
        const line = `║ ${alertIcon}${deviceId.padEnd(
          15
        )} ${status} ${connectionState.padEnd(12)} ║`;
        console.log(line.substring(0, 66) + "║");

        // Display last activity if available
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
   * Send a direct method to a specific device
   *
   * Invokes a method on a device through IoT Hub with specified payload
   * Used for remote device management and control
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
   * Get detailed information for a specific device
   *
   * Returns device information, metrics, and online status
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
   * Get summary information for all devices
   *
   * Returns an array of all devices with their status and metrics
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
   * Graceful shutdown of the monitoring service
   *
   * Closes all connections and stops all services cleanly
   */
  async shutdown() {
    logger.info("Shutting down Clean Device Monitoring Service...");
    this.isMonitoring = false;

    // Close IoT Hub client connection
    if (this.iotHubClient) {
      this.iotHubClient.close();
      logger.info("IoT Hub client connection closed");
    }

    // Close metrics server
    if (this.metricsServer) {
      this.metricsServer.close();
      logger.info("Metrics server closed");
    }

    logger.info("Clean Device Monitoring Service shutdown complete");
    process.exit(0);
  }
}

// Create logs directory if it doesn't exist
if (!fs.existsSync("logs")) {
  fs.mkdirSync("logs");
}

// Start the monitoring service if this file is run directly
if (require.main === module) {
  const monitor = new CleanDeviceMonitor();
  monitor.start().catch((error) => {
    console.error("Failed to start monitoring service:", error);
    process.exit(1);
  });
}

module.exports = CleanDeviceMonitor;
