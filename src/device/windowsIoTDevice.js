/**
 * Enterprise-grade Windows IoT Device Client
 * Features: DPS provisioning, system metrics, security, error handling
 */

const { Client, Message } = require("azure-iot-device");
const { MqttWs } = require("azure-iot-device-mqtt");
const { ProvisioningDeviceClient } = require("azure-iot-provisioning-device");
const {
  MqttWs: ProvisioningMqttWs,
} = require("azure-iot-provisioning-device-mqtt");
const { X509Security } = require("azure-iot-security-x509");
const fs = require("fs");
const path = require("path");
const winston = require("winston");
const os = require("os");
const si = require("systeminformation");
const cron = require("node-cron");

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

// Configure Winston logger
const logger = winston.createLogger({
  level: config.security.logLevel,
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: "windows-iot-device" },
  transports: [
    new winston.transports.File({ filename: "logs/error.log", level: "error" }),
    new winston.transports.File({ filename: "logs/combined.log" }),
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.simple()
      ),
    }),
  ],
});

class WindowsIoTDevice {
  constructor() {
    this.client = null;
    this.isConnected = false;
    this.telemetryInterval = null;
    this.heartbeatInterval = null;
    this.deviceInfo = null;
    this.connectionRetryCount = 0;
    this.startTime = new Date();

    // Graceful shutdown handling
    process.on("SIGINT", () => this.shutdown());
    process.on("SIGTERM", () => this.shutdown());
  }

  /**
   * Initialize and start the IoT device
   */
  async start() {
    try {
      logger.info("Starting Windows IoT Device...");

      // Collect initial device information
      await this.collectDeviceInfo();

      // Provision device using DPS
      const connectionInfo = await this.provisionDevice();

      // Connect to IoT Hub
      await this.connectToIoTHub(connectionInfo);

      // Start telemetry and heartbeat
      this.startTelemetry();
      this.startHeartbeat();

      // Setup device twin and direct methods
      this.setupDeviceTwin();
      this.setupDirectMethods();

      logger.info("Windows IoT Device started successfully");
    } catch (error) {
      logger.error("Failed to start IoT device:", error);
      await this.handleConnectionError();
    }
  }

  /**
   * Provision device using Azure DPS
   */
  async provisionDevice() {
    return new Promise((resolve, reject) => {
      logger.info("Provisioning device with DPS using X.509 certificates...");

      // Read X.509 certificate and private key
      let cert, key;
      try {
        const certPath = path.resolve(config.dps.x509.certFile);
        const keyPath = path.resolve(config.dps.x509.keyFile);

        cert = fs.readFileSync(certPath, "utf8");
        key = fs.readFileSync(keyPath, "utf8");

        logger.info(`Certificate loaded from: ${certPath}`);
        logger.info(`Private key loaded from: ${keyPath}`);
      } catch (error) {
        logger.error("Failed to load X.509 certificate or key:", error);
        reject(error);
        return;
      }

      // Create X509 certificate object with cert and key
      const x509Certificate = {
        cert: cert,
        key: key,
        passphrase: config.dps.x509.passphrase,
      };

      const securityClient = new X509Security(
        this.registrationId,
        x509Certificate
      );

      logger.info("X509Security client created successfully");

      const provisioningTransport = new ProvisioningMqttWs();

      // Set certificate options for the transport
      provisioningTransport.setTransportOptions({
        cert: cert,
        key: key,
        passphrase: config.dps.x509.passphrase,
      });

      const provisioningClient = ProvisioningDeviceClient.create(
        config.dps.globalEndpoint,
        config.dps.scopeId,
        provisioningTransport,
        securityClient
      );

      logger.info("Provisioning client created successfully");

      // Add device information to registration
      provisioningClient.setProvisioningPayload({
        deviceInfo: this.deviceInfo,
        timestamp: new Date().toISOString(),
      });

      logger.info("Starting DPS registration...");

      provisioningClient.register((err, result) => {
        if (err) {
          logger.error("DPS registration failed:", err);
          reject(err);
        } else {
          logger.info("DPS registration successful:", {
            deviceId: result.deviceId,
            assignedHub: result.assignedHub,
            status: result.status,
          });

          const connectionString = `HostName=${result.assignedHub};DeviceId=${result.deviceId};x509=true`;
          resolve({ connectionString, cert, key });
        }
      });
    });
  }

