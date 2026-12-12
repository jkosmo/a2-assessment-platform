import { env } from "./config/env.js";
import { app } from "./app.js";
import http from "node:http";
import { registerProcessErrorHandlers } from "./process/processErrorHandlers.js";
import { AssessmentWorker } from "./modules/assessment/index.js";
import { AppealSlaMonitor } from "./modules/appeal/index.js";
import { PseudonymizationMonitor } from "./modules/user/PseudonymizationMonitor.js";
import { AuditRetentionMonitor } from "./modules/retention/AuditRetentionMonitor.js";
import { EntraUserSyncMonitor } from "./modules/orgSync/EntraUserSyncMonitor.js";
import { CourseReminderMonitor } from "./modules/course/CourseReminderMonitor.js";
import { CourseMajorEmailMonitor } from "./modules/course/CourseMajorEmailMonitor.js";
import { CourseAssignmentEmailMonitor } from "./modules/course/CourseAssignmentEmailMonitor.js";
import { ModuleMajorNoticeMonitor } from "./modules/course/ModuleMajorNoticeMonitor.js";
import { WeeklyDigestMonitor } from "./modules/weeklyDigest/WeeklyDigestMonitor.js";
import { ArchivedContentRetentionMonitor } from "./modules/content/ArchivedContentRetentionMonitor.js";
import { ModuleVersionTextRefillMonitor } from "./modules/content/ModuleVersionTextRefillMonitor.js";
import { OutboxDeliveryWorker } from "./modules/outbox/OutboxDeliveryWorker.js";
import { evaluateWorkerHealth, drainInFlightTicks, type MonitorHealthSnapshot } from "./observability/workerHealth.js";
import { prisma } from "./db/prisma.js";
import { appVersion } from "./config/appMetadata.js";
import { assertActiveMascotPack } from "./modules/mascot/mascotCheck.js";

export function resolveProcessRoleFlags(role: string) {
  return {
    startWeb: role === "web" || role === "all",
    startWorkers: role === "worker" || role === "all",
  };
}

const { startWeb, startWorkers } = resolveProcessRoleFlags(env.PROCESS_ROLE);
const startedAt = new Date();

let server: ReturnType<typeof app.listen> | null = null;
let shuttingDown = false;
const assessmentWorker = startWorkers ? new AssessmentWorker(env.ASSESSMENT_JOB_POLL_INTERVAL_MS) : null;
const appealSlaMonitor = startWorkers ? new AppealSlaMonitor(env.APPEAL_SLA_MONITOR_INTERVAL_MS) : null;
const pseudonymizationMonitor = startWorkers ? new PseudonymizationMonitor() : null;
const auditRetentionMonitor = startWorkers ? new AuditRetentionMonitor() : null;
const entraUserSyncMonitor = startWorkers ? new EntraUserSyncMonitor() : null;
const courseReminderMonitor = startWorkers ? new CourseReminderMonitor() : null;
// #934 skive 4b: e-post ved ny hovedversjon. Av med mindre COURSE_MAJOR_EMAIL_ENABLED=true.
const courseMajorEmailMonitor = startWorkers ? new CourseMajorEmailMonitor() : null;
// #1142: e-post når en deltaker får nye kurs. Går hvert minutt når varselkanalen er på; ingen egen bryter.
const courseAssignmentEmailMonitor = startWorkers ? new CourseAssignmentEmailMonitor() : null;
// #1140 etappe 3c: e-post til kurseierne om en ny hovedversjon av en modul. Går når varselkanalen er på; høyst én per 20 min.
const moduleMajorNoticeMonitor = startWorkers ? new ModuleMajorNoticeMonitor() : null;
// #1139: den ukentlige e-posten. Av med mindre WEEKLY_EMAIL_ENABLED=true.
const weeklyDigestMonitor = startWorkers ? new WeeklyDigestMonitor() : null;
// #1152 4c: sletter arkivert innhold om natten (02–05) når seks måneder er gått. Nødstopp: PlatformConfig-raden, ingen omstart.
const archivedContentRetentionMonitor = startWorkers ? new ArchivedContentRetentionMonitor() : null;
// #1177: fyller modulversjoner uten tittel som gammel kode skrev under en utrulling (i stedet for et manuelt steg i prod).
const moduleVersionTextRefillMonitor = startWorkers ? new ModuleVersionTextRefillMonitor() : null;
const outboxDeliveryWorker = startWorkers ? new OutboxDeliveryWorker() : null;

const backgroundMonitors = [
  assessmentWorker,
  appealSlaMonitor,
  pseudonymizationMonitor,
  auditRetentionMonitor,
  entraUserSyncMonitor,
  courseReminderMonitor,
  courseMajorEmailMonitor,
  courseAssignmentEmailMonitor,
  moduleMajorNoticeMonitor,
  weeklyDigestMonitor,
  archivedContentRetentionMonitor,
  moduleVersionTextRefillMonitor,
  outboxDeliveryWorker,
];

// #810: on shutdown, stop scheduling AND drain any in-flight tick before exiting, so we don't kill work
// mid-flight (e.g. an assessment job being processed). Bounded so a wedged loop (#809) can't block the
// exit — Azure allows ~30 s before SIGKILL, so 10 s of drain is safe headroom.
const SHUTDOWN_DRAIN_TIMEOUT_MS = 10_000;
// #866: disconnecting Prisma rolls back any open transaction and releases its row locks. Bounded so a
// hung disconnect can never block the exit past Azure's SIGKILL deadline (best-effort defense).
const SHUTDOWN_DISCONNECT_TIMEOUT_MS = 3_000;

