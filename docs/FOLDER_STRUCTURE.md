# 📁 **Project Folder Structure**

This document outlines the organized folder structure of the Enterprise IoT Solution.

## **🏗️ Directory Overview**

```
IoT Hub/
├── 📁 src/                          # Source code
│   ├── 📁 device/                   # Device-related components
│   │   ├── windowsIoTDevice.js      # Main Windows IoT device client
│   │   └── simulateDevice.js        # Simple device simulator
│   ├── 📁 monitoring/               # Monitoring and dashboard
│   │   └── deviceMonitor.js         # Enterprise device monitor with dashboard
│   ├── 📁 consumers/                # Event processing consumers
│   │   └── eventHubConsumer.js      # Enterprise Event Hub consumer
│   └── 📁 utils/                    # Utility modules
│       └── security.js              # Security utilities (encryption, sanitization)
├── 📁 config/                       # Configuration files
│   ├── config.js                    # Main configuration (user-specific)
│   └── config.template.js           # Configuration template
├── 📁 docs/                         # Documentation
│   ├── README.md                    # Main project documentation
│   ├── EVENT_HUB_SETUP_GUIDE.md     # Event Hub integration guide
│   ├── QUICK_START.md               # Quick start guide
│   └── FOLDER_STRUCTURE.md          # This file
├── 📁 scripts/                      # Utility scripts
│   ├── setup.js                     # Project setup script
│   ├── demo.js                      # Demo script
│   └── direactMethodInvoke.js       # Direct method invocation script
├── 📁 tests/                        # Test files
│   └── test-eventhub.js             # Event Hub integration tests
├── 📁 logs/                         # Log files (auto-generated)
│   ├── device.log                   # Device logs
│   ├── monitor.log                  # Monitor logs
│   └── error.log                    # Error logs
├── 📁 node_modules/                 # Dependencies (auto-generated)
├── package.json                     # Project configuration and scripts
├── package-lock.json               # Dependency lock file
└── .gitignore                       # Git ignore rules
```

## **📋 Component Categories**

### **🔧 Device Components (`src/device/`)**

- **Purpose**: IoT device implementations
- **Files**:
  - `windowsIoTDevice.js` - Enterprise-grade Windows device with DPS, telemetry, and direct methods
  - `simulateDevice.js` - Simple device simulator for testing

### **📊 Monitoring Components (`src/monitoring/`)**

- **Purpose**: Device monitoring and analytics
- **Files**:
  - `deviceMonitor.js` - Real-time device monitoring with Event Hub integration, REST APIs, and dashboard

### **🔄 Event Consumers (`src/consumers/`)**

- **Purpose**: Event processing and streaming
- **Files**:
  - `eventHubConsumer.js` - Enterprise Event Hub consumer with circuit breakers, metrics, and error handling

### **🛠️ Utilities (`src/utils/`)**

- **Purpose**: Shared utility functions
- **Files**:
  - `security.js` - Security functions (encryption, sanitization, rate limiting)

### **⚙️ Configuration (`config/`)**

- **Purpose**: Application configuration
- **Files**:
  - `config.js` - Main configuration file (contains your Azure credentials)
  - `config.template.js` - Template for creating config.js

### **📚 Documentation (`docs/`)**

- **Purpose**: Project documentation
- **Files**:
  - `README.md` - Main project documentation
  - `EVENT_HUB_SETUP_GUIDE.md` - Comprehensive Event Hub setup guide
  - `QUICK_START.md` - Quick start instructions
  - `FOLDER_STRUCTURE.md` - This folder structure documentation

### **🎯 Scripts (`scripts/`)**

- **Purpose**: Utility and setup scripts
- **Files**:
  - `setup.js` - Project initialization and setup
  - `demo.js` - Demonstration script
  - `direactMethodInvoke.js` - Direct method invocation utility

### **🧪 Tests (`tests/`)**

- **Purpose**: Test files and validation scripts
- **Files**:
  - `test-eventhub.js` - Event Hub connectivity and functionality tests

## **🚀 Updated NPM Scripts**

The package.json has been updated with the new file locations:

```json
{
  "scripts": {
    "device": "node src/device/windowsIoTDevice.js",
    "monitor": "node src/monitoring/deviceMonitor.js",
    "simulate": "node src/device/simulateDevice.js",
    "test-eventhub": "node tests/test-eventhub.js",
    "setup": "node scripts/setup.js",
    "demo": "node scripts/demo.js",
    "invoke-method": "node scripts/direactMethodInvoke.js"
  }
}
```

## **🔧 Usage Examples**

### **Start the Enterprise IoT Device**

```bash
npm run device
```

### **Start the Monitoring Dashboard**

```bash
npm run monitor
```

### **Run Simple Device Simulator**

```bash
npm run simulate
```

### **Test Event Hub Integration**

```bash
npm run test-eventhub
```

### **Set Up the Project**

```bash
npm run setup
```

### **Run Demo**

```bash
npm run demo
```

### **Invoke Direct Methods**

```bash
npm run invoke-method
```

## **📈 Benefits of This Structure**

### **🎯 Clear Separation of Concerns**

- Device logic separated from monitoring logic
- Configuration isolated from source code
- Tests and scripts have dedicated locations

### **🔍 Easy Navigation**

- Developers can quickly find relevant files
- Logical grouping makes maintenance easier
- Clear distinction between production code and utilities

### **🚀 Scalability**

- Easy to add new device types in `src/device/`
- New monitoring features go in `src/monitoring/`
- Additional consumers can be added to `src/consumers/`

### **🛡️ Security**

- Configuration files are separate and can be easily secured
- Sensitive files can be excluded from version control
- Clear separation of production and development files

### **📊 Professional Structure**

- Follows industry best practices
- Makes the project enterprise-ready
- Easier for teams to collaborate

## **🔄 Migration Notes**

All import paths have been updated to reflect the new structure:

- Relative imports now use proper folder navigation (`../`, `../../`)
- Configuration imports point to `config/config.js`
- Utility imports reference the `utils/` folder

The reorganization maintains full functionality while providing a much cleaner and more maintainable codebase structure.
