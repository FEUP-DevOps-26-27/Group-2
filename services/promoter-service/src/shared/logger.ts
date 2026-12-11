import { pino, type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

export interface LoggerOptions {
  level: string;
  nodeEnv: string;
}

export function createLogger({ level, nodeEnv }: LoggerOptions): Logger {
  // Pretty output only for a developer's terminal; containers (even with NODE_ENV=development)
  // write JSON with level names so Loki can parse them.
  const pretty = nodeEnv === 'development' && process.stdout.isTTY;
  return pino({
    level,
    ...(pretty
      ? { transport: { target: 'pino-pretty' } }
      : { formatters: { level: (label: string) => ({ level: label }) } }),
  });
}

