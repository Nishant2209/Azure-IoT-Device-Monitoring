// Configuration template - Copy this to config.js and fill in your values
module.exports = {
  // Azure Device Provisioning Service (DPS) Configuration
  dps: {
    scopeId: "your_dps_scope_id_here",
    registrationId: "your_device_registration_id_here",
    symmetricKey: "your_device_symmetric_key_here",
    globalEndpoint: "global.azure-devices-provisioning.net",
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
  },

  // Monitoring Configuration
  monitoring: {
    refreshIntervalMs: 10000,
    enableRealTimeMonitoring: true,
  },
};

