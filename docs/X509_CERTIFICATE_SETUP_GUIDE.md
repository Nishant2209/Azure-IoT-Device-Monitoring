# X.509 Certificate Authentication Setup Guide

This guide walks you through setting up X.509 certificate authentication for your IoT devices with Azure IoT Hub and Device Provisioning Service (DPS).

## 🎯 Overview

X.509 certificate authentication provides stronger security than symmetric keys by using public-key cryptography. This guide covers:

1. **Test Certificate Generation** - For development and testing
2. **Azure Portal Configuration** - Setting up DPS and IoT Hub
3. **Production Certificate Setup** - For production environments
4. **Troubleshooting** - Common issues and solutions

## 🔧 Prerequisites

- Azure subscription with IoT Hub and DPS resources
- OpenSSL installed on your system
- Node.js and npm installed
- Basic understanding of X.509 certificates

### Installing OpenSSL

**Windows:**

```bash
# Download from https://slproweb.com/products/Win32OpenSSL.html
# Or use Chocolatey
choco install openssl
```

**macOS:**

```bash
brew install openssl
```

**Linux (Ubuntu/Debian):**

```bash
sudo apt-get install openssl
```

## 📋 Step 1: Generate Test Certificates

### Option A: Automated Setup (Recommended)

For a complete automated setup that handles existing certificates intelligently:

```bash
# Complete X.509 setup with smart certificate handling
npm run setup-x509
```

This script will:

- ✅ Check if `rootCA.pem` and `rootCA.key` already exist
- 🔄 **If they exist**: Use them to sign new device certificates
- 🏗️ **If they don't exist**: Create complete certificate chain from scratch
- 🔑 Ensure verification key exists
- 📋 Generate certificates with fixed names for config compatibility

### Option B: Manual Certificate Generation

For development and testing, use the certificate generation script directly:

```bash
# Generate test certificates
npm run generate-certs
```

### Option C: Sign Device Certificate with Existing Root CA

If you already have `rootCA.pem` and `rootCA.key` and just need device certificates:

```bash
# Sign device certificate using existing Root CA
npm run sign-certificate [optional-device-id]
```

### Generated Files

All methods create:

- `certificates/rootCA.pem` - Root CA certificate
- `certificates/rootCA.key` - Root CA private key
- `certificates/device-cert.pem` - Device certificate (fixed name for config compatibility)
- `certificates/device-key.pem` - Device private key (fixed name for config compatibility)
- `certificates/verification.key` - For Azure verification

**Note:** The setup script intelligently detects existing Root CA certificates and reuses them, ensuring consistency across certificate generations.

## 🏭 Step 2: Azure Device Provisioning Service (DPS) Configuration

### 2.1 Upload CA Certificate to Device Provisioning Service

1. **Navigate to Device Provisioning Service in Azure Portal**

   - Go to your Device Provisioning Service resource
   - Select **Settings** → **Certificates**

2. **Add Certificate**

   - Click **+ Add**
   - **Certificate Name**: `TestRootCA` (or your preferred name)
   - **Certificate .pem or .cer file**: Upload `certificates/rootCA.pem`
   - Click **Save**

3. **Generate Verification Code**

   - Click on your uploaded certificate
   - Click **Generate Verification Code**
   - Copy the generated verification code (e.g., `A1B2C3D4E5F6...`)

4. **Generate and Upload Verification Certificate**

   ```bash
   # Replace YOUR_VERIFICATION_CODE with the code from Azure
   node scripts/generateVerificationCert.js YOUR_VERIFICATION_CODE
   ```

   - Back in Azure portal, click **Upload Verification Certificate**
   - Upload `certificates/verification.pem`
   - Click **Verify**

5. **Certificate Status**
   - Your certificate should now show status as **Verified** ✅

### 2.2 Link IoT Hub to Device Provisioning Service

1. **Configure Linked IoT Hubs**

   - In your DPS resource, navigate to **Settings** → **Linked IoT hubs**
   - Click **+ Add** if your IoT Hub is not already linked
   - Select your IoT Hub and configure the connection policy
   - Click **Save**

2. **Verify IoT Hub Connection**
   - Ensure your IoT Hub shows as **Connected** in the linked hubs list

## 🔄 Step 3: Configure Device Enrollment

### 3.1 Configure Enrollment Group

1. **Navigate to DPS Resource**

   - Go to your Device Provisioning Service in Azure Portal
   - Select **Settings** → **Manage enrollments**

2. **Create Enrollment Group**
   - Click **+ Add enrollment group**
   - **Group name**: `X509DeviceGroup` (or your preferred name)
   - **Attestation Type**: **Certificate**
   - **Certificate Type**: **CA Certificate**
   - **Primary Certificate**: Select your verified CA certificate from dropdown
   - **IoT Hub hostname**: Select your IoT Hub
   - **Initial Device Twin State**: (Optional) Add any initial properties
   - Click **Save**

### 3.2 Configure Individual Enrollment (Alternative)

If you prefer individual device enrollment:

1. **Add Individual Enrollment**
   - Click **+ Add individual enrollment**
   - **Registration ID**: Must match your device certificate's Common Name (CN)
   - **Attestation Type**: **X.509**
   - **Primary Certificate**: Upload your device certificate (`device-cert.pem`)
   - **IoT Hub hostname**: Select your IoT Hub
   - Click **Save**

