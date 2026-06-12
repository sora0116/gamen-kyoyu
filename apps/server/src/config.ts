import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  PUBLIC_ORIGIN: z.string().url().default("http://localhost:5173"),
  MEDIASOUP_LISTEN_IP: z.string().default("0.0.0.0"),
  MEDIASOUP_ANNOUNCED_IP: z.string().optional(),
  MEDIASOUP_MIN_PORT: z.coerce.number().int().default(20000),
  MEDIASOUP_MAX_PORT: z.coerce.number().int().default(20100),
  ROOM_EMPTY_TTL_MS: z.coerce.number().int().positive().default(300000),
  TURN_URLS: z.string().default(""),
  TURN_SECRET: z.string().default(""),
});

export const config = schema.parse(process.env);
