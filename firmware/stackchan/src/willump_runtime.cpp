#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <driver/i2c.h>
#include <esp_camera.h>
#include <esp_err.h>
#include <esp_system.h>
#include <esp_wifi.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/queue.h>
#include <WebSocketsClient.h>
#include <ArduinoJson.h>
#include <M5Unified.h>
#include "control_protocol.h"
#include "event_chime.h"
#include "event_states.h"
#include "face_renderer.h"
#include "head_motion.h"
#include "power_off.h"
#include "status_message.h"
#include "firmware_version.h"

#if __has_include("config.local.h")
#include "config.local.h"
#else
#include "config.example.h"
#endif

#ifndef WILLUMP_POSTURE_CAMERA_ENABLED
#define WILLUMP_POSTURE_CAMERA_ENABLED 1
#endif

#ifndef WILLUMP_POSTURE_CAMERA_PORT
#define WILLUMP_POSTURE_CAMERA_PORT 8790
#endif

extern const uint8_t approvalSoundStart[] asm("_binary_assets_lol_enemy_missing_wav_start");
extern const uint8_t approvalSoundEnd[] asm("_binary_assets_lol_enemy_missing_wav_end");
extern const uint8_t completionSoundStart[] asm("_binary_assets_ios_payment_success_wav_start");
extern const uint8_t completionSoundEnd[] asm("_binary_assets_ios_payment_success_wav_end");
extern const uint8_t postureReminderStart[] asm("_binary_assets_posture_reminder_wav_start");
extern const uint8_t postureReminderEnd[] asm("_binary_assets_posture_reminder_wav_end");

