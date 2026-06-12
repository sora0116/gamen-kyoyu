import * as mediasoup from "mediasoup";
import type {
  Consumer,
  DtlsParameters,
  MediaKind,
  Producer,
  Router,
  RtpCapabilities,
  RtpParameters,
  WebRtcTransport,
  Worker,
} from "mediasoup/types";
import { LIMITS, type Participant, type RoomSnapshot, type Share, type TransportOptions } from "@gamen-kyoyu/shared";
import { config } from "./config.js";
import { AppError } from "./errors.js";
import { createIceServers } from "./turn.js";

const mediaCodecs = [
  {
    kind: "video" as const,
    mimeType: "video/VP8" as const,
    clockRate: 90000,
    parameters: {},
    rtcpFeedback: [
      { type: "nack" },
      { type: "nack", parameter: "pli" },
      { type: "ccm", parameter: "fir" },
      { type: "goog-remb" },
      { type: "transport-cc" },
    ],
  },
];

export type Peer = {
  id: string;
  displayName: string;
  joinedAt: Date;
  transports: Map<string, WebRtcTransport>;
  producers: Map<string, Producer>;
  consumers: Map<string, Consumer>;
};

export type MediaEvent =
  | { event: "participant.joined"; data: Participant }
  | { event: "participant.left"; data: { participantId: string } }
  | { event: "share.started"; data: Share }
  | { event: "share.stopped"; data: { producerId: string; participantId: string } };

export class MediaRoom {
  readonly peers = new Map<string, Peer>();

  private constructor(
    readonly token: string,
    readonly router: Router,
    private readonly emit: (message: MediaEvent, exceptPeerId?: string) => void,
  ) {}

  static async create(worker: Worker, token: string, emit: MediaRoom["emit"]): Promise<MediaRoom> {
    const router = await worker.createRouter({ mediaCodecs });
    return new MediaRoom(token, router, emit);
  }

  addPeer(id: string, displayName: string): { peer: Peer; snapshot: RoomSnapshot } {
    if (this.peers.size >= LIMITS.maxParticipants) {
      throw new AppError(`参加人数の上限（${LIMITS.maxParticipants}人）に達しています。`, 409);
    }
    const peer: Peer = {
      id,
      displayName,
      joinedAt: new Date(),
      transports: new Map(),
      producers: new Map(),
      consumers: new Map(),
    };
    this.peers.set(id, peer);
    this.emit({ event: "participant.joined", data: this.toParticipant(peer) }, id);
    return { peer, snapshot: this.snapshot() };
  }

  removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    for (const producerId of [...peer.producers.keys()]) this.closeProducer(peerId, producerId);
    for (const consumer of peer.consumers.values()) consumer.close();
    for (const transport of peer.transports.values()) transport.close();
    this.peers.delete(peerId);
    this.emit({ event: "participant.left", data: { participantId: peerId } }, peerId);
  }

  async createTransport(peerId: string): Promise<TransportOptions> {
    const peer = this.peer(peerId);
    const listenInfos = [
      {
        protocol: "udp" as const,
        ip: config.MEDIASOUP_LISTEN_IP,
        announcedAddress: config.MEDIASOUP_ANNOUNCED_IP,
      },
      {
        protocol: "tcp" as const,
        ip: config.MEDIASOUP_LISTEN_IP,
        announcedAddress: config.MEDIASOUP_ANNOUNCED_IP,
      },
    ];
    const transport = await this.router.createWebRtcTransport({
      listenInfos,
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      initialAvailableOutgoingBitrate: 2_000_000,
    });
    await transport.setMaxIncomingBitrate(8_000_000);
    peer.transports.set(transport.id, transport);
    transport.on("dtlsstatechange", (state) => {
      if (state === "closed") {
        peer.transports.delete(transport.id);
        transport.close();
      }
    });
    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters,
      sctpParameters: transport.sctpParameters,
      iceServers: createIceServers(peerId),
    };
  }

  async connectTransport(peerId: string, transportId: string, dtlsParameters: DtlsParameters): Promise<void> {
    await this.transport(peerId, transportId).connect({ dtlsParameters });
  }

  async createProducer(
    peerId: string,
    transportId: string,
    kind: MediaKind,
    rtpParameters: RtpParameters,
    appData: Record<string, unknown> = {},
  ): Promise<Producer> {
    const peer = this.peer(peerId);
    if (kind !== "video") throw new AppError("画面共有映像以外は送信できません。");
    if (peer.producers.size > 0) throw new AppError("1人が共有できる画面は1つです。", 409);
    if (this.shares().length >= LIMITS.maxScreenShares) {
      throw new AppError(`同時共有の上限（${LIMITS.maxScreenShares}画面）に達しています。`, 409);
    }
    const producer = await this.transport(peerId, transportId).produce({
      kind,
      rtpParameters,
      appData: { ...appData, participantId: peerId, displayName: peer.displayName, source: "screen" },
    });
    peer.producers.set(producer.id, producer);
    producer.on("transportclose", () => this.handleProducerClosed(peer, producer));
    this.emit({
      event: "share.started",
      data: { producerId: producer.id, participantId: peerId, displayName: peer.displayName },
    });
    return producer;
  }

  closeProducer(peerId: string, producerId: string): void {
    const peer = this.peer(peerId);
    const producer = peer.producers.get(producerId);
    if (!producer) return;
    producer.close();
    this.handleProducerClosed(peer, producer);
  }

  async createConsumer(
    peerId: string,
    transportId: string,
    producerId: string,
    rtpCapabilities: RtpCapabilities,
  ): Promise<Consumer> {
    const peer = this.peer(peerId);
    if (!this.router.canConsume({ producerId, rtpCapabilities })) {
      throw new AppError("このブラウザでは共有映像を受信できません。", 409);
    }
    const consumer = await this.transport(peerId, transportId).consume({
      producerId,
      rtpCapabilities,
      paused: true,
      appData: { producerId },
    });
    peer.consumers.set(consumer.id, consumer);
    consumer.on("transportclose", () => peer.consumers.delete(consumer.id));
    consumer.on("producerclose", () => {
      peer.consumers.delete(consumer.id);
      consumer.close();
    });
    return consumer;
  }

  async resumeConsumer(peerId: string, consumerId: string): Promise<void> {
    await this.consumer(peerId, consumerId).resume();
  }

  async setConsumerLayer(peerId: string, consumerId: string, spatialLayer: number): Promise<void> {
    const layer = Math.max(0, Math.min(2, Math.trunc(spatialLayer)));
    await this.consumer(peerId, consumerId).setPreferredLayers({ spatialLayer: layer });
  }

  snapshot(): RoomSnapshot {
    return {
      participants: [...this.peers.values()].map((peer) => this.toParticipant(peer)),
      shares: this.shares(),
    };
  }

  getParticipant(peerId: string): Participant | undefined {
    const peer = this.peers.get(peerId);
    return peer ? this.toParticipant(peer) : undefined;
  }

  getProducerOwner(producerId: string): string | undefined {
    for (const peer of this.peers.values()) {
      if (peer.producers.has(producerId)) return peer.id;
    }
    return undefined;
  }

  close(): void {
    for (const peerId of [...this.peers.keys()]) this.removePeer(peerId);
    this.router.close();
  }

  private shares(): Share[] {
    return [...this.peers.values()].flatMap((peer) =>
      [...peer.producers.values()].map((producer) => ({
        producerId: producer.id,
        participantId: peer.id,
        displayName: peer.displayName,
      })),
    );
  }

  private handleProducerClosed(peer: Peer, producer: Producer): void {
    if (!peer.producers.delete(producer.id)) return;
    this.emit({
      event: "share.stopped",
      data: { producerId: producer.id, participantId: peer.id },
    });
  }

  private peer(peerId: string): Peer {
    const peer = this.peers.get(peerId);
    if (!peer) throw new AppError("先にルームへ参加してください。", 401);
    return peer;
  }

  private transport(peerId: string, transportId: string): WebRtcTransport {
    const transport = this.peer(peerId).transports.get(transportId);
    if (!transport) throw new AppError("Transportが見つかりません。", 404);
    return transport;
  }

  private consumer(peerId: string, consumerId: string): Consumer {
    const consumer = this.peer(peerId).consumers.get(consumerId);
    if (!consumer) throw new AppError("Consumerが見つかりません。", 404);
    return consumer;
  }

  private toParticipant(peer: Peer): Participant {
    return {
      id: peer.id,
      displayName: peer.displayName,
      isSharing: peer.producers.size > 0,
      joinedAt: peer.joinedAt.toISOString(),
    };
  }
}

export async function createMediaWorker(): Promise<Worker> {
  const worker = await mediasoup.createWorker({
    logLevel: config.NODE_ENV === "production" ? "warn" : "error",
    rtcMinPort: config.MEDIASOUP_MIN_PORT,
    rtcMaxPort: config.MEDIASOUP_MAX_PORT,
  });
  worker.on("died", (error) => {
    console.error("mediasoup worker died", error);
    setTimeout(() => process.exit(1), 2000);
  });
  return worker;
}
