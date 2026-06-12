import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("TURN credentials", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.TURN_URLS = "turn:turn.example.com:3478,turns:turn.example.com:5349";
    process.env.TURN_SECRET = "test-secret";
  });

  it("generates coturn REST API compatible credentials", async () => {
    const { createIceServers } = await import("../src/turn.js");
    const servers = createIceServers("peer-1", 1_000_000);
    const username = "4600:peer-1";
    expect(servers[0]?.username).toBe(username);
    expect(servers[0]?.credential).toBe(createHmac("sha1", "test-secret").update(username).digest("base64"));
    expect(servers[0]?.urls).toHaveLength(2);
  });
});
