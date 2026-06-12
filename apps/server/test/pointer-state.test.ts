import { describe, expect, it, vi } from "vitest";
import { assertPointerPlacement, RoomPointerState } from "../src/pointer-state.js";

const pointer = {
  producerId: "producer-1",
  participantId: "participant-1",
  displayName: "Sora",
  x: 0.25,
  y: 0.75,
};

describe("RoomPointerState", () => {
  it("expires the pointer after five seconds", () => {
    vi.useFakeTimers();
    const updates = vi.fn();
    const clears = vi.fn();
    const state = new RoomPointerState(updates, clears);

    state.update(pointer, 1_000);
    expect(state.value?.expiresAt).toBe(new Date(6_000).toISOString());
    vi.advanceTimersByTime(4_999);
    expect(state.value).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(state.value).toBeUndefined();
    expect(clears).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("does not let an old timer clear a newer update", () => {
    vi.useFakeTimers();
    const clears = vi.fn();
    const state = new RoomPointerState(vi.fn(), clears);

    state.update(pointer, 1_000);
    vi.advanceTimersByTime(4_000);
    state.update({ ...pointer, x: 0.5 }, 5_000);
    vi.advanceTimersByTime(1_000);
    expect(state.value?.x).toBe(0.5);
    expect(clears).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4_000);
    expect(state.value).toBeUndefined();
    expect(clears).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});

describe("assertPointerPlacement", () => {
  const participant = {
    id: "participant-1",
    displayName: "Sora",
    isSharing: false,
    joinedAt: new Date(0).toISOString(),
  };

  it("accepts normalized coordinates on another participant's share", () => {
    expect(() => assertPointerPlacement({
      x: 0.5,
      y: 1,
      participant,
      producerOwner: "participant-2",
    })).not.toThrow();
  });

  it("rejects invalid coordinates and unauthorized operators", () => {
    expect(() => assertPointerPlacement({ x: -0.1, y: 0.5, participant, producerOwner: "participant-2" }))
      .toThrow("ポインタ座標が不正です。");
    expect(() => assertPointerPlacement({ x: 0.5, y: 0.5, participant: { ...participant, isSharing: true }, producerOwner: "participant-2" }))
      .toThrow("画面共有中はポインタを操作できません。");
    expect(() => assertPointerPlacement({ x: 0.5, y: 0.5, participant, producerOwner: participant.id }))
      .toThrow("自分の共有画面は指せません。");
    expect(() => assertPointerPlacement({ x: 0.5, y: 0.5, participant }))
      .toThrow("共有画面が見つかりません。");
  });
});
