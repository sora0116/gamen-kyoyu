import { randomBytes } from "node:crypto";
import { AppError } from "./errors.js";

export type RoomRecord = {
  token: string;
  createdAt: Date;
  invalidatedAt?: Date;
  emptySince?: Date;
};

export class RoomStore {
  private readonly rooms = new Map<string, RoomRecord>();

  constructor(private readonly emptyTtlMs: number) {}

  create(): RoomRecord {
    const token = randomBytes(24).toString("base64url");
    const room = { token, createdAt: new Date() };
    this.rooms.set(token, room);
    return room;
  }

  getActive(token: string): RoomRecord {
    const room = this.rooms.get(token);
    if (!room || room.invalidatedAt) {
      throw new AppError("ルームが見つからないか、終了しています。", 404);
    }
    if (room.emptySince && Date.now() - room.emptySince.getTime() >= this.emptyTtlMs) {
      room.invalidatedAt = new Date();
      throw new AppError("ルームは終了しました。", 410);
    }
    return room;
  }

  markOccupied(token: string): void {
    this.getActive(token).emptySince = undefined;
  }

  markEmpty(token: string): void {
    const room = this.rooms.get(token);
    if (room && !room.invalidatedAt) room.emptySince = new Date();
  }

  invalidateExpired(now = Date.now()): string[] {
    const expired: string[] = [];
    for (const room of this.rooms.values()) {
      if (!room.invalidatedAt && room.emptySince && now - room.emptySince.getTime() >= this.emptyTtlMs) {
        room.invalidatedAt = new Date(now);
        expired.push(room.token);
      }
    }
    return expired;
  }
}