// #866: release the DB connections cleanly before exit. An abruptly-killed worker that skips this can
// leave a zombie `idle in transaction` connection holding a lock, wedging the NEXT container's first
// tick until Postgres reaps it (~10–20 min). This is the pre-swap release; part 1 (statement/lock
// timeout) is the fallback if the process is SIGKILLed before this runs.
const disconnectDb = async () => {
  try {
    await Promise.race([
      prisma.$disconnect(),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_DISCONNECT_TIMEOUT_MS)),
    ]);
  } catch {
    // never block shutdown on a disconnect failure
  }
};

const gracefulShutdown = async (exitCode = 0) => {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  for (const monitor of backgroundMonitors) monitor?.stop();

  const drained = await drainInFlightTicks(backgroundMonitors, SHUTDOWN_DRAIN_TIMEOUT_MS);
  if (!drained) {
    // eslint-disable-next-line no-console
    console.warn(`[#810] shutdown drain timed out after ${SHUTDOWN_DRAIN_TIMEOUT_MS}ms; a tick was still in flight`);
  }

  if (!server) {
    // Worker (or startup-failure) path: no HTTP server to drain — release DB locks then exit.
    await disconnectDb();
    process.exit(exitCode);
    return;
  }

  // Web path: close the server first so in-flight requests finish using the DB, THEN disconnect.
  server.close(async () => {
    await disconnectDb();
    process.exit(exitCode);
  });
};

registerProcessErrorHandlers(gracefulShutdown);

void startServer().catch((error) => {
  // eslint-disable-next-line no-console
  console.error("Application startup failed.", error);
  gracefulShutdown(1);
});

async function startServer() {
  // Maskotpakken (doc/design/MASKOTPAKKE.md): lest og sjekket før noe starter, i web OG worker, så begge har sjekket
  // den samme pakken. Er noe galt, stopper oppstarten her med listen over hva (via `.catch` over). CI har sjekket
  // pakken før den ble rullet ut, så dette er et sikkerhetsnett.
  const mascot = assertActiveMascotPack();
  // eslint-disable-next-line no-console
  console.log(`Maskotpakken «${mascot.id}» er lest og sjekket.`);

  if (startWeb) {
    server = app.listen(env.PORT, () => {
      // eslint-disable-next-line no-console
      console.log(`a2-assessment-platform listening on port ${env.PORT} [role=${env.PROCESS_ROLE}]`);
    });
  } else {
    // Worker-only mode: bind the health endpoint Azure App Service probes. #809: this is READINESS, not
    // just liveness — the endpoint returns 503 when a background loop is permanently stuck (a wedged
    // in-flight tick, or no successful cycle within its staleness window), so the platform restarts the
    // container. A hardcoded 200 previously hid a stuck loop from the probe. `startedAt` is the grace
    // reference for monitors that haven't completed their first cycle yet.
    server = http.createServer((_req, res) => {
      const snapshots: MonitorHealthSnapshot[] = backgroundMonitors
        .map((m) => m?.health())
        .filter((s): s is MonitorHealthSnapshot => Boolean(s));

      const report = evaluateWorkerHealth(snapshots, new Date(), startedAt);
      res.writeHead(report.healthy ? 200 : 503, { "content-type": "application/json" });
      res.end(JSON.stringify({
        status: report.healthy ? "ok" : "degraded",
        role: env.PROCESS_ROLE,
        // Utrullingen sjekker at workeren kjører den nye pakken: ny `startedAt` alene kan være en omstart av den gamle.
        version: appVersion,
        startedAt: startedAt.toISOString(),
        health: report,
      }));
    }).listen(env.PORT, () => {
      // eslint-disable-next-line no-console
      console.log(`a2-assessment-platform workers started [role=${env.PROCESS_ROLE}]`);
    });
  }

  if (startWorkers) {
    // #497-incident (2026-07-18): starting all six background monitors at once made them fire their
    // first DB query simultaneously. That startup connection storm exhausted the Prisma pool
    // (limit 10) against the burstable Postgres and crashed the worker (SIGBUS / exit 135), failing
    // container warm-up. Stagger the starts so first ticks are spread a few seconds apart, keeping
    // peak connection demand well under the pool limit. The assessment worker starts first (no delay)
    // so queue processing begins promptly.
    const staggeredWorkers = [
      assessmentWorker,
      appealSlaMonitor,
      pseudonymizationMonitor,
      auditRetentionMonitor,
      entraUserSyncMonitor,
      courseReminderMonitor,
      courseMajorEmailMonitor,
      courseAssignmentEmailMonitor,
      moduleMajorNoticeMonitor,
      weeklyDigestMonitor,
      archivedContentRetentionMonitor,
      moduleVersionTextRefillMonitor,
      outboxDeliveryWorker,
    ];
    staggeredWorkers.forEach((worker, index) => {
      setTimeout(() => {
        if (!shuttingDown) worker!.start();
      }, index * env.WORKER_STARTUP_STAGGER_MS);
    });
  }
}

process.on("SIGINT", () => gracefulShutdown(0));
process.on("SIGTERM", () => gracefulShutdown(0));
