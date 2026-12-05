#include <Arduino.h>
#include "control_protocol.h"
#include "event_chime.h"
#include "head_policy.h"
#include "head_startup.h"
#include "face_motion.h"
#include "question_animation.h"
#include "status_message.h"

// This test firmware never initializes servos, power expander, Wi-Fi or NVS.
static int checks = 0;
static int failures = 0;
static int failedLines[32] = {};
#define CHECK(expression)                                         \
  do {                                                            \
    checks++;                                                     \
    if (!(expression)) {                                          \
      failures++;                                                 \
      if (failures <= 32) {                                       \
        failedLines[failures - 1] = __LINE__;                     \
      }                                                           \
      Serial.printf("FAIL line=%d: %s\n", __LINE__, #expression); \
    }                                                             \
  } while (0)

static bool near(float actual, float expected) {
  return fabsf(actual - expected) < .01f;
}

static DecodedMessage decode(const char* json, bool ready = true) {
  return decodeStatusMessage((const uint8_t*)json, strlen(json), ready);
}

static void headTests() {
  HeadPolicy policy;
  CHECK(policy.next(1000, true) == -1);
  CHECK(!HeadPolicy::validCalibration(0, 620));
  CHECK(!HeadPolicy::validCalibration(950, 950));
  CHECK(HeadPolicy::validCalibration(591, 599));
  policy.configure(591, 599, true);
  CHECK(!policy.safe(590));
  CHECK(!policy.safe(656));
  CHECK(policy.safe(655));
  // Startup without a hello must not lower a head left raised at shutdown.
  for (const uint32_t now : {0u, 349u, 350u, 10000u}) {
    CHECK(policy.next(now, false) == -1);
  }
  CHECK(policy.next(11000, true) == 655);
  policy.succeeded(655);
  CHECK(policy.next(12000, true) == -1);
  CHECK(policy.next(13000, false) == -1);
  CHECK(policy.next(13349, false) == -1);
  CHECK(policy.next(13350, false) == 591);
  policy.succeeded(591);
  // A connection preempts a downward motion immediately, without a 350ms delay.
  CHECK(policy.next(13400, true) == 655);
  policy.succeeded(655);
  policy.disable();
  CHECK(policy.next(14000, true) == -1);
  policy.enable();
  CHECK(policy.next(14000, true) == 655);
  policy.succeeded(655);
  policy.manual(607, 15000);
  CHECK(policy.next(15000, true) == 607);
  policy.succeeded(607);
  CHECK(policy.next(16000, true) == -1);
  policy.enable();
  CHECK(policy.next(17000, true) == 655);
  policy.failed(17000);
  CHECK(policy.next(17999, true) == -1);
  CHECK(policy.next(18000, true) == 655);
  policy.failed(18000);
  CHECK(policy.next(19000, true) == 655);
  policy.failed(19000);
  CHECK(policy.faulted());
  CHECK(policy.next(100000, false) == -1);
  policy.enable();
  CHECK(!policy.faulted());
  CHECK(policy.next(100000, false) == -1);
  CHECK(policy.next(100350, false) == 591);
  policy.configure(591, 599, true);
  CHECK(policy.next(0xfffffe00u, true) == 655);
  policy.succeeded(655);
  CHECK(policy.next(0xfffffff0u, false) == -1);
  CHECK(policy.next(0x0000014du, false) == -1);
  CHECK(policy.next(0x00000150u, false) == 591);
  policy.configure(0, 599, true);
  CHECK(!policy.enabled());
  CHECK(policy.next(10000, true) == -1);
  policy.configure(591, 599, true);
  CHECK(policy.next(0, true) == 655);
  policy.succeeded(655);
  policy.next(100, false);
  CHECK(policy.next(200, true) == -1);
  CHECK(policy.next(1000, true) == -1);
  policy.next(2000, false);
  CHECK(policy.next(2350, false) == 591);
  policy.succeeded(591);
  CHECK(policy.next(2360, true) == 655);
  // Connection history observed during servo warmup survives initialization.
  policy.configure(591, 599, true);
  policy.observeConnection(true);
  CHECK(policy.next(3000, false) == -1);
  CHECK(policy.next(3350, false) == 591);
}

static void headStartupTests() {
  HeadStartupPolicy startup;
  CHECK(startup.next(0) == HeadInitStep::None);
  startup.restart(100);
  CHECK(startup.next(100) == HeadInitStep::PowerOn);
  CHECK(startup.attemptCount() == 1);
  CHECK(startup.next(2099) == HeadInitStep::None);
  CHECK(startup.next(2100) == HeadInitStep::Probe);
  CHECK(startup.next(2101) == HeadInitStep::None);
  startup.failed(2100);
  CHECK(!startup.exhausted());
  CHECK(startup.next(4099) == HeadInitStep::None);
  CHECK(startup.next(4100) == HeadInitStep::Probe);
  CHECK(startup.attemptCount() == 2);
  startup.failed(4100);
  CHECK(startup.next(6100) == HeadInitStep::Probe);
  CHECK(startup.attemptCount() == HeadStartupPolicy::MAX_ATTEMPTS);
  startup.failed(6100);
  CHECK(startup.exhausted());
  CHECK(startup.next(100000) == HeadInitStep::None);
  startup.restart(100000);
  CHECK(startup.next(100000) == HeadInitStep::PowerOn);
  CHECK(startup.attemptCount() == 1);
  CHECK(startup.next(101999) == HeadInitStep::None);
  CHECK(startup.next(102000) == HeadInitStep::Probe);
  startup.succeeded();
  CHECK(!startup.exhausted());
  CHECK(startup.next(200000) == HeadInitStep::None);
  // A failed power setup is bounded too; only this path reissues PowerOn.
  startup.restart(0);
  CHECK(startup.next(0) == HeadInitStep::PowerOn);
  startup.failed(0, false);
  CHECK(startup.next(1999) == HeadInitStep::None);
  CHECK(startup.next(2000) == HeadInitStep::PowerOn);
  CHECK(startup.attemptCount() == 2);
  CHECK(startup.next(4000) == HeadInitStep::Probe);
  startup.failed(4000);
  CHECK(startup.next(6000) == HeadInitStep::Probe);
  startup.failed(6000);
  CHECK(startup.exhausted());
  startup.restart(0xffffff00u);
  CHECK(startup.next(0xffffff00u) == HeadInitStep::PowerOn);
  CHECK(startup.next(0x000006cfu) == HeadInitStep::None);
  CHECK(startup.next(0x000006d0u) == HeadInitStep::Probe);
  startup.failed(0x000006d0u);
  CHECK(startup.next(0x00000e9fu) == HeadInitStep::None);
  CHECK(startup.next(0x00000ea0u) == HeadInitStep::Probe);
}

static void motionTests() {
  using namespace FaceMotion;
  CHECK(INK == 0x49d9ff);
  CHECK(BG == 0x060e18);
  CHECK(ERROR_BG == 0x230913);
  CHECK(ERROR == 0xff775c);
  CHECK(OFFLINE == INK);
  const auto idle = target("idle", 0);
  CHECK(near(idle.left, 67.08f));
  CHECK(near(idle.right, 67.08f));
  CHECK(near(idle.y, -2));
  CHECK(near(target("idle", 2.5f).x, 8));
  CHECK(near(target("idle", 4.f).x, 0));
  CHECK(wink(0) == 0);
  CHECK(wink(.99f) > .99f);
  CHECK(wink(1.5f) == 0);
  CHECK(wink(9) == 0);
  CHECK(target("done", 10).happy == 1);
  CHECK(near(target("done", .3f).y, -4));
  CHECK(near(target("done", .6f).y, 0));
  CHECK(near(blink(5.29f), 0));
  CHECK(near(blink(5.5f), 1));
  CHECK(near(blink(6.29f, 6.8f, 6.29f), 0));
  CHECK(near(mouthOpening(0), 1));
  CHECK(near(mouthOpening(.55f), 1));
  CHECK(near(mouthOpening(1.2f), 0));
  CHECK(near(mouthOpening(THINK_PERIOD), 1));
  CHECK(mouthHeight(0) == 13);
  CHECK(mouthHeight(1.2f) == 4);
  CHECK(mouthOpening(.72f) > 0 && mouthOpening(.72f) < 1);
  CHECK(errorOffset(.6f) == 0);
  CHECK(errorOffset(10) == 0);
  CHECK(near(reflected(-.2f, 1), .2f));
  CHECK(near(pongAt(0).x, 76));
  CHECK(near(pongAt(0).y, 100));
  CHECK(near(pongAt(FLIGHT_SECONDS).x, 240));
  CHECK(near(pongAt(FLIGHT_SECONDS).y, 181.2f));
  for (int index = 0; index < 40; index++) {
    const float t = index * FLIGHT_SECONDS;
    const auto impact = pongAt(t);
    const bool right = index % 2;
    CHECK(near(impact.x, right ? 240 : 76));
    CHECK(near(impact.y, right ? impact.rightY : impact.leftY));
    CHECK(right ? pongAt(t - .001f).x < impact.x : pongAt(t - .001f).x > impact.x);
    CHECK(right ? pongAt(t + .001f).x < impact.x : pongAt(t + .001f).x > impact.x);
  }
  bool ballInBounds = true;
  bool paddlesInBounds = true;
  bool mouthInBounds = true;
  for (int index = 0; index < 2000; index++) {
    const float t = index * .014f;
    const auto pong = pongAt(t);
    ballInBounds &= pong.x >= 75.99f && pong.x <= 240.01f && pong.y >= 51.99f && pong.y <= 188.01f;
    paddlesInBounds &= pong.leftY >= 51.99f && pong.leftY <= 188.01f && pong.rightY >= 51.99f &&
                       pong.rightY <= 188.01f;
    mouthInBounds &= mouthHeight(t) >= 4 && mouthHeight(t) <= 13;
  }
  CHECK(ballInBounds);
  CHECK(paddlesInBounds);
  CHECK(mouthInBounds);
  CHECK(!strcmp(visual("editing"), "running"));
  CHECK(!strcmp(visual("tool"), "running"));
  CHECK(!strcmp(visual("speaking"), "thinking"));
  CHECK(!strcmp(visual("searching"), "thinking"));
  CHECK(!strcmp(visual("sleep"), "idle"));
  CHECK(!strcmp(visual("sleepy"), "idle"));
  CHECK(QuestionAnimation::frameAt(0) == 0);
  CHECK(QuestionAnimation::frameAt(33) == 0);
  CHECK(QuestionAnimation::frameAt(34) == 1);
  CHECK(QuestionAnimation::frameAt(420) == 12);
  CHECK(QuestionAnimation::frameAt(720) == 21);
  CHECK(QuestionAnimation::frameAt(1333) == 39);
  CHECK(QuestionAnimation::frameAt(1334) == 40);
  CHECK(QuestionAnimation::frameAt(1350) == 40);
  CHECK(QuestionAnimation::frameAt(60000) == 40);
  CHECK(QuestionAnimation::frameAt(UINT32_MAX) == 40);
}

static void protocolTests() {
  CHECK(decode("{bad").kind == MessageKind::BadJson);
  CHECK(decodeStatusMessage((const uint8_t*)"", 8193, true).kind == MessageKind::Oversize);
  CHECK(decode(R"({"kind":"bridge.hello","version":1,"source":"codex","at":1})").kind ==
        MessageKind::Hello);
  CHECK(decode(R"({"kind":"bridge.hello","version":2,"source":"codex","at":1})").kind ==
        MessageKind::ProtocolError);
  CHECK(decode(R"({"kind":"bridge.hello","version":1})").kind == MessageKind::ProtocolError);
  CHECK(decode(R"({"kind":"future"})").kind == MessageKind::Ignored);
  CHECK(
      decode(
          R"({"kind":"agent.event","event":{"id":"x","at":1,"origin":"codex","type":"turn.completed"}})",
          false)
          .kind == MessageKind::Ignored);
  CHECK(
      decode(R"({"kind":"agent.event","event":{"id":"x","at":1,"origin":"codex","type":"future"}})")
          .kind == MessageKind::BadEvent);
  CHECK(
      decode(
          R"({"kind":"agent.event","event":{"id":"x","at":1,"origin":"bad","type":"turn.completed"}})")
          .kind == MessageKind::BadEvent);
  for (const auto& row : EVENT_STATES) {
    char json[200];
    snprintf(json, sizeof(json),
             "{\"kind\":\"agent.event\",\"event\":{\"id\":\"test\",\"at\":1,\"origin\":\"codex\","
             "\"type\":\"%s\"}}",
             row.event);
    const auto message = decode(json);
    CHECK(message.kind == MessageKind::Event);
    CHECK(message.event == &row);
    CHECK(!strcmp(message.origin, "codex"));
  }
  CHECK(decode(R"({"kind":"bridge.hello","version":1,"source":"agy-cli-hooks","at":2})").kind ==
        MessageKind::Hello);
  const auto agyMessage = decode(
      R"({"kind":"agent.event","event":{"id":"agy-event-1","at":2,"origin":"agy","type":"turn.started"}})");
  CHECK(agyMessage.kind == MessageKind::Event);
  CHECK(agyMessage.event == findEventState("turn.started"));
  CHECK(!strcmp(agyMessage.origin, "agy"));
  CHECK(decode(R"({"kind":"bridge.hello","version":1,"source":"codex","at":2})").kind ==
        MessageKind::Hello);
  CHECK(
      decode(
          R"({"kind":"agent.event","event":{"id":"replay","at":2,"origin":"codex","type":"turn.failed"}})")
          .event == findEventState("turn.failed"));
  const auto owned = decode(
      R"({"kind":"agent.event","event":{"id":"owned-id","at":123,"origin":"codex","type":"turn.completed"}})");
  CHECK(!strcmp(owned.id, "owned-id"));
  CHECK(owned.at == 123);
  CHECK(decode(R"({"kind":"bridge.hello","version":1,"source":"codex","at":456})").at == 456);
  CHECK(
      decode(
          R"({"kind":"agent.event","event":{"id":"","at":1,"origin":"codex","type":"turn.completed"}})")
          .kind == MessageKind::BadEvent);
  char oversizedId[600];
  char id[258];
  memset(id, 'x', sizeof(id) - 1);
  id[sizeof(id) - 1] = 0;
  snprintf(oversizedId, sizeof(oversizedId),
           "{\"kind\":\"agent.event\",\"event\":{\"id\":\"%s\",\"at\":1,\"origin\":\"codex\","
           "\"type\":\"turn.completed\"}}",
           id);
  CHECK(decode(oversizedId).kind == MessageKind::BadEvent);
}

static void controlProtocolTests() {
  const char* valid =
      R"({"kind":"device.command","version":1,"id":"command-1","action":"poweroff"})";
  const auto command = decode(valid);
  CHECK(command.kind == MessageKind::DeviceCommand);
  CHECK(!strcmp(command.id, "command-1"));
  CHECK(command.action == ControlAction::PowerOff);
  const auto reminder =
      decode(R"({"kind":"device.command","version":1,"id":"reminder-1","action":"posture-reminder"})");
  CHECK(reminder.kind == MessageKind::DeviceCommand);
  CHECK(reminder.action == ControlAction::PostureReminder);
  CHECK(!strcmp(reminder.id, "reminder-1"));
  CHECK(decode(valid, false).kind == MessageKind::Ignored);
  CHECK(
      decode(R"({"kind":"device.command","version":2,"id":"command-1","action":"poweroff"})")
          .kind == MessageKind::BadControl);
  CHECK(
      decode(R"({"kind":"device.command","version":1,"id":"command-1","action":"reboot"})")
          .kind == MessageKind::BadControl);
  CHECK(decode(R"({"kind":"device.command","version":1,"id":"","action":"poweroff"})").kind ==
        MessageKind::BadControl);
  CHECK(decode(R"({"kind":"device.command","version":1,"action":"poweroff"})").kind ==
        MessageKind::BadControl);
  CHECK(
      decode(R"({"kind":"device.command","version":1,"id":"command-1","action":"poweroff","extra":1})")
          .kind == MessageKind::DeviceCommand);

  char id[66];
  memset(id, 'x', sizeof(id) - 1);
  id[sizeof(id) - 1] = 0;
  char json[300];
  snprintf(json, sizeof(json),
           "{\"kind\":\"device.command\",\"version\":1,\"id\":\"%s\",\"action\":\"poweroff\"}", id);
  CHECK(decode(json).kind == MessageKind::BadControl);
  id[ControlProtocol::MAX_COMMAND_ID_BYTES] = 0;
  snprintf(json, sizeof(json),
           "{\"kind\":\"device.command\",\"version\":1,\"id\":\"%s\",\"action\":\"poweroff\"}", id);
  CHECK(decode(json).kind == MessageKind::DeviceCommand);

  ControlCommandHistory history;
  CHECK(!history.contains("same"));
  history.remember("same");
  CHECK(history.contains("same"));
  history.remember("next");
  CHECK(history.contains("same"));
  CHECK(history.contains("next"));
}

static void presentationTests() {
  // The bounded ID history is larger than the Arduino loop task's stack.
  static PresentationPolicy policy;
  const auto done = findEventState("turn.completed");
  const auto thinking = findEventState("turn.started");
  CHECK(!strcmp(policy.state(), "offline"));
  CHECK(!policy.receive(done, "before-hello", 101));
  policy.hello(100);
  CHECK(!strcmp(policy.state(), "idle"));
  CHECK(policy.receive(done, "first-live", 101));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.celebrationGeneration() == 1);
  CHECK(!policy.receive(done, "first-live", 101));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.lastEvent() == done);
  CHECK(policy.celebrationGeneration() == 1);

  CHECK(policy.receive(done, "next-live", 102));
  CHECK(policy.celebrationGeneration() == 2);
  CHECK(policy.receive(thinking, "new-turn", 103));
  CHECK(!policy.receive(done, "next-live", 102));
  CHECK(!strcmp(policy.state(), "thinking"));
  for (const char* type : {"approval.requested", "turn.failed", "command.started", "thread.idle"}) {
    CHECK(policy.receive(done, type, 110));
    const auto next = findEventState(type);
    CHECK(policy.receive(next, "next-event", 111));
    CHECK(!strcmp(policy.state(), next->state));
    CHECK(policy.lastEvent() == next);
  }

  CHECK(policy.receive(done, "disconnect-live", 112));
  const auto generation = policy.celebrationGeneration();
  policy.disconnect();
  CHECK(!strcmp(policy.state(), "offline"));
  policy.hello(200);
  CHECK(policy.receive(done, "disconnect-live", 112));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.lastEvent() == done);
  CHECK(policy.celebrationGeneration() == generation);
  policy.hello(300);
  CHECK(policy.receive(done, "unknown-old-snapshot", 299));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.celebrationGeneration() == generation);
  policy.hello(400);
  CHECK(policy.receive(done, "equal-clock-snapshot", 400));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.celebrationGeneration() == generation);
  policy.hello(500);
  CHECK(policy.receive(done, "new-after-hello", 501));
  CHECK(!strcmp(policy.state(), "done"));
  CHECK(policy.celebrationGeneration() == generation + 1);

  // Elapsed time cannot turn completion into idle or lower the head.
  HeadPolicy head;
  head.configure(591, 599, true);
  CHECK(head.next(0, true) == 655);
  CHECK(head.next(350, true) == 655);
  head.succeeded(655);
  CHECK(head.next(1000, true) == -1);
  for (const uint32_t now : {5999u, 6000u, 60000u, 600000u, 0xffffffffu}) {
    CHECK(!strcmp(policy.state(), "done"));
    CHECK(policy.lastEvent() == done);
    CHECK(head.next(now, true) == -1);
  }
  CHECK(policy.receive(findEventState("thread.idle"), "real-idle", 600));
  CHECK(!strcmp(policy.state(), "idle"));
  CHECK(head.next(10000, true) == -1);
  CHECK(head.next(10350, true) == -1);
  CHECK(head.next(20000, false) == -1);
  CHECK(head.next(20350, false) == 591);
  CHECK(!policy.receive(nullptr, "bad", 600));
  CHECK(!policy.receive(done, nullptr, 600));
}

