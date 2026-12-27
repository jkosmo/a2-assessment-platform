import type {
  AppealStatus as AppealStatusType,
  SubmissionStatus as SubmissionStatusType,
} from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import type { LearnerTx } from "../../db/contentLock.js";
import { findAllCoursesContainingModule, type LifecycleReader } from "../course/contentLifecycle.js";
import { publishedModuleTextSelect } from "../content/moduleTitle.js";

type AppealRepositoryClient = Pick<typeof prisma, "appeal" | "submission" | "user" | "assessmentDecision">;

/**
 * 2.170.0: om modulen er arkivert, og om kursene den står i, er arkivert (se `assertAppealAllowed`, appealService.ts). «Hvilke kurs»
 * besvares av contentLifecycle.ts (`findAllCoursesContainingModule`), som overalt ellers (test/content-in-use-guard.test.js).
 */
export async function findModuleAppealScope(client: LifecycleReader, moduleId: string) {
  const module = await client.module.findUnique({ where: { id: moduleId }, select: { archivedAt: true } });
  if (!module) return null;
  return { archivedAt: module.archivedAt, courses: await findAllCoursesContainingModule(moduleId, client) };
}

/**
 * #1152 (Codex leste byggenotatet for 4c, 18.11.2026): en ny anke opprettes under deltakerlåsen. Kursslettingen
 * (`lockCourseDeleteLearners`, courseDeleteGuard.ts) tar deltakerlåsene og måler «ingenting venter på vurdering eller anke»;
 * en anke opprettet uten låsen kunne kommet mellom målingen og slettingen. Klienten MÅ være en `LearnerTx`, så typesjekkeren og
 * vakta (test/content-lock-write-guard.test.js, `appeal`) ser låsen.
 */
export function createAppealWriter(tx: LearnerTx) {
  return {
    createAppeal(data: {
      submissionId: string;
      appealedById: string;
      appealReason: string;
      appealStatus: AppealStatusType;
    }) {
      return tx.appeal.create({ data });
    },
  };
}

