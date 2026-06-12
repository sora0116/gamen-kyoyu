import { describe, expect, it, vi } from "vitest";
import { RoomStore } from "../src/room-store.js";

describe("RoomStore", () => {
  it("creates unguessable URL-safe tokens", () => {
    const store = new RoomStore(300_000);
    const first = store.create();
    const second = store.create();
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(first.token).not.toBe(second.token);
  });

  it("keeps an empty room during its grace period and expires it afterward", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-12T00:00:00Z"));
    const store = new RoomStore(300_000);
    const room = store.create();
    store.markEmpty(room.token);
    vi.advanceTimersByTime(299_999);
    expect(store.getActive(room.token).token).toBe(room.token);
    vi.advanceTimersByTime(1);
    expect(() => store.getActive(room.token)).toThrow("ルームは終了しました。");
    vi.useRealTimers();
  });

  it("cancels expiration when a participant reconnects", () => {
    const store = new RoomStore(1);
    const room = store.create();
    store.markEmpty(room.token);
    store.markOccupied(room.token);
    expect(store.invalidateExpired(Date.now() + 10_000)).toEqual([]);
  });
});