static void approvalAudioTests() {
  static PresentationPolicy policy;
  const auto approval = findEventState("approval.requested");
  const auto thinking = findEventState("reasoning.started");
  const auto done = findEventState("turn.completed");
  policy.hello(100);
  CHECK(policy.approvalSoundGeneration() == 0);
  CHECK(policy.receive(approval, "live-approval", 101));
  CHECK(policy.approvalSoundGeneration() == 1);
  CHECK(policy.receive(approval, "live-approval", 101));
  CHECK(policy.receive(approval, "still-waiting", 102));
  CHECK(policy.approvalSoundGeneration() == 1);
  CHECK(policy.receive(thinking, "resumed", 103));
  CHECK(policy.receive(approval, "live-approval", 101));
  CHECK(policy.approvalSoundGeneration() == 1);
  CHECK(policy.receive(done, "finished", 104));
  CHECK(policy.receive(approval, "next-approval", 105));
  CHECK(policy.approvalSoundGeneration() == 2);
  policy.disconnect();
  CHECK(!policy.receive(approval, "disconnected", 106));
  CHECK(policy.approvalSoundGeneration() == 2);
  policy.hello(200);
  CHECK(policy.receive(approval, "next-approval", 105));
  CHECK(policy.approvalSoundGeneration() == 2);
  policy.hello(300);
  CHECK(policy.receive(approval, "unknown-snapshot", 300));
  CHECK(policy.approvalSoundGeneration() == 2);
  CHECK(policy.receive(approval, "same-wait", 301));
  CHECK(policy.approvalSoundGeneration() == 2);
  CHECK(policy.receive(thinking, "new-work", 302));
  CHECK(policy.receive(approval, "fresh-approval", 303));
  CHECK(policy.approvalSoundGeneration() == 3);

  EventChimePolicy chime;
  CHECK(chime.next(false, 0) == ChimeStep::None);
  CHECK(chime.next(true, 0) == ChimeStep::None);
  CHECK(chime.next(true, 1) == ChimeStep::Play);
  CHECK(chime.next(true, 1) == ChimeStep::None);
  CHECK(chime.next(true, 1) == ChimeStep::None);
  CHECK(chime.next(false, 1) == ChimeStep::Stop);
  CHECK(chime.next(false, 1) == ChimeStep::None);
  CHECK(chime.next(true, 1) == ChimeStep::None);
  CHECK(chime.next(true, 2) == ChimeStep::Play);
  CHECK(chime.next(false, 2) == ChimeStep::Stop);
  CHECK(chime.next(true, 2) == ChimeStep::None);
  CHECK(chime.next(true, 3) == ChimeStep::Play);
  CHECK(chime.next(true, 4) == ChimeStep::Play);
  CHECK(chime.next(false, 4) == ChimeStep::Stop);
  CHECK(chime.next(false, 5) == ChimeStep::None);
  CHECK(chime.next(true, 5) == ChimeStep::None);
  CHECK(chime.next(true, 0xffffffffu) == ChimeStep::Play);
  CHECK(chime.next(true, 0) == ChimeStep::Play);
  CHECK(chime.next(false, 0) == ChimeStep::Stop);
}

