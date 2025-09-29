# Certificate Signing Guide

This guide shows you how to use your existing `rootCA.pem` file to sign device certificates for IoT authentication.

## 🎯 Overview

You can sign device certificates using your existing Root CA certificate in two ways:

1. **Automated Script** - Use the provided Node.js script
2. **Manual OpenSSL Commands** - Step-by-step manual process

## 🔧 Prerequisites

- OpenSSL installed on your system
- Existing `rootCA.pem` and `rootCA.key` files in the `certificates/` folder
- Node.js (for automated script)

## 🚀 Method 1: Automated Script (Recommended)

### Basic Usage

```bash
# Sign a certificate with auto-generated device ID
node scripts/signDeviceCertificate.js

# Sign a certificate with specific device ID
node scripts/signDeviceCertificate.js my-custom-device-01
```

### What the Script Does

1. ✅ Verifies that `rootCA.pem` and `rootCA.key` exist
2. 🔍 Determines device ID (provided, system-based, or fallback)
3. 🔑 Generates a new private key for the device
4. 📝 Creates a Certificate Signing Request (CSR)
5. ✍️ Signs the certificate using your Root CA
6. 🧹 Cleans up temporary files
7. ✅ Verifies the signed certificate

### Generated Files

The script creates:

- `device-cert.pem` - The signed device certificate (fixed name for config compatibility)
- `device-key.pem` - The device private key (fixed name for config compatibility)

## 🔨 Method 2: Manual OpenSSL Commands

### Step 1: Verify Root CA Files

```bash
# Navigate to certificates directory
cd certificates

# Verify Root CA certificate exists and is valid
openssl x509 -in rootCA.pem -text -noout

# Check Root CA private key
openssl rsa -in rootCA.key -check -noout
```

### Step 2: Generate Device Private Key

```bash
# Generate a 4096-bit RSA private key for your device
openssl genrsa -out device-key.pem 4096
```

### Step 3: Create Certificate Signing Request (CSR)

```bash
# Create CSR with device information
# Replace "my-device-01" with your actual device ID
openssl req -new -key device-key.pem -out device.csr \
  -subj "/C=US/ST=CA/L=San Francisco/O=IoT Company/OU=IoT Division/CN=my-device-01"
```

**Important:** The CN (Common Name) field should match your device ID/registration ID.

### Step 4: Sign the Certificate

```bash
# Sign the device certificate using your Root CA
openssl x509 -req -days 365 -in device.csr \
  -CA rootCA.pem -CAkey rootCA.key -CAcreateserial \
  -out device-cert.pem
```

### Step 5: Verify the Signed Certificate

```bash
# Verify the certificate was signed correctly
openssl verify -CAfile rootCA.pem device-cert.pem

# Display certificate details
openssl x509 -in device-cert.pem -text -noout
```

### Step 6: Clean Up

```bash
# Remove the temporary CSR file
rm device.csr
```

## 📋 Certificate Information Commands

### View Certificate Details

```bash
# View certificate subject and issuer
openssl x509 -in device-cert.pem -noout -subject -issuer

# View certificate validity dates
openssl x509 -in device-cert.pem -noout -dates

# View full certificate details
openssl x509 -in device-cert.pem -text -noout
```

### Verify Certificate Chain

```bash
# Verify device certificate against Root CA
openssl verify -CAfile rootCA.pem device-cert.pem

# Check if private key matches certificate
openssl x509 -noout -modulus -in device-cert.pem | openssl md5
openssl rsa -noout -modulus -in device-key.pem | openssl md5
# The MD5 hashes should match
```

## 🔄 Batch Certificate Generation

### Generate Multiple Device Certificates

Create a script to generate certificates for multiple devices:

```bash
#!/bin/bash
# batch-sign-certificates.sh

DEVICES=("device-01" "device-02" "device-03" "sensor-alpha" "sensor-beta")

for device in "${DEVICES[@]}"; do
    echo "Generating certificate for: $device"
    node scripts/signDeviceCertificate.js $device
    echo "✅ Certificate generated for $device"
    echo "---"
done
```

