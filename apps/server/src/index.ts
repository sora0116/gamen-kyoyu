import { createServer } from "node:http";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { config } from "./config.js";
import { AppError } from "./errors.js";
import { createMediaWorker } from "./media.js";
import { RoomStore } from "./room-store.js";
import { SignalingServer } from "./signaling.js";

const app = express();
app.set("trust proxy", 1);
app.use(
  helmet({
    referrerPolicy: { policy: "no-referrer" },
    contentSecurityPolicy: false,
  }),
);
app.use(cors({ origin: config.PUBLIC_ORIGIN }));
app.use(express.json({ limit: "16kb" }));

const roomStore = new RoomStore(config.ROOM_EMPTY_TTL_MS);
const createRoomLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });

app.get("/api/health", (_request, response) => response.json({ ok: true }));
app.post("/api/rooms", createRoomLimiter, (_request, response) => {
  const room = roomStore.create();
  roomStore.markEmpty(room.token);
  response.status(201).json({ token: room.token, path: `/rooms/${room.token}` });
});
app.get("/api/rooms/:token", (request, response, next) => {
  try {
    roomStore.getActive(request.params.token);
    response.json({ active: true });
  } catch (error) {
    next(error);
  }
});
app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const status = error instanceof AppError ? error.status : 500;
  response.status(status).json({ error: error instanceof AppError ? error.message : "サーバーエラーが発生しました。" });
});

const worker = await createMediaWorker();
const signaling = new SignalingServer(worker, roomStore);
const server = createServer(app);
server.on("upgrade", (request, socket, head) => signaling.handleUpgrade(request, socket, head));

const expiryTimer = setInterval(() => {
  for (const token of roomStore.invalidateExpired()) signaling.closeExpired(token);
}, 10_000);
expiryTimer.unref();

server.listen(config.PORT, () => {
  console.log(`server listening on http://localhost:${config.PORT}`);
});

async function shutdown(): Promise<void> {
  clearInterval(expiryTimer);
  server.close();
  worker.close();
}

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
