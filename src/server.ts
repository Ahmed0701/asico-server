import { createApp } from "./app.js";
import { env } from "./core/config/env.js";
import { logger } from "./core/config/logger.js";
import { prisma } from "./core/database/prisma.js";
import { errorAlerts } from "./core/monitoring/errorAlerts.js";
import { startSmallWorksAlertJob } from "./modules/notifications/index.js";

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "server started");
});

// The hourly check of the small works (due soon and overdue notifications, and the admins' digest email). Several instances may
// each run it: the job takes a database lock, so only one of them works at a time.
// Under a cluster only the first worker runs it.
const firstWorker = (process.env["ASICO_WORKER_INDEX"] ?? "0") === "0";
const alertJob = env.SMALL_WORKS_ALERT_JOB_ENABLED && firstWorker ? startSmallWorksAlertJob() : undefined;

server.on("error", (err) => {
  logger.fatal({ err }, "server failed to start");
  process.exit(1);
});

function closeServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

let shuttingDown = false;

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ reason }, "shutting down");

  setTimeout(() => {
    logger.error("shutdown timed out, forcing exit");
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS).unref();

  try {
    alertJob?.stop();
    // A crash's alert goes out before the process does.
    await errorAlerts.flush();
    await closeServer();
    await prisma.$disconnect();
    process.exit(exitCode);
  } catch (err) {
    logger.error({ err }, "shutdown failed");
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT", 0);
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM", 0);
});
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "unhandled rejection");
  errorAlerts.report({ kind: "unhandled rejection", err: reason });
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaught exception");
  errorAlerts.report({ kind: "uncaught exception", err });
  void shutdown("uncaughtException", 1);
});
