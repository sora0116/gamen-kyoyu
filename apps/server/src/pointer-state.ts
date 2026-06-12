import type { Participant, SharedPointer } from "@gamen-kyoyu/shared";
import { AppError } from "./errors.js";

export type PointerInput = Omit<SharedPointer, "expiresAt">;

export function assertPointerPlacement({
  x,
  y,
  participant,
  producerOwner,
}: {
  x: number;
  y: number;
  participant?: Participant;
  producerOwner?: string;
}): Participant {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    throw new AppError("ポインタ座標が不正です。");
  }
  if (!participant) throw new AppError("先にルームへ参加してください。", 401);
  if (participant.isSharing) throw new AppError("画面共有中はポインタを操作できません。", 409);
  if (!producerOwner) throw new AppError("共有画面が見つかりません。", 404);
  if (producerOwner === participant.id) throw new AppError("自分の共有画面は指せません。", 409);
  return participant;
}

export class RoomPointerState {
  private current?: SharedPointer;
  private timer?: NodeJS.Timeout;
  private generation = 0;

  constructor(
    private readonly onUpdate: (pointer: SharedPointer) => void,
    private readonly onClear: () => void,
    private readonly ttlMs = 5000,
  ) {}

  get value(): SharedPointer | undefined {
    return this.current;
  }

  update(input: PointerInput, now = Date.now()): SharedPointer {
    const generation = ++this.generation;
    const pointer = { ...input, expiresAt: new Date(now + this.ttlMs).toISOString() };
    if (this.timer) clearTimeout(this.timer);
    this.current = pointer;
    this.timer = setTimeout(() => {
      if (this.generation === generation) this.clear();
    }, this.ttlMs);
    this.timer.unref();
    this.onUpdate(pointer);
    return pointer;
  }

  clear(): boolean {
    if (!this.current) return false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.current = undefined;
    this.generation += 1;
    this.onClear();
    return true;
  }
}