## ⚙️ Step 4: Update Application Configuration

Update your `config/config.js` file:

```javascript
module.exports = {
  dps: {
    scopeId: "0ne00XXXXXX", // Your DPS Scope ID
    registrationId: "windows-device-01", // Must match certificate CN
    globalEndpoint: "global.azure-devices-provisioning.net",
    x509: {
      certFile: "./certificates/device-cert.pem", // Fixed filename
      keyFile: "./certificates/device-key.pem", // Fixed filename
      passphrase: "", // Only if private key is encrypted
    },
  },

  security: {
    authType: "x509", // Changed from symmetric_key
    // ... other settings
  },

  mqtt: {
    useWebSockets: true, // Enable MQTT over WebSockets
    webSocketOptions: {
      keepAlive: 240,
      connectTimeout: 60000,
      timeout: 60000,
    },
  },

  // ... rest of your configuration
};
```

## 🚀 Step 5: Test Your Setup

1. **Install Dependencies**

   ```bash
   npm install
   ```

2. **Run Your Device**

   ```bash
   npm run device
   ```

3. **Verify Connection**
   - Check device logs for successful connection
   - Monitor Azure IoT Hub metrics
   - Use Device Explorer or Azure CLI to verify device registration

## 🏢 Production Certificate Setup

For production environments, **DO NOT** use self-signed certificates. Instead:

### Option 1: Use a Commercial CA

1. **Purchase certificates from a trusted CA**

   - DigiCert, GlobalSign, Comodo, etc.
   - Ensure certificates support IoT device authentication

2. **Certificate Requirements**
   - Subject Alternative Name (SAN) with device ID
   - Extended Key Usage: Client Authentication
   - Key length: 2048-bit RSA minimum (4096-bit recommended)

### Option 2: Use Azure IoT Device CA

1. **Azure IoT Hub Device CA**
   - Use Azure's managed certificate service
   - Automatic certificate rotation
   - Integrated with Azure Key Vault

### Option 3: Enterprise PKI Infrastructure

1. **Use your organization's PKI**
   - Issue certificates from internal CA
   - Integrate with existing certificate management
   - Follow your organization's security policies

## 🔒 Security Best Practices

### Certificate Management

1. **Private Key Protection**

   - Store private keys securely (Azure Key Vault, HSM)
   - Never commit private keys to source control
   - Use encrypted private keys when possible

2. **Certificate Rotation**

   - Implement automatic certificate renewal
   - Monitor certificate expiration dates
   - Have rollback procedures for certificate updates

3. **Access Control**
   - Limit access to certificate files
   - Use proper file permissions (600 for private keys)
   - Audit certificate access and usage

### Network Security

1. **Use MQTT over WebSockets (WSS)**

   - Encrypted communication channel
   - Better firewall compatibility
   - Works through corporate proxies

2. **Certificate Validation**
   - Verify certificate chain
   - Check certificate revocation status
   - Validate certificate dates and usage

## 🐛 Troubleshooting

### Common Issues

1. **"Certificate not found" Error**

   ```
   Solution: Check file paths in config.js
   Verify certificates exist in the specified locations
   ```

2. **"Authentication failed" Error**

   ```
   Solution: Ensure device registration ID matches certificate CN
   Verify certificate is properly signed by uploaded CA
   Check certificate is not expired
   ```

3. **"Connection refused" Error**

   ```
   Solution: Verify IoT Hub hostname is correct
   Check DPS scope ID and registration ID
   Ensure enrollment group/individual enrollment is active
   ```

4. **"Certificate verification failed"**
   ```
   Solution: Upload and verify CA certificate in IoT Hub
   Ensure certificate chain is complete
   Check certificate format (PEM)
   ```

### Debug Commands

```bash
# Verify certificate information
openssl x509 -in certificates/device-cert.pem -text -noout

# Check certificate chain
openssl verify -CAfile certificates/rootCA.pem certificates/device-cert.pem

# Test certificate and key match
openssl x509 -noout -modulus -in certificates/device-cert.pem | openssl md5
openssl rsa -noout -modulus -in certificates/device-key.pem | openssl md5
```

### Enable Debug Logging

Update your `config.js`:

```javascript
security: {
  logLevel: "debug", // Enable debug logging
  // ... other settings
}
```

## 📚 Additional Resources

- [Azure IoT Hub X.509 CA certificates](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-x509ca-overview)
- [Device Provisioning Service X.509 certificates](https://docs.microsoft.com/en-us/azure/iot-dps/concepts-x509-attestation)
- [IoT Hub security best practices](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-security-best-practices)
- [X.509 certificate primer](https://docs.microsoft.com/en-us/azure/iot-hub/iot-hub-x509ca-concept)

## 🆘 Support

If you encounter issues:

1. Check the troubleshooting section above
2. Review Azure IoT Hub and DPS logs
3. Verify your configuration matches this guide
4. Ensure all certificates are valid and properly formatted

---

**⚠️ Important Security Note**: The test certificates generated by this guide are for development and testing only. Never use self-signed certificates in production environments. Always use certificates from a trusted Certificate Authority for production deployments.
