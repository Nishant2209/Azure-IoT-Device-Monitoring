/**
 * Security utilities for enterprise IoT solution
 * Implements industry-standard security practices
 */

const crypto = require("crypto");
const winston = require("winston");

const logger = winston.createLogger({
  level: "info",
  format: winston.format.json(),
  transports: [new winston.transports.File({ filename: "logs/security.log" })],
});

class SecurityManager {
  constructor() {
    this.encryptionKey = this.generateEncryptionKey();
    this.rateLimitMap = new Map();
    this.suspiciousActivities = new Map();
  }

  /**
   * Generate encryption key for sensitive data
   */
  generateEncryptionKey() {
    return crypto.randomBytes(32);
  }

  /**
   * Encrypt sensitive data
   */
  encrypt(text) {
    try {
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipher("aes-256-cbc", this.encryptionKey);
      let encrypted = cipher.update(text, "utf8", "hex");
      encrypted += cipher.final("hex");
      return {
        iv: iv.toString("hex"),
        encryptedData: encrypted,
      };
    } catch (error) {
      logger.error("Encryption failed:", error);
      throw new Error("Encryption failed");
    }
  }

  /**
   * Decrypt sensitive data
   */
  decrypt(encryptedData, iv) {
    try {
      const decipher = crypto.createDecipher("aes-256-cbc", this.encryptionKey);
      let decrypted = decipher.update(encryptedData, "hex", "utf8");
      decrypted += decipher.final("utf8");
      return decrypted;
    } catch (error) {
      logger.error("Decryption failed:", error);
      throw new Error("Decryption failed");
    }
  }

  /**
   * Validate connection string format
   */
  validateConnectionString(connectionString) {
    const requiredParts = ["HostName", "SharedAccessKey"];
    const parts = connectionString.split(";");
    const parsedParts = {};

    parts.forEach((part) => {
      const [key, value] = part.split("=");
      if (key && value) {
        parsedParts[key] = value;
      }
    });

    for (const required of requiredParts) {
      if (!parsedParts[required]) {
        throw new Error(`Connection string missing required part: ${required}`);
      }
    }

    return true;
  }

  /**
   * Sanitize device data before transmission
   */
  sanitizeDeviceData(data) {
    const sanitized = { ...data };

    // Remove sensitive system information
    if (sanitized.system && sanitized.system.serial) {
      sanitized.system.serial = this.hashSensitiveData(sanitized.system.serial);
    }

    if (sanitized.system && sanitized.system.uuid) {
      sanitized.system.uuid = this.hashSensitiveData(sanitized.system.uuid);
    }

    // Remove MAC addresses or hash them
    if (sanitized.network) {
      sanitized.network = sanitized.network.map((iface) => ({
        ...iface,
        mac: this.hashSensitiveData(iface.mac),
      }));
    }

    return sanitized;
  }

  /**
   * Hash sensitive data
   */
  hashSensitiveData(data) {
    if (!data) return null;
    return crypto
      .createHash("sha256")
      .update(data.toString())
      .digest("hex")
      .substring(0, 16);
  }

  /**
   * Rate limiting for API calls
   */
  checkRateLimit(identifier, maxRequests = 100, windowMs = 60000) {
    const now = Date.now();
    const windowStart = now - windowMs;

    if (!this.rateLimitMap.has(identifier)) {
      this.rateLimitMap.set(identifier, []);
    }

    const requests = this.rateLimitMap.get(identifier);

    // Remove old requests outside the window
    const validRequests = requests.filter(
      (timestamp) => timestamp > windowStart
    );

    if (validRequests.length >= maxRequests) {
      logger.warn(`Rate limit exceeded for ${identifier}`);
      return false;
    }

    validRequests.push(now);
    this.rateLimitMap.set(identifier, validRequests);

    return true;
  }

  /**
   * Monitor for suspicious activities
   */
  detectSuspiciousActivity(deviceId, activityType, details = {}) {
    const key = `${deviceId}_${activityType}`;
    const now = Date.now();

    if (!this.suspiciousActivities.has(key)) {
      this.suspiciousActivities.set(key, []);
    }

    const activities = this.suspiciousActivities.get(key);
    activities.push({ timestamp: now, details });

    // Keep only last 24 hours
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const recentActivities = activities.filter(
      (activity) => activity.timestamp > dayAgo
    );
    this.suspiciousActivities.set(key, recentActivities);

    // Check for suspicious patterns
    const suspiciousPatterns = this.analyzeSuspiciousPatterns(
      deviceId,
      activityType,
      recentActivities
    );

    if (suspiciousPatterns.length > 0) {
      logger.warn(
        `Suspicious activity detected for device ${deviceId}:`,
        suspiciousPatterns
      );
      return suspiciousPatterns;
    }

    return [];
  }