  /**
   * Connect to IoT Hub
   */
  async connectToIoTHub(connectionInfo) {
    return new Promise((resolve, reject) => {
      const { connectionString, cert, key } = connectionInfo;

      // Create client with MQTT over WebSockets and X.509 authentication
      this.client = Client.fromConnectionString(connectionString, MqttWs);

      // Set X.509 certificate options
      this.client.setOptions({
        cert: cert,
        key: key,
        passphrase: config.dps.x509.passphrase,
        ...config.mqtt.webSocketOptions,
      });

      // Skip retry policy configuration for now - use default
      // this.client.setRetryPolicy() will use default retry policy

      // Setup connection event handlers
      this.client.on("connect", () => {
        this.isConnected = true;
        this.connectionRetryCount = 0;
        logger.info("Connected to IoT Hub");
        resolve();
      });

      this.client.on("disconnect", () => {
        this.isConnected = false;
        logger.warn("Disconnected from IoT Hub");
        this.handleConnectionError();
      });

      this.client.on("error", (err) => {
        logger.error("IoT Hub client error:", err);
        this.handleConnectionError();
      });

      // Open connection
      this.client.open((err) => {
        if (err) {
          logger.error("Failed to connect to IoT Hub:", err);
          reject(err);
        }
      });
    });
  }

  /**
   * Collect comprehensive Windows device information
   */
  async collectDeviceInfo() {
    try {
      const [cpu, mem, osInfo, system, networkInterfaces, disk] =
        await Promise.all([
          si.cpu(),
          si.mem(),
          si.osInfo(),
          si.system(),
          si.networkInterfaces(),
          si.diskLayout(),
        ]);

      // Set dynamic device ID and registration ID based on system serial number
      this.systemSerial = system.serial || system.uuid || os.hostname();
      this.deviceId = `device-${this.systemSerial}`;
      this.registrationId = this.deviceId;

      logger.info(`System Serial Number: ${this.systemSerial}`);
      logger.info(`Dynamic Device ID: ${this.deviceId}`);
      logger.info(`Registration ID: ${this.registrationId}`);

      this.deviceInfo = {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        release: os.release(),
        uptime: os.uptime(),
        cpu: {
          manufacturer: cpu.manufacturer,
          brand: cpu.brand,
          cores: cpu.cores,
          physicalCores: cpu.physicalCores,
          speed: cpu.speed,
        },
        memory: {
          total: mem.total,
          available: mem.available,
        },
        os: {
          distro: osInfo.distro,
          release: osInfo.release,
          codename: osInfo.codename,
          kernel: osInfo.kernel,
          arch: osInfo.arch,
        },
        system: {
          manufacturer: system.manufacturer,
          model: system.model,
          version: system.version,
          serial: system.serial,
          uuid: system.uuid,
        },
        network: networkInterfaces.map((iface) => ({
          iface: iface.iface,
          type: iface.type,
          mac: iface.mac,
          ip4: iface.ip4,
          ip6: iface.ip6,
        })),
        storage: disk.map((d) => ({
          type: d.type,
          name: d.name,
          size: d.size,
          vendor: d.vendor,
        })),
      };

      logger.info("Device information collected successfully");
    } catch (error) {
      logger.error("Failed to collect device information:", error);
      throw error;
    }
  }

