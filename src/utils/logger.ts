type LogFields = Record<string, unknown>;

function writeLog(
  level: "info" | "warn" | "error",
  event: string,
  fields: LogFields = {}
): void {
  const record = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  });

  if (level === "error") {
    console.error(record);
  } else {
    console.log(record);
  }
}

export const logger = {
  info: (event: string, fields?: LogFields) =>
    writeLog("info", event, fields),
  warn: (event: string, fields?: LogFields) =>
    writeLog("warn", event, fields),
  error: (event: string, fields?: LogFields) =>
    writeLog("error", event, fields),
};
