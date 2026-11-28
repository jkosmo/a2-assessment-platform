import { prisma } from "../db/prisma.js";
import { publishedModuleTextSelect } from "../modules/content/moduleTitle.js";
import type {
  AppealStatus as AppealStatusType,
  ReviewStatus as ReviewStatusType,
  SubmissionStatus as SubmissionStatusType,
} from "@prisma/client";

type ReportingRepositoryClient = Pick<
  typeof prisma,
  "submission" | "manualReview" | "appeal" | "mCQResponse" | "certificationStatus"
>;

export function createReportingRepository(client: ReportingRepositoryClient = prisma) {
  return {
    // Nyeste først per person: rapporten teller det SISTE forsøket til hver deltaker.
    findSubmissionsForCompletionReport(where: object) {
      return client.submission.findMany({
        where,
        orderBy: [{ userId: "asc" }, { submittedAt: "desc" }],
        select: {
          moduleId: true,
          userId: true,
          submissionStatus: true,
          module: { select: { id: true, ...publishedModuleTextSelect } },
          // #1192 punkt 1: skiller et gammelt bestått (må ta ny versjon) fra et forsøk som strøk.
          decisions: { orderBy: { finalisedAt: "desc" }, take: 1, select: { passFailTotal: true } },
        },
      });
    },

    findSubmissionsForPassRatesReport(where: object) {
      return client.submission.findMany({
        where,
        orderBy: [{ userId: "asc" }, { submittedAt: "desc" }],
        select: {
          id: true,
          userId: true,
          submissionStatus: true,
          module: { select: { id: true, ...publishedModuleTextSelect } },
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: {
              passFailTotal: true,
            },
          },
        },
      });
    },

    findSubmissionLearnersForModuleReport(where: object) {
      return client.submission.findMany({
        where,
        orderBy: [{ userId: "asc" }, { submittedAt: "desc" }],
        select: {
          id: true,
          moduleId: true,
          submissionStatus: true,
          submittedAt: true,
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
              ...publishedModuleTextSelect,
            },
          },
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: {
              totalScore: true,
              passFailTotal: true,
              finalisedAt: true,
            },
          },
        },
      });
    },

    findManualReviewsForQueueReport(input: {
      statuses: ReviewStatusType[];
      moduleId?: string;
      orgUnit?: string;
      dateFrom?: Date;
      dateTo?: Date;
    }) {
      return client.manualReview.findMany({
        where: {
          ...(input.statuses.length > 0 ? { reviewStatus: { in: input.statuses } } : {}),
          ...(input.dateFrom || input.dateTo
            ? {
                createdAt: {
                  ...(input.dateFrom ? { gte: input.dateFrom } : {}),
                  ...(input.dateTo ? { lte: input.dateTo } : {}),
                },
              }
            : {}),
          submission: {
            ...(input.moduleId ? { moduleId: input.moduleId } : {}),
            ...(input.orgUnit ? { user: { department: input.orgUnit } } : {}),
          },
        },
        orderBy: { createdAt: "asc" },
        include: {
          submission: {
            select: {
              id: true,
              submissionStatus: true,
              user: {
                select: {
                  email: true,
                  department: true,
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
                  decisionType: true,
                  passFailTotal: true,
                },
              },
            },
          },
        },
      });
    },

    findAppealsForReport(input: {
      statuses: AppealStatusType[];
      moduleId?: string;
      orgUnit?: string;
      dateFrom?: Date;
      dateTo?: Date;
    }) {
      return client.appeal.findMany({
        where: {
          ...(input.statuses.length > 0 ? { appealStatus: { in: input.statuses } } : {}),
          ...(input.dateFrom || input.dateTo
            ? {
                createdAt: {
                  ...(input.dateFrom ? { gte: input.dateFrom } : {}),
                  ...(input.dateTo ? { lte: input.dateTo } : {}),
                },
              }
            : {}),
          submission: {
            ...(input.moduleId ? { moduleId: input.moduleId } : {}),
            ...(input.orgUnit ? { user: { department: input.orgUnit } } : {}),
          },
        },
        orderBy: { createdAt: "asc" },
        include: {
          appealedBy: {
            select: {
              email: true,
            },
          },
          resolvedBy: {
            select: {
              email: true,
            },
          },
          submission: {
            select: {
              id: true,
              user: {
                select: {
                  email: true,
                  department: true,
                },
              },
              module: {
                select: {
                  id: true,
                  ...publishedModuleTextSelect,
                },
              },
            },
          },
        },
      });
    },

    findMcqResponsesForQualityReport(where: object) {
      return client.mCQResponse.findMany({
        where,
        select: {
          questionId: true,
          isCorrect: true,
          selectedAnswer: true,
          answerJson: true,
          question: {
            select: {
              id: true,
              stem: true,
              optionsJson: true,
              correctAnswer: true,
              questionType: true,
              answerKeyJson: true,
              module: {
                select: {
                  id: true,
                  ...publishedModuleTextSelect,
                  certificationLevel: true,
                },
              },
            },
          },
          mcqAttempt: {
            select: {
              id: true,
              percentScore: true,
            },
          },
        },
      });
    },

    findCertificationsForStatusReport(input: {
      moduleId?: string;
      orgUnit?: string;
      dateFrom?: Date;
      dateTo?: Date;
    }) {
      return client.certificationStatus.findMany({
        where: {
          ...(input.moduleId ? { moduleId: input.moduleId } : {}),
          ...(input.orgUnit ? { user: { department: input.orgUnit } } : {}),
          ...(input.dateFrom || input.dateTo
            ? {
                updatedAt: {
                  ...(input.dateFrom ? { gte: input.dateFrom } : {}),
                  ...(input.dateTo ? { lte: input.dateTo } : {}),
                },
              }
            : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              department: true,
            },
          },
          module: {
            select: {
              id: true,
              ...publishedModuleTextSelect,
            },
          },
        },
        orderBy: [{ moduleId: "asc" }, { updatedAt: "desc" }],
      });
    },

    findSubmissionsForAnalyticsSemanticModel(where: object) {
      return client.submission.findMany({
        where,
        select: {
          id: true,
          submissionStatus: true,
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: { passFailTotal: true },
          },
          appeals: {
            select: { id: true },
          },
        },
      });
    },

    findSubmissionsForAnalyticsTrends(where: object) {
      return client.submission.findMany({
        where,
        select: {
          submittedAt: true,
          submissionStatus: true,
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: { passFailTotal: true },
          },
        },
      });
    },

    findSubmissionsForAnalyticsCohorts(where: object) {
      return client.submission.findMany({
        where,
        select: {
          userId: true,
          submittedAt: true,
          submissionStatus: true,
          user: {
            select: {
              department: true,
            },
          },
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: { passFailTotal: true },
          },
        },
      });
    },

    findSubmissionsForDataQuality(where: object) {
      return client.submission.findMany({
        where,
        select: {
          id: true,
          submissionStatus: true,
          decisions: {
            orderBy: { finalisedAt: "desc" },
            take: 1,
            select: { id: true },
          },
          llmEvaluations: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { id: true },
          },
        },
      });
    },
  };
}

export const reportingRepository = createReportingRepository();