  /**
   * Start sending telemetry data
   */
  startTelemetry() {
    this.telemetryInterval = setInterval(async () => {
      if (!this.isConnected) return;

      try {
        const telemetryData = await this.collectTelemetryData();
        const message = new Message(JSON.stringify(telemetryData));

        // Add message properties
        message.properties.add("messageType", "telemetry");
        message.properties.add("deviceId", this.deviceId);
        message.properties.add("timestamp", new Date().toISOString());

        this.client.sendEvent(message, (err) => {
          if (err) {
            logger.error("Failed to send telemetry:", err);
          } else {
            logger.debug("Telemetry sent successfully");
          }
        });
      } catch (error) {
        logger.error("Error collecting telemetry data:", error);
      }
    }, config.device.telemetryIntervalMs);

    logger.info(
      `Telemetry started with ${config.device.telemetryIntervalMs}ms interval`
    );
  }

  /**
   * Start sending heartbeat messages
   */
  startHeartbeat() {
    this.heartbeatInterval = setInterval(() => {
      if (!this.isConnected) return;

      const heartbeatData = {
        deviceId: this.deviceId,
        status: "online",
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        deviceUptime: os.uptime(),
      };

      const message = new Message(JSON.stringify(heartbeatData));
      message.properties.add("messageType", "heartbeat");
      message.properties.add("deviceId", config.device.deviceId);

      this.client.sendEvent(message, (err) => {
        if (err) {
          logger.error("Failed to send heartbeat:", err);
        } else {
          logger.debug("Heartbeat sent successfully");
        }
      });
    }, config.device.heartbeatIntervalMs);

    logger.info(
      `Heartbeat started with ${config.device.heartbeatIntervalMs}ms interval`
    );
  }

  /**
   * Collect real-time telemetry data
   */
  async collectTelemetryData() {
    const [
      cpu,
      mem,
      currentLoad,
      processes,
      networkStats,
      fsSize,
      temperature,
    ] = await Promise.all([
      si.cpu(),
      si.mem(),
      si.currentLoad(),
      si.processes(),
      si.networkStats(),
      si.fsSize(),
      si.cpuTemperature().catch(() => ({ main: null })), // Temperature might not be available
    ]);

    return {
      timestamp: new Date().toISOString(),
      deviceId: this.deviceId,
      system: {
        uptime: os.uptime(),
        loadAverage: os.loadavg(),
        freeMemory: os.freemem(),
        totalMemory: os.totalmem(),
        cpuUsage: currentLoad.currentLoad,
        memoryUsage: ((mem.total - mem.available) / mem.total) * 100,
        processes: processes.all,
        temperature: temperature.main,
      },
      network: networkStats.map((stat) => ({
        iface: stat.iface,
        rx_bytes: stat.rx_bytes,
        tx_bytes: stat.tx_bytes,
        rx_errors: stat.rx_errors,
        tx_errors: stat.tx_errors,
      })),
      storage: fsSize.map((fs) => ({
        fs: fs.fs,
        type: fs.type,
        size: fs.size,
        used: fs.used,
        available: fs.available,
        use: fs.use,
      })),
    };
  }

  /**
   * Setup Device Twin functionality
   */
  setupDeviceTwin() {
    if (!config.security.enableDeviceTwin) return;

    this.client.getTwin((err, twin) => {
      if (err) {
        logger.error("Failed to get device twin:", err);
        return;
      }

      // Report device properties
      twin.properties.reported.update(
        {
          deviceInfo: this.deviceInfo,
          startTime: this.startTime,
          version: require("../../package.json").version,
          status: "running",
        },
        (err) => {
          if (err) {
            logger.error("Failed to update reported properties:", err);
          } else {
            logger.info("Device twin reported properties updated");
          }
        }
      );

      // Handle desired property updates
      twin.on("properties.desired", (delta) => {
        logger.info("Desired properties update received:", delta);

        if (delta.telemetryInterval) {
          this.updateTelemetryInterval(delta.telemetryInterval);
        }

        if (delta.logLevel) {
          logger.level = delta.logLevel;
          logger.info(`Log level updated to: ${delta.logLevel}`);
        }
      });
    });
  }