### PowerShell Version (Windows)

```powershell
# batch-sign-certificates.ps1

$devices = @("device-01", "device-02", "device-03", "sensor-alpha", "sensor-beta")

foreach ($device in $devices) {
    Write-Host "Generating certificate for: $device"
    node scripts/signDeviceCertificate.js $device
    Write-Host "✅ Certificate generated for $device"
    Write-Host "---"
}
```

## 🔧 Configuration Update

After generating certificates, update your `config/config.js`:

```javascript
module.exports = {
  dps: {
    scopeId: "0ne00XXXXXX", // Your DPS Scope ID
    registrationId: "my-device-01", // Must match certificate CN
    globalEndpoint: "global.azure-devices-provisioning.net",
    x509: {
      certFile: "./certificates/device-cert.pem",
      keyFile: "./certificates/device-key.pem",
      passphrase: "", // Only if private key is encrypted
    },
  },

  security: {
    authType: "x509",
    // ... other settings
  },

  // ... rest of configuration
};
```

## 🔒 Security Best Practices

### File Permissions

Set appropriate file permissions for security:

```bash
# Linux/macOS
chmod 600 certificates/*.key  # Private keys - owner read/write only
chmod 644 certificates/*.pem  # Certificates - owner read/write, others read

# Windows (PowerShell as Administrator)
icacls certificates\*.key /inheritance:d /grant:r "%USERNAME%:F" /remove "Everyone" "Users" "Authenticated Users"
```

### Private Key Protection

1. **Never commit private keys to version control**
2. **Use encrypted private keys for production**
3. **Store private keys securely (Azure Key Vault, HSM)**
4. **Implement key rotation policies**

### Certificate Management

1. **Monitor certificate expiration dates**
2. **Implement automated renewal processes**
3. **Keep certificate revocation lists updated**
4. **Audit certificate usage regularly**

## 🐛 Troubleshooting

### Common Issues

#### "unable to load certificate" Error

```bash
# Check certificate format
file certificates/device-cert.pem
# Should show: "PEM certificate"

# Verify certificate syntax
openssl x509 -in certificates/device-cert.pem -noout
```

#### "unable to load private key" Error

```bash
# Check private key format
file certificates/device-key.pem
# Should show: "PEM RSA private key"

# Test private key
openssl rsa -in certificates/device-key.pem -check -noout
```

#### Certificate Verification Fails

```bash
# Check certificate chain
openssl verify -CAfile certificates/rootCA.pem certificates/device-cert.pem

# If it fails, check:
# 1. Root CA certificate is valid
# 2. Device certificate was signed by the correct CA
# 3. Certificate dates are valid
```

#### "Certificate and private key do not match"

```bash
# Compare modulus of certificate and key
openssl x509 -noout -modulus -in device-cert.pem | openssl md5
openssl rsa -noout -modulus -in device-key.pem | openssl md5
# MD5 hashes should be identical
```

### Debug Commands

```bash
# Enable OpenSSL verbose output
export OPENSSL_CONF=/dev/null
openssl x509 -req -days 365 -in device.csr \
  -CA rootCA.pem -CAkey rootCA.key -CAcreateserial \
  -out device-cert.pem -verbose

# Check certificate extensions
openssl x509 -in device-cert.pem -text -noout | grep -A 10 "X509v3 extensions"
```

## 📚 Additional Resources

- [OpenSSL Certificate Authority Guide](https://www.openssl.org/docs/man1.1.1/man1/openssl-ca.html)
- [Azure IoT Hub X.509 Certificates](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-x509ca-overview)
- [X.509 Certificate Best Practices](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-security-best-practices)

---

**⚠️ Security Note:** Always use proper certificate management practices in production. The examples in this guide are for development and testing purposes. For production deployments, consider using Hardware Security Modules (HSMs) and professional certificate management solutions.