namespace {
constexpr uint8_t kAw9523Address = 0x58;
constexpr uint32_t kI2cFrequency = 400000;
constexpr uint8_t kAw9523Output1 = 0x03;
constexpr uint8_t kAw9523Config1 = 0x05;
constexpr uint8_t kCameraPowerBit = 1U << 0;
constexpr size_t kFrameWidth = 320;
constexpr size_t kFrameHeight = 240;
constexpr size_t kFrameBytes = kFrameWidth * kFrameHeight * 2;
constexpr uint32_t kPostureFrameIntervalMs = 2000;
constexpr uint32_t kPostureRetryIntervalMs = 10000;
constexpr uint8_t kSpeakerMasterVolume = 128;
constexpr uint8_t kStatusChannelVolume = 128;
constexpr uint8_t kPostureChannelVolume = 255;
WebSocketsClient socket;
FaceRenderer face;
HeadMotion head;
PresentationPolicy presentation;
EventChimePolicy approvalChime;
EventChimePolicy completionChime;
bool speakerReady = false;
uint32_t displayedCelebration = 0;
bool debugPage = false;
uint32_t lastTap = 0;
bool wifiConnected = false;
bool wifiConfigured = true;
bool socketStarted = false;
bool socketConnected = false;
bool protocolReady = false;
bool dirty = true;  // UI task only
uint32_t connectedAt = 0;
uint32_t lastWifiAttempt = 0;
uint32_t lastDraw = 0;
uint32_t eventCount = 0;
const EventState* currentEvent = nullptr;
const char* connectionLabel = "Wi-Fi connecting";
const char* origin = "-";

// Network state has one owner. Only immutable/static pointers cross this queue.
struct DisplayState {
  bool wifiConnected;
  bool protocolReady;
  uint32_t eventCount;
  const EventState* currentEvent;
  const char* connectionLabel;
  const char* origin;
  uint32_t ip;
  const char* presentationState;
  uint32_t celebrationGeneration;
  uint32_t approvalSoundGeneration;
};

QueueHandle_t displayQueue = nullptr;
QueueHandle_t controlQueue = nullptr;
ControlCommandHistory controlCommandHistory;
volatile bool powerOffStarted = false;
volatile bool cameraBusExclusive = false;
DisplayState displayed = {false, false, 0, nullptr, "Wi-Fi connecting", "-", 0, "offline", 0, 0};

void publishDisplayState() {
  DisplayState state = {wifiConnected,
                        protocolReady,
                        eventCount,
                        currentEvent,
                        connectionLabel,
                        origin,
                        wifiConnected ? (uint32_t)WiFi.localIP() : 0,
                        presentation.state(),
                        presentation.celebrationGeneration(),
                        presentation.approvalSoundGeneration()};
  xQueueOverwrite(displayQueue, &state);
}

void networkTask(void*);
void postureCameraTask(void*);

void beginCameraBusWindow() {
  cameraBusExclusive = true;
  // Let a main-loop touch transaction finish before the camera driver owns internal I2C.
  vTaskDelay(pdMS_TO_TICKS(20));
}

void endCameraBusWindow() {
  cameraBusExclusive = false;
}

bool setCameraPower(bool enabled) {
  uint8_t config = 0;
  uint8_t output = 0;
  if (!M5.In_I2C.readRegister(kAw9523Address, kAw9523Config1, &config, 1, kI2cFrequency) ||
      !M5.In_I2C.readRegister(kAw9523Address, kAw9523Output1, &output, 1, kI2cFrequency)) {
    return false;
  }

  config &= static_cast<uint8_t>(~kCameraPowerBit);
  if (enabled) {
    output |= kCameraPowerBit;
  } else {
    output &= static_cast<uint8_t>(~kCameraPowerBit);
  }
  return M5.In_I2C.writeRegister8(kAw9523Address, kAw9523Config1, config, kI2cFrequency) &&
         M5.In_I2C.writeRegister8(kAw9523Address, kAw9523Output1, output, kI2cFrequency);
}

camera_config_t makeCameraConfig() {
  camera_config_t config = {};
  config.pin_d0 = 39;
  config.pin_d1 = 40;
  config.pin_d2 = 41;
  config.pin_d3 = 42;
  config.pin_d4 = 15;
  config.pin_d5 = 16;
  config.pin_d6 = 48;
  config.pin_d7 = 47;
  config.pin_vsync = 46;
  config.pin_href = 38;
  config.pin_pclk = 45;
  config.pin_xclk = -1;
  config.pin_reset = -1;
  config.pin_pwdn = -1;
  config.pin_sccb_sda = -1;
  config.pin_sccb_scl = -1;
  config.sccb_i2c_port = I2C_NUM_1;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_RGB565;
  config.frame_size = FRAMESIZE_QVGA;
  config.fb_location = CAMERA_FB_IN_PSRAM;
  config.fb_count = 1;
  config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  return config;
}

uint32_t frameChecksum(const camera_fb_t* frame) {
  uint32_t checksum = 2166136261U;
  for (size_t index = 0; index < frame->len; ++index) {
    checksum ^= frame->buf[index];
    checksum *= 16777619U;
  }
  return checksum;
}

void setConnection(const char* label) {
  connectionLabel = label;
  Serial.printf("willump-runtime connection=%s\n", label);
}

void updateApprovalSound() {
  const bool waiting = displayed.protocolReady && !strcmp(displayed.presentationState, "waiting");
  const auto step = approvalChime.next(waiting, displayed.approvalSoundGeneration);
  if (!speakerReady || step == ChimeStep::None) {
    return;
  }
  if (step == ChimeStep::Stop) {
    M5.Speaker.stop(0);
    Serial.println("approval-audio stopped");
    return;
  }
  const size_t soundBytes = approvalSoundEnd - approvalSoundStart;
  const bool queued = M5.Speaker.playWav(approvalSoundStart, soundBytes, 1, 0, true);
  Serial.printf("approval-audio cue=lol-enemy-missing generation=%lu queued=%d\n",
                (unsigned long)displayed.approvalSoundGeneration, queued);
}

void updateCompletionSound() {
  const bool completed = displayed.protocolReady && !strcmp(displayed.presentationState, "done");
  const auto step = completionChime.next(completed, displayed.celebrationGeneration);
  if (!speakerReady || step == ChimeStep::None) {
    return;
  }
  // A separate channel prevents a late completion stop from cancelling a new approval cue.
  if (step == ChimeStep::Stop) {
    M5.Speaker.stop(1);
    Serial.println("completion-audio stopped");
    return;
  }
  const size_t soundBytes = completionSoundEnd - completionSoundStart;
  const bool queued = M5.Speaker.playWav(completionSoundStart, soundBytes, 1, 1, true);
  Serial.printf("completion-audio cue=ios-payment-success generation=%lu queued=%d\n",
                (unsigned long)displayed.celebrationGeneration, queued);
}

void draw() {
  const auto& connectionLabel = displayed.connectionLabel;
  const auto& protocolReady = displayed.protocolReady;
  const auto& currentEvent = displayed.currentEvent;
  const auto& origin = displayed.origin;
  const auto& eventCount = displayed.eventCount;
  const auto& wifiConnected = displayed.wifiConnected;
  M5.Display.fillScreen(TFT_BLACK);
  M5.Display.setTextSize(2);
  M5.Display.setTextColor(TFT_WHITE, TFT_BLACK);
  M5.Display.setCursor(16, 14);
  M5.Display.print("Agent Indicator");
  M5.Display.setCursor(16, 46);
  M5.Display.print(connectionLabel);
  const uint32_t rgb = protocolReady && currentEvent ? currentEvent->color : 0x64748b;
  M5.Display.fillRect(16, 79, 288, 5,
                      M5.Display.color565((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255));
  M5.Display.setTextSize(3);
  M5.Display.setCursor(16, 102);
  M5.Display.print(protocolReady ? displayed.presentationState : "Offline");
  M5.Display.setTextSize(1);
  M5.Display.setCursor(16, 153);
  M5.Display.printf("Last: %s", currentEvent ? currentEvent->state : "-");
  M5.Display.setCursor(16, 164);
  M5.Display.print(currentEvent ? currentEvent->event : "-");
  M5.Display.setCursor(16, 175);
  M5.Display.printf("Source: %s    Events: %lu", protocolReady ? origin : "-",
                    (unsigned long)eventCount);
  M5.Display.setCursor(16, 198);
  M5.Display.printf("Bridge: %s:%u", BRIDGE_HOST, BRIDGE_PORT);
  M5.Display.setCursor(16, 217);
  M5.Display.printf("IP: %s", wifiConnected ? IPAddress(displayed.ip).toString().c_str() : "-");
  M5.Display.setCursor(16, 231);
  M5.Display.printf("Firmware: %s", INDICATOR_FIRMWARE_VERSION);
}

void drawPowerOff() {
  M5.Display.fillScreen(TFT_BLACK);
  M5.Display.setTextSize(2);
  M5.Display.setTextColor(TFT_WHITE, TFT_BLACK);
  M5.Display.setCursor(16, 100);
  M5.Display.print("Powering off");
}

void sendDeviceHello() {
  JsonDocument doc;
  doc["kind"] = ControlProtocol::HELLO_KIND;
  doc["version"] = ControlProtocol::VERSION;
  char payload[96];
  serializeJson(doc, payload, sizeof(payload));
  socket.sendTXT(payload);
  Serial.println("willump-runtime device-hello");
}

void sendDeviceCommandAck(const char* id, ControlAction action) {
  JsonDocument doc;
  doc["kind"] = ControlProtocol::ACK_KIND;
  doc["version"] = ControlProtocol::VERSION;
  doc["id"] = id;
  doc["action"] = controlActionName(action);
  char payload[256];
  serializeJson(doc, payload, sizeof(payload));
  socket.sendTXT(payload);
  Serial.printf("control ack id=%s action=%s\n", id, controlActionName(action));
}

void receiveMessage(uint8_t* payload, size_t length) {
  const auto decoded = decodeStatusMessage(payload, length, protocolReady);
  switch (decoded.kind) {
    case MessageKind::Hello:
      protocolReady = true;
      presentation.hello(decoded.at);
      currentEvent = nullptr;
      origin = "-";
      setConnection("Connected");
      Serial.println("willump-runtime hello version=1");
      sendDeviceHello();
      break;
    case MessageKind::DeviceCommand:
      if (controlCommandHistory.contains(decoded.id)) {
        sendDeviceCommandAck(decoded.id, decoded.action);
        break;
      }
      if (controlQueue) {
        ControlCommand command = {};
        strcpy(command.id, decoded.id);
        command.action = decoded.action;
        if (xQueueSend(controlQueue, &command, 0) == pdTRUE) {
          controlCommandHistory.remember(decoded.id);
          sendDeviceCommandAck(decoded.id, decoded.action);
          Serial.printf("control queued id=%s action=%s\n", decoded.id,
                        controlActionName(decoded.action));
          break;
        }
      }
      Serial.printf("control rejected=queue-unavailable id=%s\n", decoded.id);
      break;
    case MessageKind::ProtocolError:
      protocolReady = false;
      presentation.disconnect();
      setConnection("Protocol error");
      break;
    case MessageKind::Event:
      if (!presentation.receive(decoded.event, decoded.id, decoded.at)) {
        break;
      }
      currentEvent = decoded.event;
      origin = decoded.origin;
      ++eventCount;
      Serial.printf("willump-runtime event=%s state=%s display=%s origin=%s count=%lu\n",
                    currentEvent->event, currentEvent->state, presentation.state(), origin,
                    (unsigned long)eventCount);
      break;
    case MessageKind::Ignored:
      break;
    default:
      Serial.printf("willump-runtime rejected=%d\n", (int)decoded.kind);
      break;
  }
}

void onSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      socketConnected = true;
      protocolReady = false;
      presentation.disconnect();
      connectedAt = millis();
      setConnection("Awaiting hello");
      break;
    case WStype_DISCONNECTED:
      socketConnected = false;
      protocolReady = false;
      presentation.disconnect();
      setConnection(wifiConnected ? "Bridge connecting" : "Wi-Fi connecting");
      publishDisplayState();
      break;
    case WStype_TEXT:
      receiveMessage(payload, length);
      break;
    default:
      break;
  }
}
}  // namespace

