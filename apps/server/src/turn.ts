import { createHmac } from "node:crypto";
import { config } from "./config.js";

export function createIceServers(peerId: string, now = Date.now()): RTCIceServer[] {
  if (!config.TURN_URLS || !config.TURN_SECRET) return [];
  const username = `${Math.floor(now / 1000) + 3600}:${peerId}`;
  const credential = createHmac("sha1", config.TURN_SECRET).update(username).digest("base64");
  return [
    {
      urls: config.TURN_URLS.split(",").map((url) => url.trim()).filter(Boolean),
      username,
      credential,
    },
  ];
}
