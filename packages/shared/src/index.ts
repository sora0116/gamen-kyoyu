export const LIMITS = {
  maxParticipants: 30,
  maxScreenShares: 4,
  displayNameLength: 40,
} as const;

export type Participant = {
  id: string;
  displayName: string;
  isSharing: boolean;
  joinedAt: string;
};

export type Share = {
  producerId: string;
  participantId: string;
  displayName: string;
};

export type SharedPointer = {
  producerId: string;
  participantId: string;
  displayName: string;
  x: number;
  y: number;
  expiresAt: string;
};

export type RoomSnapshot = {
  participants: Participant[];
  shares: Share[];
};

export type TransportOptions = {
  id: string;
  iceParameters: unknown;
  iceCandidates: unknown[];
  dtlsParameters: unknown;
  sctpParameters?: unknown;
  iceServers?: RTCIceServer[];
};

export type ClientRequest =
  | { action: "join"; data: { displayName: string } }
  | { action: "transport.create"; data: { direction: "send" | "recv" } }
  | { action: "transport.connect"; data: { transportId: string; dtlsParameters: unknown } }
  | {
      action: "producer.create";
      data: { transportId: string; kind: "video"; rtpParameters: unknown; appData?: Record<string, unknown> };
    }
  | { action: "producer.close"; data: { producerId: string } }
  | {
      action: "consumer.create";
      data: { transportId: string; producerId: string; rtpCapabilities: unknown };
    }
  | { action: "consumer.resume"; data: { consumerId: string } }
  | { action: "consumer.layers"; data: { consumerId: string; spatialLayer: number } }
  | { action: "pointer.set"; data: { producerId: string; x: number; y: number } }
  | { action: "pointer.clear"; data: Record<string, never> };

export type ServerResponse =
  | { type: "response"; requestId: string; ok: true; data?: unknown }
  | { type: "response"; requestId: string; ok: false; error: string };

export type ServerEvent =
  | { type: "event"; event: "room.snapshot"; data: RoomSnapshot }
  | { type: "event"; event: "participant.joined"; data: Participant }
  | { type: "event"; event: "participant.left"; data: { participantId: string } }
  | { type: "event"; event: "share.started"; data: Share }
  | { type: "event"; event: "share.stopped"; data: { producerId: string; participantId: string } }
  | { type: "event"; event: "pointer.updated"; data: SharedPointer }
  | { type: "event"; event: "pointer.cleared"; data: Record<string, never> }
  | { type: "event"; event: "room.closed"; data: Record<string, never> };

export type WireClientMessage = ClientRequest & { requestId: string };
export type WireServerMessage = ServerResponse | ServerEvent;