void setup() {
  auto config = M5.config();
  config.fallback_board = m5::board_t::board_M5StackChan;
  config.internal_imu = false;
  config.internal_rtc = false;
  config.internal_mic = false;
  config.internal_spk = true;
  M5.begin(config);
  Serial.begin(115200);
  Serial.printf("firmware version=%s design=%s rise=20deg\n", INDICATOR_FIRMWARE_VERSION,
                FaceMotion::DESIGN);
  M5.Speaker.setVolume(kSpeakerMasterVolume);
  M5.Speaker.setChannelVolume(0, kStatusChannelVolume);
  M5.Speaker.setChannelVolume(1, kStatusChannelVolume);
  M5.Speaker.setChannelVolume(2, kPostureChannelVolume);
  speakerReady = M5.Speaker.isEnabled() && M5.Speaker.begin();
  Serial.printf("approval-audio ready=%d master=%u channel=0 volume=%u\n", speakerReady,
                kSpeakerMasterVolume, kStatusChannelVolume);
  Serial.printf("completion-audio ready=%d channel=1 volume=%u\n", speakerReady,
                kStatusChannelVolume);
  Serial.printf("posture-audio ready=%d channel=2 volume=%u\n", speakerReady,
                kPostureChannelVolume);
  M5.Display.setRotation(1);
  M5.Display.setBrightness(100);
  if (!face.begin()) {
    debugPage = true;
    Serial.println("face framebuffer allocation failed; using text page");
  }
  head.begin();
  displayQueue = xQueueCreate(1, sizeof(DisplayState));
  controlQueue = xQueueCreate(1, sizeof(ControlCommand));
  if (!displayQueue || !controlQueue ||
      xTaskCreatePinnedToCore(networkTask, "indicator-network", 8192, nullptr, 1, nullptr, 0) !=
          pdPASS) {
    displayed.connectionLabel = "Network task failed";
    Serial.printf("willump-runtime network-task=failed display-queue=%d control-queue=%d\n",
                  displayQueue != nullptr, controlQueue != nullptr);
#if WILLUMP_POSTURE_CAMERA_ENABLED
  } else if (xTaskCreatePinnedToCore(postureCameraTask, "posture-camera", 12288, nullptr, 1, nullptr,
                                     0) != pdPASS) {
    Serial.println("posture-camera task=failed");
#endif
  }
}

