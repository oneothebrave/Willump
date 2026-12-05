import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createAgyHookEventPublisher, isAgyHookEvent } from "./hooks/agyEvents";
import { createAgentEventMessage, normalizeAgentEvent } from "../../src/domain/statusProtocol";
import type { StatusSource } from "./statusSource";

const SOURCE_NAME = "agy-cli-hooks";
const MAX_BODY_BYTES = 4096;
const REQUEST_TIMEOUT_MS = 2000;

type AgyHookPublisher = ReturnType<typeof createAgyHookEventPublisher>;
type SessionResetRequest = {
  expectedSessionId: string | null;
  expectedTurnId: string | null;
};

function sendJson(response: ServerResponse, status: number, value: unknown = {}) {
  response.writeHead(status).end(JSON.stringify(value));
}

function isSessionResetRequest(value: unknown): value is SessionResetRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const fields = value as Record<string, unknown>;
  return [fields.expectedSessionId, fields.expectedTurnId].every(
    (field) => field === null || typeof field === "string",
  );
}

function handlePayload(
  path: string | undefined,
  body: string,
  response: ServerResponse,
  publisher: AgyHookPublisher,
) {
  try {
    const payload: unknown = JSON.parse(body);

    if (path === "/session/reset") {
      if (!isSessionResetRequest(payload)) {
        sendJson(response, 400);
        return;
      }

      const reset = publisher.reset(payload.expectedSessionId, payload.expectedTurnId);
      sendJson(response, reset ? 200 : 409, { reset });
      return;
    }

    if (!isAgyHookEvent(payload)) {
      sendJson(response, 400);
      return;
    }

    sendJson(response, 200, { accepted: publisher.receive(payload) });
  } catch {
    sendJson(response, 400);
  }
}

function readRequestBody(
  request: IncomingMessage,
  response: ServerResponse,
  onBody: (body: string) => void,
) {
  let body = "";
  let receivedBytes = 0;

  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    receivedBytes += Buffer.byteLength(chunk);
    if (receivedBytes > MAX_BODY_BYTES) {
      sendJson(response, 413);
      request.destroy();
      return;
    }

    body += chunk;
  });
  request.on("error", () => {
    // A disconnected or oversized request has no body left to process.
  });
  request.on("end", () => {
    if (!response.writableEnded) {
      onBody(body);
    }
  });
}

function handleHookRequest(
  request: IncomingMessage,
  response: ServerResponse,
  publisher: AgyHookPublisher,
) {
  response.setHeader("Content-Type", "application/json");

  // No browser ingestion, no LAN ingress: the listener is loopback-only.
  if (request.headers.origin) {
    sendJson(response, 403);
    return;
  }

  if (request.method === "GET" && request.url === "/health") {
    sendJson(response, 200, {
      ok: true,
      source: SOURCE_NAME,
      ...publisher.status(),
    });
    return;
  }

  const isPostRoute =
    request.method === "POST" && (request.url === "/hook" || request.url === "/session/reset");
  if (!isPostRoute) {
    sendJson(response, 404);
    return;
  }

  if (request.headers["content-type"] !== "application/json") {
    sendJson(response, 415);
    return;
  }

  readRequestBody(request, response, (body) => {
    handlePayload(request.url, body, response, publisher);
  });
}

export function createAgyHooksSource(
  port = Number(process.env.AGENT_INDICATOR_HOOK_PORT ?? 8788),
): StatusSource {
  let server: ReturnType<typeof createServer> | undefined;

  return {
    name: SOURCE_NAME,
    startPublishing(runtime) {
      const publisher = createAgyHookEventPublisher(
        runtime.sendStatusMessage,
        process.env.AGENT_INDICATOR_HOOK_SESSION_ID,
      );

      server = createServer((request, response) => {
        handleHookRequest(request, response, publisher);
      });
      server.requestTimeout = REQUEST_TIMEOUT_MS;
      server.headersTimeout = REQUEST_TIMEOUT_MS;
      server.on("error", (error) => {
        console.error("[agy-hooks] listener failed:", error.message);
        process.exitCode = 1;
        // Do not leave a healthy-looking hardware stream with a dead source.
        process.emit("SIGTERM");
      });
      server.listen(port, "127.0.0.1", () => {
        console.log(`[agy-hooks] local receiver http://127.0.0.1:${port}/hook`);
        runtime.sendStatusMessage(
          createAgentEventMessage(
            normalizeAgentEvent({
              id: "hooks-ready",
              origin: "agy",
              type: "thread.idle",
              detail: "Waiting for an AGY prompt",
            }),
          ),
        );
      });
    },
    stop() {
      server?.close();
      server?.closeAllConnections();
    },
  };
}
