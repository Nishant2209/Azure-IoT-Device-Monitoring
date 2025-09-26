// Configuration template - Copy this to config.js and fill in your values
module.exports = {
  // Azure Device Provisioning Service (DPS) Configuration
  dps: {
    scopeId: "your_dps_scope_id_here",
    registrationId: "your_device_registration_id_here",
    globalEndpoint: "global.azure-devices-provisioning.net",
    // X.509 Certificate Configuration
    x509: {
      certFile: "./certificates/device-cert.pem",
      keyFile: "./certificates/device-key.pem",
      passphrase: "your_cert_passphrase_if_any", // Optional, only if private key is encrypted
    },
  },

  // IoT Hub Service Configuration (for monitoring)
  iotHub: {
    connectionString:
      "HostName=your-iot-hub.azure-devices.net;SharedAccessKeyName=service;SharedAccessKey=your_service_key_here",
  },

  // Device Configuration
  device: {
    deviceId: "windows-device-01",
    telemetryIntervalMs: 30000,
    heartbeatIntervalMs: 60000,
  },

  // Security Configuration
  security: {
    logLevel: "info",
    enableDeviceTwin: true,
    enableDirectMethods: true,
    connectionRetryAttempts: 5,
    connectionRetryDelayMs: 5000,
    // Authentication type: "x509" or "symmetric_key"
    authType: "x509",
  },

  // MQTT Configuration
  mqtt: {
    // Use MQTT over WebSockets instead of direct MQTT
    useWebSockets: true,
    // WebSocket specific options
    webSocketOptions: {
      keepAlive: 240,
      connectTimeout: 60000,
      timeout: 60000,
    },
  },

  // Monitoring Configuration
  monitoring: {
    refreshIntervalMs: 10000,
    enableRealTimeMonitoring: true,
    enableMetricsEndpoint: false,
    metricsPort: 3001,
  },
};