void loop() {
  if (powerOffStarted) {
    delay(1000);
    return;
  }
  if (cameraBusExclusive) {
    delay(1);
    return;
  }
  M5.update();
  if (M5.Touch.getDetail().wasPressed() && millis() - lastTap > 300) {
    lastTap = millis();
    debugPage = face.available() ? !debugPage : true;
    dirty = true;
    Serial.printf("face page=%s\n", debugPage ? "details" : "expression");
  }
  ControlCommand controlCommand = {};
  if (controlQueue && xQueueReceive(controlQueue, &controlCommand, 0) == pdTRUE) {
    if (controlCommand.action == ControlAction::PostureReminder) {
      const size_t soundBytes = postureReminderEnd - postureReminderStart;
      const bool queued =
          speakerReady && M5.Speaker.playWav(postureReminderStart, soundBytes, 1, 2, true);
      Serial.printf("posture-reminder id=%s queued=%d\n", controlCommand.id, queued);
    }
    if (controlCommand.action != ControlAction::PowerOff) {
      return;
    }
    powerOffStarted = true;
    Serial.printf("control executing id=%s action=poweroff\n", controlCommand.id);
    runPowerOffSequence(
        [](int channel) { M5.Speaker.stop(channel); }, [] { drawPowerOff(); },
        [&] { head.shutdown(); }, [] { M5.Power.powerOff(); });
    Serial.println("control poweroff-returned");
    return;
  }
  DisplayState latest;
  if (displayQueue && xQueueReceive(displayQueue, &latest, 0) == pdTRUE) {
    dirty = dirty || latest.wifiConnected != displayed.wifiConnected ||
            latest.protocolReady != displayed.protocolReady ||
            latest.eventCount != displayed.eventCount ||
            latest.connectionLabel != displayed.connectionLabel || latest.ip != displayed.ip ||
            latest.currentEvent != displayed.currentEvent || latest.origin != displayed.origin;
    dirty = dirty || latest.presentationState != displayed.presentationState;
    displayed = latest;
  }
  updateApprovalSound();
  updateCompletionSound();
  head.update(displayed.protocolReady);
  const bool newCelebration = displayed.celebrationGeneration != displayedCelebration;
  face.update(millis(), displayed.protocolReady, displayed.presentationState, !debugPage,
              newCelebration && !strcmp(displayed.presentationState, "done"));
  displayedCelebration = displayed.celebrationGeneration;
  if (debugPage && dirty && millis() - lastDraw >= 100) {
    dirty = false;
    lastDraw = millis();
    draw();
  }
  delay(5);
}

