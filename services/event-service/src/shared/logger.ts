import { pino, type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

export interface LoggerOptions {
  level: string;
  nodeEnv: string;
}

export function createLogger({ level, nodeEnv }: LoggerOptions): Logger {
  return pino({
    level,
    ...(nodeEnv === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
  });
}
