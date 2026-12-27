export const logLevels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof logLevels)[number];

interface LogContext {
    correlationId?: string;
    commandId?: string;
    eventId?: string;
    marketId?: string;
}

export function createLogger(
    service: string,
    minimum: LogLevel = "info",
    write = (line: string) => console.log(line),
) {
    return (level: LogLevel, message: string, context: LogContext = {}) => {
        if (logLevels.indexOf(level) < logLevels.indexOf(minimum)) return;

        const { correlationId, commandId, eventId, marketId } = context;
        write(
            JSON.stringify({
                timestamp: new Date().toISOString(),
                service,
                level,
                message,
                correlationId,
                commandId,
                eventId,
                marketId,
            }),
        );
    };
}
