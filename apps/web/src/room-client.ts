import { Device } from "mediasoup-client";
import type {
  Consumer,
  Device as DeviceType,
  Producer,
  Transport,
} from "mediasoup-client/types";
import type {
  ClientRequest,
  RoomSnapshot,
  ServerEvent,
  Share,
  SharedPointer,
  TransportOptions,
  WireServerMessage,
} from "@gamen-kyoyu/shared";

export type RemoteShare = Share & {
  consumerId: string;
  stream: MediaStream;
};

export type LocalShare = {
  producerId: string;
  stream: MediaStream;
};

type Listeners = {
  snapshot: (snapshot: RoomSnapshot) => void;
  remoteShare: (share: RemoteShare) => void;
  shareStopped: (producerId: string) => void;
  error: (message: string) => void;
  closed: () => void;
  localShareStopped: () => void;
  pointerUpdated: (pointer: SharedPointer | null) => void;
};

export class RoomClient {
  private socket?: WebSocket;
  private device?: DeviceType;
  private sendTransport?: Transport;
  private recvTransport?: Transport;
  private producer?: Producer;
  private readonly consumers = new Map<string, Consumer>();
  private readonly pending = new Map<string, { resolve: (data: unknown) => void; reject: (error: Error) => void }>();
  private snapshot: RoomSnapshot = { participants: [], shares: [] };
  private participantId = "";
  private pointerTimer?: number;
  private pendingPointer?: { producerId: string; x: number; y: number };
  private lastPointerSentAt = 0;

  constructor(
    private readonly token: string,
    private readonly listeners: Listeners,
  ) {}

  async join(displayName: string): Promise<void> {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.socket = new WebSocket(`${protocol}//${location.host}/ws/rooms/${this.token}`);
    await new Promise<void>((resolve, reject) => {
      this.socket!.addEventListener("open", () => resolve(), { once: true });
      this.socket!.addEventListener("error", () => reject(new Error("ルームに接続できませんでした。")), {
        once: true,
      });
    });
    this.socket.addEventListener("message", (event) => void this.onMessage(event.data as string));
    this.socket.addEventListener("close", () => {
      this.rejectPending("サーバーとの接続が切れました。");
      this.listeners.closed();
    });

    const joined = await this.request<{
      participantId: string;
      routerRtpCapabilities: Parameters<DeviceType["load"]>[0]["routerRtpCapabilities"];
      snapshot: RoomSnapshot;
      pointer?: SharedPointer;
    }>("join", { displayName });
    this.participantId = joined.participantId;
    this.snapshot = joined.snapshot;
    this.device = new Device();
    await this.device.load({ routerRtpCapabilities: joined.routerRtpCapabilities });
    this.recvTransport = await this.createTransport("recv");
    this.listeners.snapshot(this.snapshot);
    this.listeners.pointerUpdated(joined.pointer ?? null);
    await Promise.all(this.snapshot.shares.filter((share) => share.participantId !== this.participantId).map((share) => this.consume(share)));
  }

