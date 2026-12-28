import type { ReviewStatus as ReviewStatusType, SubmissionStatus as SubmissionStatusType } from "@prisma/client";
import { prisma } from "../../db/prisma.js";
import { publishedModuleTextSelect } from "../content/moduleTitle.js";

type ManualReviewRepositoryClient = Pick<typeof prisma, "manualReview" | "assessmentDecision" | "submission">;

/** #1218: merket i `overrideReason` når saken er lukket av en avgjort anke. `review.js` leser det samme merket. */
export const CLOSED_BY_APPEAL_PREFIX = "superseded_by_appeal:";

export function createManualReviewRepository(client: ManualReviewRepositoryClient = prisma) {
  return {
    findOpenByUserAndModule(userId: string, moduleId: string) {
      return client.manualReview.findMany({
        where: {
          reviewStatus: { in: ["OPEN", "IN_REVIEW"] },
          submission: { userId, moduleId },
        },
        select: { id: true, submissionId: true },
      });
    },

    supersedeMany(reviewIds: string[], newSubmissionId: string, supersededAt: Date) {
      return client.manualReview.updateMany({
        where: { id: { in: reviewIds }, reviewStatus: { in: ["OPEN", "IN_REVIEW"] } },
        data: {
          reviewStatus: "SUPERSEDED",
          reviewedAt: supersededAt,
          overrideReason: `superseded_by_submission:${newSubmissionId}`,
        },
      });
    },

    /** #1218: sakene på innleveringen som fortsatt er åpne, tatt eller ikke. */
    findOpenBySubmission(submissionId: string) {
      return client.manualReview.findMany({
        where: { submissionId, reviewStatus: { in: ["OPEN", "IN_REVIEW"] } },
        select: { id: true, reviewStatus: true, reviewerId: true },
      });
    },

    closeForAppeal(reviewIds: string[], appealId: string, closedAt: Date) {
      return client.manualReview.updateMany({
        where: { id: { in: reviewIds }, reviewStatus: { in: ["OPEN", "IN_REVIEW"] } },
        data: { reviewStatus: "SUPERSEDED", reviewedAt: closedAt, overrideReason: `${CLOSED_BY_APPEAL_PREFIX}${appealId}` },
      });
    },

    findManualReviewQueue(statuses: Array<"OPEN" | "IN_REVIEW" | "RESOLVED" | "SUPERSEDED">, limit: number) {
      return client.manualReview.findMany({
        where: { reviewStatus: { in: statuses } },
        orderBy: { createdAt: "asc" },
        take: limit,
        include: {
          reviewer: {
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

    findManualReviewWorkspace(reviewId: string) {
      return client.manualReview.findUnique({
        where: { id: reviewId },
        include: {
          reviewer: {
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
              appeals: { orderBy: { createdAt: "desc" } },
            },
          },
        },
      });
    },

    findManualReviewForClaim(reviewId: string) {
      return client.manualReview.findUnique({
        where: { id: reviewId },
        select: {
          id: true,
          submissionId: true,
          reviewStatus: true,
          reviewerId: true,
          overrideReason: true,
          submission: { select: { userId: true } },
        },
      });
    },

    // #791: atomic guarded claim (same shape as the appeal fix, #790). WHERE encodes the preconditions —
    // not already terminal, and (unless admin takeover) unassigned or ours — so two concurrent claims can't
    // both succeed; the loser gets count 0 and the service raises ConflictError.
    markManualReviewClaimedGuarded(reviewId: string, reviewerId: string, reviewStatus: ReviewStatusType, allowTakeover: boolean) {
      return client.manualReview.updateMany({
        where: {
          id: reviewId,
          reviewStatus: { notIn: ["RESOLVED", "SUPERSEDED"] },
          ...(allowTakeover ? {} : { OR: [{ reviewerId: null }, { reviewerId } ] }),
        },
        data: { reviewerId, reviewStatus },
      });
    },

    // #791: plain row re-read after a guarded transition (updateMany can't return the row).
    findManualReviewById(reviewId: string) {
      return client.manualReview.findUniqueOrThrow({ where: { id: reviewId } });
    },

    findManualReviewForOverride(reviewId: string) {
      return client.manualReview.findUnique({
        where: { id: reviewId },
        include: {
          submission: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  name: true,
                },
              },
              module: {
                select: {
                  title: true,
                  description: true,
                },
              },
              // #1177 skive 2: e-posten bruker tittelen i versjonen deltakeren leverte på.
              moduleVersion: { select: { title: true, description: true } },
              decisions: {
                orderBy: { finalisedAt: "desc" },
              },
            },
          },
        },
      });
    },

    // #791: atomic guarded resolve. Same guard as the claim; count 0 → another reviewer finalized first →
    // ConflictError rolls the transaction back BEFORE a second MANUAL_OVERRIDE decision is appended.
    // #1206: begrunnelsen står i vedtaket (decisionReason). overrideReason skrives bare av supersedeMany og closeForAppeal.
    resolveManualReviewGuarded(data: {
      reviewId: string;
      reviewerId: string;
      reviewStatus: ReviewStatusType;
      reviewedAt: Date;
      overrideDecision: string;
      allowTakeover: boolean;
    }) {
      return client.manualReview.updateMany({
        where: {
          id: data.reviewId,
          reviewStatus: { notIn: ["RESOLVED", "SUPERSEDED"] },
          ...(data.allowTakeover ? {} : { OR: [{ reviewerId: null }, { reviewerId: data.reviewerId }] }),
        },
        data: {
          reviewerId: data.reviewerId,
          reviewStatus: data.reviewStatus,
          reviewedAt: data.reviewedAt,
          overrideDecision: data.overrideDecision,
        },
      });
    },

    updateSubmissionStatus(submissionId: string, submissionStatus: SubmissionStatusType) {
      return client.submission.update({
        where: { id: submissionId },
        data: { submissionStatus },
      });
    },
  };
}

export const manualReviewRepository = createManualReviewRepository();