  /**
   * Setup Direct Methods
   */
  setupDirectMethods() {
    if (!config.security.enableDirectMethods) return;

    // Reboot method
    this.client.onDeviceMethod("reboot", (request, response) => {
      logger.info("Reboot method invoked:", request.payload);

      const delay = request.payload?.delay || 5000;

      setTimeout(() => {
        logger.info("Rebooting device...");
        process.exit(0);
      }, delay);

      response.send(200, {
        result: `Device will reboot in ${delay}ms`,
        timestamp: new Date().toISOString(),
      });
    });

    // Get device info method
    this.client.onDeviceMethod("getDeviceInfo", (request, response) => {
      logger.info("GetDeviceInfo method invoked");

      response.send(200, {
        deviceInfo: this.deviceInfo,
        status: this.isConnected ? "connected" : "disconnected",
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
      });
    });

    // Update configuration method
    this.client.onDeviceMethod("updateConfig", (request, response) => {
      logger.info("UpdateConfig method invoked:", request.payload);

      try {
        const { telemetryInterval, logLevel } = request.payload;

        if (telemetryInterval) {
          this.updateTelemetryInterval(telemetryInterval);
        }

        if (logLevel) {
          logger.level = logLevel;
        }

        response.send(200, {
          result: "Configuration updated successfully",
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        logger.error("Failed to update configuration:", error);
        response.send(500, {
          error: "Failed to update configuration",
          message: error.message,
        });
      }
    });

    logger.info("Direct methods registered successfully");
  }

  /**
   * Update telemetry interval
   */
  updateTelemetryInterval(newInterval) {
    if (this.telemetryInterval) {
      clearInterval(this.telemetryInterval);
    }

    config.device.telemetryIntervalMs = newInterval;
    this.startTelemetry();

    logger.info(`Telemetry interval updated to: ${newInterval}ms`);
  }

  /**
   * Handle connection errors with retry logic
   */
  async handleConnectionError() {
    if (this.connectionRetryCount >= config.security.connectionRetryAttempts) {
      logger.error("Maximum connection retry attempts reached. Shutting down.");
      process.exit(1);
    }

    this.connectionRetryCount++;
    const delay =
      config.security.connectionRetryDelayMs * this.connectionRetryCount;

    logger.warn(
      `Connection error. Retrying in ${delay}ms (attempt ${this.connectionRetryCount}/${config.security.connectionRetryAttempts})`
    );

    setTimeout(() => {
      this.start().catch((error) => {
        logger.error("Retry failed:", error);
      });
    }, delay);
  }

  /**
   * Graceful shutdown
   */
  async shutdown() {
    logger.info("Shutting down Windows IoT Device...");

    // Clear intervals
    if (this.telemetryInterval) clearInterval(this.telemetryInterval);
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);

    // Send offline status
    if (this.client && this.isConnected) {
      const offlineMessage = {
        deviceId: this.deviceId,
        status: "offline",
        timestamp: new Date().toISOString(),
        reason: "graceful_shutdown",
      };

      const message = new Message(JSON.stringify(offlineMessage));
      message.properties.add("messageType", "status");

      await new Promise((resolve) => {
        this.client.sendEvent(message, () => resolve());
      });

      // Close connection
      await new Promise((resolve) => {
        this.client.close(() => resolve());
      });
    }

    logger.info("Windows IoT Device shutdown complete");
    process.exit(0);
  }
}

// Create logs directory if it doesn't exist
if (!fs.existsSync("logs")) {
  fs.mkdirSync("logs");
}

// Start the device
const device = new WindowsIoTDevice();
device.start().catch((error) => {
  console.error("Failed to start device:", error);
  process.exit(1);
});

module.exports = WindowsIoTDevice;