  async startSharing(): Promise<LocalShare> {
    if (this.producer) throw new Error("すでに画面を共有しています。");
    if (!this.device?.canProduce("video")) throw new Error("このブラウザでは画面共有を開始できません。");
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 15, max: 30 } },
      audio: false,
    });
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error("共有する画面を取得できませんでした。");
    try {
      this.sendTransport ??= await this.createTransport("send");
      this.producer = await this.sendTransport.produce({
        track,
        encodings: [
          { rid: "q", maxBitrate: 250_000, scaleResolutionDownBy: 4 },
          { rid: "h", maxBitrate: 900_000, scaleResolutionDownBy: 2 },
          { rid: "f", maxBitrate: 3_000_000, scaleResolutionDownBy: 1 },
        ],
        codecOptions: { videoGoogleStartBitrate: 1000 },
        appData: { source: "screen" },
      });
      track.addEventListener("ended", () => void this.stopSharing(), { once: true });
      return { producerId: this.producer.id, stream };
    } catch (error) {
      track.stop();
      throw error;
    }
  }

  updatePointer(producerId: string, x: number, y: number): void {
    this.pendingPointer = { producerId, x, y };
    const wait = Math.max(0, 60 - (performance.now() - this.lastPointerSentAt));
    if (this.pointerTimer !== undefined) return;
    this.pointerTimer = window.setTimeout(() => {
      this.pointerTimer = undefined;
      const pointer = this.pendingPointer;
      this.pendingPointer = undefined;
      if (!pointer) return;
      this.lastPointerSentAt = performance.now();
      void this.request("pointer.set", pointer).catch((error) => this.listeners.error(this.errorMessage(error)));
    }, wait);
  }

  clearPointer(): void {
    this.pendingPointer = undefined;
    if (this.pointerTimer !== undefined) {
      window.clearTimeout(this.pointerTimer);
      this.pointerTimer = undefined;
    }
    void this.request("pointer.clear", {}).catch(() => undefined);
  }

  async stopSharing(): Promise<void> {
    const producer = this.producer;
    if (!producer) return;
    this.producer = undefined;
    producer.track?.stop();
    producer.close();
    this.listeners.localShareStopped();
    await this.request("producer.close", { producerId: producer.id }).catch(() => undefined);
  }

  async setFocused(producerId: string | null): Promise<void> {
    await Promise.all(
      [...this.consumers.entries()].map(([id, consumer]) =>
        this.request("consumer.layers", {
          consumerId: consumer.id,
          spatialLayer: id === producerId ? 2 : 0,
        }).catch(() => undefined),
      ),
    );
  }

  close(): void {
    if (this.pointerTimer !== undefined) window.clearTimeout(this.pointerTimer);
    void this.stopSharing();
    for (const consumer of this.consumers.values()) consumer.close();
    this.recvTransport?.close();
    this.sendTransport?.close();
    this.socket?.close();
  }

  private async createTransport(direction: "send" | "recv"): Promise<Transport> {
    if (!this.device) throw new Error("Deviceが初期化されていません。");
    const options = await this.request<TransportOptions>("transport.create", { direction });
    const transport =
      direction === "send"
        ? this.device.createSendTransport(options as Parameters<DeviceType["createSendTransport"]>[0])
        : this.device.createRecvTransport(options as Parameters<DeviceType["createRecvTransport"]>[0]);
    transport.on("connect", ({ dtlsParameters }, callback, errback) => {
      this.request("transport.connect", { transportId: transport.id, dtlsParameters }).then(() => callback(), errback);
    });
    if (direction === "send") {
      transport.on("produce", ({ kind, rtpParameters, appData }, callback, errback) => {
        this.request<{ producerId: string }>("producer.create", {
          transportId: transport.id,
          kind: kind as "video",
          rtpParameters,
          appData,
        }).then(({ producerId }) => callback({ id: producerId }), errback);
      });
    }
    return transport;
  }

  private async consume(share: Share): Promise<void> {
    if (!this.device || !this.recvTransport || this.consumers.has(share.producerId)) return;
    const options = await this.request<{
      id: string;
      producerId: string;
      kind: "video";
      rtpParameters: Parameters<Transport["consume"]>[0]["rtpParameters"];
    }>("consumer.create", {
      transportId: this.recvTransport.id,
      producerId: share.producerId,
      rtpCapabilities: this.device.rtpCapabilities,
    });
    const consumer = await this.recvTransport.consume(options);
    this.consumers.set(share.producerId, consumer);
    await this.request("consumer.resume", { consumerId: consumer.id });
    this.listeners.remoteShare({
      ...share,
      consumerId: consumer.id,
      stream: new MediaStream([consumer.track]),
    });
  }

  private async onMessage(raw: string): Promise<void> {
    const message = JSON.parse(raw) as WireServerMessage;
    if (message.type === "response") {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      this.pending.delete(message.requestId);
      message.ok ? pending.resolve(message.data) : pending.reject(new Error(message.error));
      return;
    }
    await this.handleEvent(message);
  }

  private async handleEvent(message: ServerEvent): Promise<void> {
    switch (message.event) {
      case "participant.joined":
        this.snapshot.participants.push(message.data);
        this.listeners.snapshot({ ...this.snapshot, participants: [...this.snapshot.participants] });
        break;
      case "participant.left":
        this.snapshot.participants = this.snapshot.participants.filter((item) => item.id !== message.data.participantId);
        this.listeners.snapshot({ ...this.snapshot, participants: [...this.snapshot.participants] });
        break;
      case "share.started":
        this.snapshot.shares.push(message.data);
        this.snapshot.participants = this.snapshot.participants.map((participant) =>
          participant.id === message.data.participantId ? { ...participant, isSharing: true } : participant,
        );
        this.listeners.snapshot({ ...this.snapshot, participants: [...this.snapshot.participants], shares: [...this.snapshot.shares] });
        if (message.data.participantId !== this.participantId) {
          await this.consume(message.data).catch((error) => this.listeners.error(this.errorMessage(error)));
        }
        break;
      case "share.stopped": {
        this.snapshot.shares = this.snapshot.shares.filter((share) => share.producerId !== message.data.producerId);
        this.snapshot.participants = this.snapshot.participants.map((participant) =>
          participant.id === message.data.participantId ? { ...participant, isSharing: false } : participant,
        );
        const consumer = this.consumers.get(message.data.producerId);
        consumer?.close();
        this.consumers.delete(message.data.producerId);
        this.listeners.shareStopped(message.data.producerId);
        this.listeners.snapshot({ ...this.snapshot, participants: [...this.snapshot.participants], shares: [...this.snapshot.shares] });
        break;
      }
      case "pointer.updated":
        this.listeners.pointerUpdated(message.data);
        break;
      case "pointer.cleared":
        this.listeners.pointerUpdated(null);
        break;
      case "room.snapshot":
        this.snapshot = message.data;
        this.listeners.snapshot(message.data);
        break;
      case "room.closed":
        this.listeners.error("このルームは終了しました。");
        this.close();
        break;
    }
  }

  private request<T = Record<string, never>>(action: ClientRequest["action"], data: unknown): Promise<T> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("サーバーに接続されていません。"));
    }
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      this.socket!.send(JSON.stringify({ requestId, action, data }));
      window.setTimeout(() => {
        if (this.pending.delete(requestId)) reject(new Error("サーバーから応答がありません。"));
      }, 15_000);
    });
  }

  private rejectPending(message: string): void {
    for (const pending of this.pending.values()) pending.reject(new Error(message));
    this.pending.clear();
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "映像を受信できませんでした。";
  }
}