namespace {
void networkTask(void*) {
  socket.onEvent(onSocketEvent);
  socket.setReconnectInterval(3000);
  socket.enableHeartbeat(15000, 3000, 2);
  Serial.printf("willump-runtime bridge=%s:%u\n", BRIDGE_HOST, BRIDGE_PORT);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  if (USE_SAVED_WIFI) {
    wifi_config_t saved = {};
    wifiConfigured = esp_wifi_get_config(WIFI_IF_STA, &saved) == ESP_OK && saved.sta.ssid[0] != 0;
    memset(&saved, 0, sizeof(saved));
    Serial.printf("willump-runtime saved-wifi-present=%d\n", wifiConfigured);
    if (wifiConfigured) {
      WiFi.begin();
    }
  } else {
    wifiConfigured = WIFI_SSID[0] != 0;
    if (wifiConfigured) {
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
  }
  if (!wifiConfigured) {
    setConnection("Wi-Fi not configured");
  }
  lastWifiAttempt = millis();
  Serial.printf("willump-runtime boot board=%d display=%dx%d saved-wifi=%d\n", (int)M5.getBoard(),
                M5.Display.width(), M5.Display.height(), USE_SAVED_WIFI);
  for (;;) {
    bool connected = WiFi.status() == WL_CONNECTED;
    if (connected != wifiConnected) {
      wifiConnected = connected;
      if (connected) {
        Serial.printf("willump-runtime wifi-connected ip=%s\n", WiFi.localIP().toString().c_str());
        setConnection("Bridge connecting");
        if (!socketStarted) {
          socket.begin(BRIDGE_HOST, BRIDGE_PORT, "/status");
          socketStarted = true;
        }
      } else {
        socketConnected = false;
        protocolReady = false;
        presentation.disconnect();
        setConnection("Wi-Fi connecting");
        publishDisplayState();
        socket.disconnect();
      }
    }
    if (connected) {
      socket.loop();
      if (socketConnected && !protocolReady && millis() - connectedAt > 5000) {
        socket.disconnect();
      }
    } else if (wifiConfigured && millis() - lastWifiAttempt >= 15000) {
      lastWifiAttempt = millis();
      Serial.printf("willump-runtime wifi-retry status=%d saved-wifi=%d\n", (int)WiFi.status(),
                    USE_SAVED_WIFI);
      WiFi.reconnect();
    }

    publishDisplayState();
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

void postureCameraTask(void*) {
  const String receiverBase = String("http://") + BRIDGE_HOST + ":" + WILLUMP_POSTURE_CAMERA_PORT;
  const String healthUrl = receiverBase + "/health";
  const String frameUrl = receiverBase + "/frame";
  bool cameraInitialized = false;
  uint32_t run = esp_random();
  uint32_t sequence = 1;
  int lastHealthStatus = INT_MIN;

  beginCameraBusWindow();
  const bool initialPowerOff = setCameraPower(false);
  endCameraBusWindow();
  if (!initialPowerOff) {
    Serial.println("posture-camera initial-power-off=failed");
  }
  Serial.printf("posture-camera receiver=%s:%u interval=%lums gated=health\n", BRIDGE_HOST,
                WILLUMP_POSTURE_CAMERA_PORT, (unsigned long)kPostureFrameIntervalMs);

  for (;;) {
    if (powerOffStarted) {
      // The main loop now owns the bounded head shutdown and immediately removes device power.
      Serial.println("posture-camera shutdown=device-poweroff");
      vTaskDelete(nullptr);
    }

    if (WiFi.status() != WL_CONNECTED) {
      if (cameraInitialized) {
        beginCameraBusWindow();
        esp_camera_deinit();
        cameraInitialized = false;
        const bool poweredOff = setCameraPower(false);
        endCameraBusWindow();
        Serial.printf("posture-camera stopped reason=wifi power-off=%d\n", poweredOff);
      }
      vTaskDelay(pdMS_TO_TICKS(1000));
      continue;
    }

    if (!cameraInitialized) {
      HTTPClient healthRequest;
      healthRequest.setConnectTimeout(1000);
      healthRequest.setTimeout(1500);
      const int healthStatus = healthRequest.begin(healthUrl) ? healthRequest.GET() : -1;
      healthRequest.end();
      if (healthStatus != lastHealthStatus) {
        Serial.printf("posture-camera health=%d\n", healthStatus);
        lastHealthStatus = healthStatus;
      }
      if (healthStatus != 204) {
        vTaskDelay(pdMS_TO_TICKS(kPostureRetryIntervalMs));
        continue;
      }

      beginCameraBusWindow();
      if (!setCameraPower(true)) {
        endCameraBusWindow();
        Serial.println("posture-camera start=power-failed");
        vTaskDelay(pdMS_TO_TICKS(kPostureRetryIntervalMs));
        continue;
      }
      vTaskDelay(pdMS_TO_TICKS(200));
      camera_config_t cameraConfig = makeCameraConfig();
      const esp_err_t initResult = esp_camera_init(&cameraConfig);
      if (initResult != ESP_OK) {
        const bool poweredOff = setCameraPower(false);
        endCameraBusWindow();
        Serial.printf("posture-camera start=init-failed error=%s power-off=%d\n",
                      esp_err_to_name(initResult), poweredOff);
        vTaskDelay(pdMS_TO_TICKS(kPostureRetryIntervalMs));
        continue;
      }
      cameraInitialized = true;
      endCameraBusWindow();
      run = esp_random();
      sequence = 1;
      Serial.printf("posture-camera started run=%08lx\n", (unsigned long)run);
    }

    camera_fb_t* frame = esp_camera_fb_get();
    const bool validFrame = frame != nullptr && frame->width == kFrameWidth &&
                            frame->height == kFrameHeight && frame->format == PIXFORMAT_RGB565 &&
                            frame->len == kFrameBytes;
    int responseStatus = 0;
    uint32_t checksum = 0;
    if (validFrame) {
      checksum = frameChecksum(frame);
      char checksumText[9];
      char runText[9];
      snprintf(checksumText, sizeof(checksumText), "%08lx", (unsigned long)checksum);
      snprintf(runText, sizeof(runText), "%08lx", (unsigned long)run);
      HTTPClient request;
      request.setConnectTimeout(2000);
      request.setTimeout(5000);
      if (request.begin(frameUrl)) {
        request.addHeader("Content-Type", "application/octet-stream");
        request.addHeader("X-Willump-Width", "320");
        request.addHeader("X-Willump-Height", "240");
        request.addHeader("X-Willump-Format", "rgb565");
        request.addHeader("X-Willump-Run", runText);
        request.addHeader("X-Willump-Sequence", String(sequence));
        request.addHeader("X-Willump-Checksum", checksumText);
        responseStatus = request.sendRequest("POST", frame->buf, frame->len);
      } else {
        responseStatus = -1;
      }
      request.end();
    }
    if (frame != nullptr) {
      esp_camera_fb_return(frame);
    }

    Serial.printf("posture-camera sequence=%lu valid=%d status=%d checksum=%08lx\n",
                  (unsigned long)sequence, validFrame, responseStatus, (unsigned long)checksum);
    if (validFrame && responseStatus == 204) {
      ++sequence;
      vTaskDelay(pdMS_TO_TICKS(kPostureFrameIntervalMs));
      continue;
    }
    if (responseStatus == 409) {
      run = esp_random();
      sequence = 1;
    }
    beginCameraBusWindow();
    esp_camera_deinit();
    cameraInitialized = false;
    const bool poweredOff = setCameraPower(false);
    endCameraBusWindow();
    Serial.printf("posture-camera stopped reason=upload power-off=%d\n", poweredOff);
    vTaskDelay(pdMS_TO_TICKS(kPostureRetryIntervalMs));
  }
}
}  // namespace
