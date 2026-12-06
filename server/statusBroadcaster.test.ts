import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { createDeviceHelloMessage } from "../src/domain/statusProtocol";
import { createBridgeServer } from "./statusBroadcaster";

async function reservePort() {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  return port;
}

describe("statusBroadcaster", { concurrency: true }, () => {
  test(
    "heartbeat removes a silent peer and preserves a responding peer",
    { timeout: 5000 },
    async () => {
      const port = await reservePort();
      const bridge = createBridgeServer({
        host: "127.0.0.1",
        port,
        statusPath: "/status",
        bridgeSource: "test",
        heartbeatMs: 25,
      });
      await new Promise<void>((resolve) => bridge.listen(resolve));
      const good = new WebSocket(`ws://127.0.0.1:${port}/status`);
      const silent = new WebSocket(`ws://127.0.0.1:${port}/status`, { autoPong: false });
      try {
        const removed = once(silent, "close");
        await Promise.all([once(good, "open"), once(silent, "open")]);
        await removed;
        await delay(65);
        assert.equal(bridge.getClientCount(), 1);
        assert.equal(good.readyState, WebSocket.OPEN);
      } finally {
        good.terminate();
        silent.terminate();
        await new Promise<void>((resolve) => bridge.close(resolve));
      }
    },
  );

  test("health distinguishes registered firmware from generic websocket clients", async () => {
    const port = await reservePort();
    const bridge = createBridgeServer({
      host: "127.0.0.1",
      port,
      statusPath: "/status",
      bridgeSource: "test",
    });
    await new Promise<void>((resolve) => bridge.listen(resolve));
    const client = new WebSocket(`ws://127.0.0.1:${port}/status`);
    try {
      await once(client, "open");
      const genericHealth = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      assert.equal(genericHealth.ok, true);
      assert.equal(genericHealth.service, "agent-indicator-bridge");
      assert.equal(genericHealth.source, "test");
      assert.equal(genericHealth.clients, 1);
      assert.equal(genericHealth.devices, 0);
      client.send(JSON.stringify(createDeviceHelloMessage()));
      await delay(10);
      const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      assert.equal(health.clients, 1);
      assert.equal(health.devices, 1);
    } finally {
      client.terminate();
      await new Promise<void>((resolve) => bridge.close(resolve));
    }
  });
});
