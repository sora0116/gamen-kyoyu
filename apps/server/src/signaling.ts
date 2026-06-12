import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Worker, DtlsParameters, MediaKind, RtpCapabilities, RtpParameters } from "mediasoup/types";
import { WebSocket, WebSocketServer } from "ws";
import {
  LIMITS,
  type ServerEvent,
  type SharedPointer,
  type WireClientMessage,
  type WireServerMessage,
} from "@gamen-kyoyu/shared";
import { config } from "./config.js";
import { AppError } from "./errors.js";
import { MediaRoom, type MediaEvent } from "./media.js";
import { assertPointerPlacement, RoomPointerState } from "./pointer-state.js";
import { RoomStore } from "./room-store.js";

type Session = {
  id: string;
  token: string;
  socket: WebSocket;
  room?: MediaRoom;
  joined: boolean;
  lastPointerAt: number;
};

export class SignalingServer {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  private readonly rooms = new Map<string, MediaRoom>();
  private readonly sessions = new Set<Session>();
  private readonly pointers = new Map<string, RoomPointerState>();

  constructor(
    private readonly worker: Worker,
    private readonly roomStore: RoomStore,
  ) {}

  handleUpgrade(request: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer): void {
    const origin = request.headers.origin;
    if (config.NODE_ENV !== "development" && origin !== config.PUBLIC_ORIGIN) {
      socket.destroy();
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    const match = url.pathname.match(/^\/ws\/rooms\/([A-Za-z0-9_-]{32})$/);
    if (!match?.[1]) {
      socket.destroy();
      return;
    }
    try {
      this.roomStore.getActive(match[1]);
    } catch {
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => this.accept(ws, match[1]!));
  }

  closeExpired(token: string): void {
    const room = this.rooms.get(token);
    if (!room) return;
    for (const session of this.sessions) {
      if (session.token === token) {
        this.send(session.socket, { type: "event", event: "room.closed", data: {} });
        session.socket.close(4001, "room expired");
      }
    }
    room.close();
    this.rooms.delete(token);
    this.clearPointer(token);
    this.pointers.delete(token);
  }

  private accept(socket: WebSocket, token: string): void {
    const session: Session = { id: randomUUID(), token, socket, joined: false, lastPointerAt: 0 };
    this.sessions.add(session);
    socket.on("message", (raw) => void this.onMessage(session, raw.toString()));
    socket.on("close", () => this.onClose(session));
    socket.on("error", () => socket.close());
  }

  private async onMessage(session: Session, raw: string): Promise<void> {
    let message: WireClientMessage;
    try {
      message = JSON.parse(raw) as WireClientMessage;
      if (!message.requestId || !message.action || !message.data) throw new Error();
      const data = await this.dispatch(session, message);
      this.send(session.socket, { type: "response", requestId: message.requestId, ok: true, data });
    } catch (error) {
      const requestId = typeof message! === "object" ? message.requestId : "invalid";
      const text = error instanceof AppError ? error.message : "リクエストを処理できませんでした。";
      if (!(error instanceof AppError)) console.error(error);
      this.send(session.socket, { type: "response", requestId, ok: false, error: text });
    }
  }

  private async dispatch(session: Session, message: WireClientMessage): Promise<unknown> {
    if (message.action === "join") {
      if (session.joined) throw new AppError("すでに参加しています。", 409);
      const displayName = message.data.displayName.trim();
      if (!displayName || displayName.length > LIMITS.displayNameLength) {
        throw new AppError(`表示名は1〜${LIMITS.displayNameLength}文字で入力してください。`);
      }
      const room = await this.getOrCreateRoom(session.token);
      const { snapshot } = room.addPeer(session.id, displayName);
      session.room = room;
      session.joined = true;
      this.roomStore.markOccupied(session.token);
      return {
        participantId: session.id,
        routerRtpCapabilities: room.router.rtpCapabilities,
        snapshot,
        pointer: this.pointers.get(session.token)?.value,
      };
    }

    const room = session.room;
    if (!session.joined || !room) throw new AppError("先にルームへ参加してください。", 401);
    switch (message.action) {
      case "transport.create":
        return room.createTransport(session.id);
      case "transport.connect":
        await room.connectTransport(
          session.id,
          message.data.transportId,
          message.data.dtlsParameters as DtlsParameters,
        );
        return {};
      case "producer.create": {
        const producer = await room.createProducer(
          session.id,
          message.data.transportId,
          message.data.kind as MediaKind,
          message.data.rtpParameters as RtpParameters,
          message.data.appData,
        );
        if (this.pointers.get(session.token)?.value?.participantId === session.id) {
          this.clearPointer(session.token);
        }
        return { producerId: producer.id };
      }
      case "producer.close":
        room.closeProducer(session.id, message.data.producerId);
        return {};
      case "consumer.create": {
        const consumer = await room.createConsumer(
          session.id,
          message.data.transportId,
          message.data.producerId,
          message.data.rtpCapabilities as RtpCapabilities,
        );
        return {
          id: consumer.id,
          producerId: consumer.producerId,
          kind: consumer.kind,
          rtpParameters: consumer.rtpParameters,
          type: consumer.type,
          producerPaused: consumer.producerPaused,
        };
      }
      case "consumer.resume":
        await room.resumeConsumer(session.id, message.data.consumerId);
        return {};
      case "consumer.layers":
        await room.setConsumerLayer(session.id, message.data.consumerId, message.data.spatialLayer);
        return {};
      case "pointer.set":
        this.setPointer(session, room, message.data.producerId, message.data.x, message.data.y);
        return {};
      case "pointer.clear":
        if (this.pointers.get(session.token)?.value?.participantId === session.id) {
          this.clearPointer(session.token);
        }
        return {};
    }
  }

  private async getOrCreateRoom(token: string): Promise<MediaRoom> {
    const existing = this.rooms.get(token);
    if (existing) return existing;
    const room = await MediaRoom.create(this.worker, token, (message, exceptPeerId) => {
      if (
        message.event === "share.stopped" &&
        this.pointers.get(token)?.value?.producerId === message.data.producerId
      ) {
        this.clearPointer(token);
      }
      this.broadcast(token, { type: "event", ...message }, exceptPeerId);
    });
    this.rooms.set(token, room);
    return room;
  }

  private broadcast(token: string, message: ServerEvent, exceptPeerId?: string): void {
    for (const session of this.sessions) {
      if (session.token === token && session.joined && session.id !== exceptPeerId) {
        this.send(session.socket, message);
      }
    }
  }

  private onClose(session: Session): void {
    this.sessions.delete(session);
    if (this.pointers.get(session.token)?.value?.participantId === session.id) {
      this.clearPointer(session.token);
    }
    session.room?.removePeer(session.id);
    if (session.room && session.room.peers.size === 0) this.roomStore.markEmpty(session.token);
  }

  private send(socket: WebSocket, message: WireServerMessage): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private setPointer(session: Session, room: MediaRoom, producerId: string, x: number, y: number): void {
    const now = Date.now();
    if (now - session.lastPointerAt < 50) throw new AppError("ポインタの更新が速すぎます。", 429);
    session.lastPointerAt = now;
    const producerOwner = room.getProducerOwner(producerId);
    const participant = assertPointerPlacement({
      x,
      y,
      participant: room.getParticipant(session.id),
      producerOwner,
    });

    const value: Omit<SharedPointer, "expiresAt"> = {
      producerId,
      participantId: session.id,
      displayName: participant.displayName,
      x,
      y,
    };
    this.pointerState(session.token).update(value, now);
  }

  private clearPointer(token: string): void {
    this.pointers.get(token)?.clear();
  }

  private pointerState(token: string): RoomPointerState {
    let state = this.pointers.get(token);
    if (!state) {
      state = new RoomPointerState(
        (pointer) => this.broadcast(token, { type: "event", event: "pointer.updated", data: pointer }),
        () => this.broadcast(token, { type: "event", event: "pointer.cleared", data: {} }),
      );
      this.pointers.set(token, state);
    }
    return state;
  }
}