static void completionAudioTests() {
  static PresentationPolicy policy;
  EventChimePolicy completion;
  EventChimePolicy approval;
  const auto done = findEventState("turn.completed");
  const auto thinking = findEventState("turn.started");
  const auto waiting = findEventState("approval.requested");
  const auto error = findEventState("turn.failed");

  policy.hello(100);
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(policy.receive(done, "old-boot-completion", 99));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(policy.receive(thinking, "first-work", 101));
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(policy.receive(done, "first-completion", 102));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::Play);
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(!policy.receive(done, "first-completion", 102));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::None);

  // Consecutive completed turns still notify even if the UI never drew the next turn's start.
  CHECK(policy.receive(done, "second-completion", 103));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::Play);
  CHECK(policy.receive(waiting, "approval-after-completion", 104));
  CHECK(approval.next(true, policy.approvalSoundGeneration()) == ChimeStep::Play);
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::Stop);
  CHECK(policy.receive(done, "completed-after-approval", 105));
  CHECK(approval.next(false, policy.approvalSoundGeneration()) == ChimeStep::Stop);
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::Play);
  CHECK(policy.receive(error, "failed-turn", 106));
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::Stop);
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(policy.receive(thinking, "next-turn", 107));
  CHECK(!policy.receive(done, "completed-after-approval", 105));
  CHECK(!strcmp(policy.state(), "thinking"));
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::None);

  CHECK(policy.receive(done, "completion-before-disconnect", 108));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::Play);
  policy.disconnect();
  CHECK(completion.next(false, policy.celebrationGeneration()) == ChimeStep::Stop);
  policy.hello(200);
  CHECK(policy.receive(done, "completion-before-disconnect", 108));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::None);
  policy.hello(300);
  CHECK(policy.receive(done, "unknown-reconnect-snapshot", 299));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::None);
  CHECK(policy.receive(done, "live-after-reconnect", 301));
  CHECK(completion.next(true, policy.celebrationGeneration()) == ChimeStep::Play);
}

void setup() {
  Serial.begin(115200);
  delay(1800);
  headTests();
  headStartupTests();
  motionTests();
  protocolTests();
  controlProtocolTests();
  presentationTests();
  approvalAudioTests();
  completionAudioTests();
}

void loop() {
  Serial.printf("LOGIC_TEST_RESULT checks=%d failures=%d\n", checks, failures);
  for (int index = 0; index < failures && index < 32; ++index) {
    Serial.printf("FAIL line=%d\n", failedLines[index]);
  }
  delay(3000);
}
