module.exports = [
  {
    "type": "heading",
    "defaultValue": "MeshMonitor Configuration"
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Server & Authentication"
      },
      {
        "type": "input",
        "messageKey": "CFG_BASE_URL",
        "label": "MeshMonitor URL",
        "defaultValue": "https://your-meshmonitor-domain.com",
        "attributes": {
          "placeholder": "https://example.com",
          "type": "url"
        }
      },
      {
        "type": "input",
        "messageKey": "CFG_API_TOKEN",
        "label": "API Token (mm_v1_...)",
        "defaultValue": "",
        "attributes": {
          "placeholder": "mm_v1_...",
          "type": "password"
        }
      },
      {
        "type": "input",
        "messageKey": "CFG_SOURCE_ID",
        "label": "Source ID",
        "defaultValue": "default",
        "description": "Use 'default' for single-node setups or enter your MeshCore source ID."
      }
    ]
  },
  {
    "type": "section",
    "items": [
      {
        "type": "heading",
        "defaultValue": "Custom Quick Presets"
      },
      {
        "type": "input",
        "messageKey": "CFG_PRESET_0",
        "label": "Preset 1",
        "defaultValue": "Ping / Check-in"
      },
      {
        "type": "input",
        "messageKey": "CFG_PRESET_1",
        "label": "Preset 2",
        "defaultValue": "Copy that"
      },
      {
        "type": "input",
        "messageKey": "CFG_PRESET_2",
        "label": "Preset 3",
        "defaultValue": "On my way"
      },
      {
        "type": "input",
        "messageKey": "CFG_PRESET_3",
        "label": "Preset 4",
        "defaultValue": "Status check?"
      }
    ]
  },
  {
    "type": "submit",
    "defaultValue": "Save Settings"
  }
];