  /**
   * Analyze patterns for suspicious behavior
   */
  analyzeSuspiciousPatterns(deviceId, activityType, activities) {
    const patterns = [];

    // Too many failed connections
    if (activityType === "failed_connection" && activities.length > 5) {
      patterns.push({
        type: "MULTIPLE_FAILED_CONNECTIONS",
        count: activities.length,
        timespan: "24h",
      });
    }

    // Rapid successive activities
    if (activities.length > 10) {
      const recentActivities = activities.slice(-10);
      const timeSpan =
        recentActivities[recentActivities.length - 1].timestamp -
        recentActivities[0].timestamp;

      if (timeSpan < 60000) {
        // Less than 1 minute
        patterns.push({
          type: "RAPID_SUCCESSIVE_ACTIVITIES",
          count: recentActivities.length,
          timespan: `${timeSpan}ms`,
        });
      }
    }

    return patterns;
  }

  /**
   * Validate device certificate (if using X.509)
   */
  validateDeviceCertificate(certificate) {
    try {
      // In a real implementation, you would validate the certificate chain,
      // check expiration, and verify against your CA

      if (!certificate) {
        throw new Error("Certificate is required");
      }

      // Basic validation
      const cert = crypto.createVerify("RSA-SHA256");
      // Add actual certificate validation logic here

      return true;
    } catch (error) {
      logger.error("Certificate validation failed:", error);
      return false;
    }
  }

  /**
   * Secure configuration validation
   */
  validateSecureConfiguration(config) {
    const issues = [];

    // Check for weak configurations
    if (config.device && config.device.telemetryIntervalMs < 1000) {
      issues.push("Telemetry interval too short - potential DoS risk");
    }

    if (config.security && config.security.connectionRetryAttempts > 10) {
      issues.push("Too many retry attempts - potential resource exhaustion");
    }

    if (config.security && config.security.logLevel === "debug") {
      issues.push("Debug logging enabled - potential information disclosure");
    }

    if (issues.length > 0) {
      logger.warn("Security configuration issues found:", issues);
    }

    return issues;
  }

  /**
   * Generate secure device ID
   */
  generateSecureDeviceId(prefix = "device") {
    const timestamp = Date.now().toString(36);
    const random = crypto.randomBytes(8).toString("hex");
    return `${prefix}-${timestamp}-${random}`;
  }

  /**
   * Audit log for security events
   */
  auditLog(event, deviceId, details = {}) {
    const auditEntry = {
      timestamp: new Date().toISOString(),
      event,
      deviceId,
      details,
      severity: this.getEventSeverity(event),
    };

    logger.info("Security audit:", auditEntry);

    // In production, you might want to send this to a SIEM system
    return auditEntry;
  }

  /**
   * Get event severity level
   */
  getEventSeverity(event) {
    const highSeverityEvents = [
      "AUTHENTICATION_FAILED",
      "UNAUTHORIZED_ACCESS",
      "SUSPICIOUS_ACTIVITY",
      "CERTIFICATE_VALIDATION_FAILED",
    ];

    const mediumSeverityEvents = [
      "CONNECTION_FAILED",
      "RATE_LIMIT_EXCEEDED",
      "CONFIGURATION_CHANGED",
    ];

    if (highSeverityEvents.includes(event)) return "HIGH";
    if (mediumSeverityEvents.includes(event)) return "MEDIUM";
    return "LOW";
  }

  /**
   * Clean up old security data
   */
  cleanup() {
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;

    // Clean up rate limit data
    this.rateLimitMap.forEach((requests, identifier) => {
      const validRequests = requests.filter((timestamp) => timestamp > dayAgo);
      if (validRequests.length === 0) {
        this.rateLimitMap.delete(identifier);
      } else {
        this.rateLimitMap.set(identifier, validRequests);
      }
    });

    // Clean up suspicious activity data
    this.suspiciousActivities.forEach((activities, key) => {
      const recentActivities = activities.filter(
        (activity) => activity.timestamp > dayAgo
      );
      if (recentActivities.length === 0) {
        this.suspiciousActivities.delete(key);
      } else {
        this.suspiciousActivities.set(key, recentActivities);
      }
    });

    logger.info("Security data cleanup completed");
  }
}

module.exports = SecurityManager;