export function createAppealRepository(client: AppealRepositoryClient = prisma) {
  return {
    findOwnedSubmissionWithLatestDecision(submissionId: string, userId: string) {
      return client.submission.findFirst({
        where: {
          id: submissionId,
          userId,
        },
        include: {
          module: {
            select: { title: true, description: true },
          },
          // #1177 skive 2: e-posten bruker tittelen i versjonen deltakeren leverte på.
          moduleVersion: { select: { title: true, description: true } },
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
          },
        },
      });
    },

    findOpenByUserAndModule(userId: string, moduleId: string) {
      return client.appeal.findMany({
        where: {
          appealStatus: { in: ["OPEN", "IN_REVIEW"] },
          submission: { userId, moduleId },
        },
        select: { id: true, submissionId: true },
      });
    },

    supersedeMany(appealIds: string[], newSubmissionId: string, supersededAt: Date) {
      return client.appeal.updateMany({
        where: { id: { in: appealIds }, appealStatus: { in: ["OPEN", "IN_REVIEW"] } },
        data: {
          appealStatus: "SUPERSEDED",
          resolvedAt: supersededAt,
          resolutionNote: `superseded_by_submission:${newSubmissionId}`,
        },
      });
    },

    findActiveAppealForSubmission(submissionId: string, statuses: AppealStatusType[]) {
      return client.appeal.findFirst({
        where: {
          submissionId,
          appealStatus: { in: statuses },
        },
        select: { id: true },
      });
    },

    /**
     * #1212: forsøket er forlatt når anken erstattes av et nytt, som når en manuell vurdering erstattes (#951). Bare det som fortsatt
     * venter: har en vurderer avgjort innleveringen mens anken lå åpen, står den som `COMPLETED` med et vedtak, og det skal telle.
     */
    abandonWaitingSubmissions(submissionIds: string[]) {
      return client.submission.updateMany({
        where: { id: { in: submissionIds }, submissionStatus: "UNDER_REVIEW" },
        data: { submissionStatus: "SUPERSEDED" },
      });
    },

    /** Det nyeste vedtaket. #1218: leses under deltakerlåsen, så ankevedtaket bygger på det som faktisk er sist. */
    findLatestDecision(submissionId: string) {
      return client.assessmentDecision.findFirst({ where: { submissionId }, orderBy: { finalisedAt: "desc" } });
    },

    updateSubmissionStatus(submissionId: string, submissionStatus: SubmissionStatusType) {
      return client.submission.update({
        where: { id: submissionId },
        data: { submissionStatus },
      });
    },

    findUserNotificationRecipient(userId: string) {
      return client.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true },
      });
    },

    findAppealsForQueue(statuses: Array<"OPEN" | "IN_REVIEW" | "RESOLVED" | "REJECTED" | "SUPERSEDED">, limit: number) {
      return client.appeal.findMany({
        where: { appealStatus: { in: statuses } },
        orderBy: { createdAt: "asc" },
        take: limit,
        include: {
          appealedBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
          resolvedBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
          submission: {
            select: {
              id: true,
              submittedAt: true,
              submissionStatus: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                },
              },
              module: {
                select: {
                  id: true,
                  ...publishedModuleTextSelect,
                },
              },
              decisions: {
                orderBy: { finalisedAt: "desc" },
                take: 1,
                select: {
                  id: true,
                  decisionType: true,
                  passFailTotal: true,
                  totalScore: true,
                  finalisedAt: true,
                },
              },
            },
          },
        },
      });
    },

    findAppealsForSlaMonitor() {
      return client.appeal.findMany({
        where: {
          appealStatus: { in: ["OPEN", "IN_REVIEW"] },
        },
        select: {
          createdAt: true,
          claimedAt: true,
          resolvedAt: true,
          appealStatus: true,
        },
      });
    },

    findAppealWorkspace(appealId: string) {
      return client.appeal.findUnique({
        where: { id: appealId },
        include: {
          appealedBy: {
            select: {
              id: true,
              name: true,
              email: true,
              department: true,
            },
          },
          resolvedBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
          submission: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                  department: true,
                },
              },
              module: {
                select: {
                  id: true,
                  title: true,
                  description: true,
                },
              },
              moduleVersion: {
                // #1005: modus + policy følger med, fordi «bestod flervalgsdelen?» utledes ved
                // lesing i stedet for å leses fra `MCQAttempt.passFailMcq`.
                // #1177 skive 2: og teksten, så arbeidsflaten viser tittelen i versjonen deltakeren leverte på.
                select: { id: true, assessmentMode: true, assessmentPolicyJson: true, title: true, description: true },
              },
              mcqAttempts: {
                orderBy: { completedAt: "desc" },
                include: {
                  responses: {
                    include: {
                      question: {
                        select: {
                          id: true,
                          stem: true,
                        },
                      },
                    },
                  },
                },
              },
              llmEvaluations: {
                orderBy: { createdAt: "desc" },
                select: {
                  id: true,
                  responseJson: true,
                  rubricTotal: true,
                  practicalScoreScaled: true,
                  passFailPractical: true,
                  manualReviewRecommended: true,
                  confidenceNote: true,
                  evaluatedAt: true,
                  createdAt: true,
                },
              },
              decisions: { orderBy: { finalisedAt: "desc" } },
              manualReviews: { orderBy: { createdAt: "desc" } },
            },
          },
        },
      });
    },

    findAppealForClaim(appealId: string) {
      return client.appeal.findUnique({
        where: { id: appealId },
        select: {
          id: true,
          submissionId: true,
          appealStatus: true,
          claimedAt: true,
          resolvedById: true,
          appealedBy: {
            select: {
              id: true,
              email: true,
              name: true,
            },
          },
          submission: {
            select: {
              locale: true,
              moduleId: true,
              module: {
                select: { title: true, description: true },
              },
              // #1177 skive 2: e-posten bruker tittelen i versjonen deltakeren leverte på.
              moduleVersion: { select: { title: true, description: true } },
            },
          },
        },
      });
    },

    // #790: atomic guarded claim. The WHERE encodes the preconditions (not already terminal; and, unless an
    // admin takeover, not already claimed by someone else), so two concurrent claims can't both succeed —
    // exactly one updateMany affects a row; the loser gets count 0 and the caller raises ConflictError.
    markAppealInReviewGuarded(appealId: string, handlerId: string, allowTakeover: boolean, alreadyClaimed: boolean) {
      return client.appeal.updateMany({
        where: {
          id: appealId,
          appealStatus: { notIn: ["RESOLVED", "REJECTED", "SUPERSEDED"] },
          ...(allowTakeover ? {} : { OR: [{ resolvedById: null }, { resolvedById: handlerId }] }),
        },
        data: {
          appealStatus: "IN_REVIEW",
          resolvedById: handlerId,
          ...(alreadyClaimed ? {} : { claimedAt: new Date() }),
        },
      });
    },

    findAppealForResolution(appealId: string) {
      return client.appeal.findUnique({
        where: { id: appealId },
        include: {
          appealedBy: {
            select: {
              id: true,
              email: true,
              name: true,
            },
          },
          submission: {
            include: {
              module: {
                select: { title: true, description: true },
              },
              moduleVersion: { select: { title: true, description: true } },
              decisions: {
                orderBy: { finalisedAt: "desc" },
              },
            },
          },
        },
      });
    },

    // #790: plain row re-read after a guarded transition (the guarded updateMany can't return the row).
    findAppealById(appealId: string) {
      return client.appeal.findUniqueOrThrow({ where: { id: appealId } });
    },

    // #790: atomic guarded resolve. Same guard as the claim: the appeal must not already be terminal, and
    // (unless admin takeover) must be unassigned or ours. count 0 → another handler resolved first → the
    // caller raises ConflictError, rolling back the transaction BEFORE any resolution decision is appended.
    // #1206: begrunnelsen står i vedtaket (decisionReason). resolutionNote skrives bare av supersedeMany.
    markAppealResolvedGuarded(
      appealId: string,
      handlerId: string,
      resolvedAt: Date,
      allowTakeover: boolean,
    ) {
      return client.appeal.updateMany({
        where: {
          id: appealId,
          appealStatus: { notIn: ["RESOLVED", "REJECTED", "SUPERSEDED"] },
          ...(allowTakeover ? {} : { OR: [{ resolvedById: null }, { resolvedById: handlerId }] }),
        },
        data: {
          appealStatus: "RESOLVED",
          resolvedAt,
          resolvedById: handlerId,
        },
      });
    },
  };
}

export const appealRepository = createAppealRepository();
