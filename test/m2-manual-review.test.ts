import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { findModuleIdByTitle } from "./support/participantFlow.js";
import { countCourseCompletionChecks, submissionOwner } from "./support/outboxProbe.js";
import { seenModuleVersionId } from "./support/participantFlow.js";

const participantHeaders = {
  "x-user-id": "participant-1",
  "x-user-email": "participant@company.com",
  "x-user-name": "Platform Participant",
};

const reviewerHeaders = {
  "x-user-id": "reviewer-user-1",
  "x-user-email": "reviewer1@company.com",
  "x-user-name": "Platform Reviewer",
  "x-user-roles": "REVIEWER",
};

describe("MVP manual review workspace", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("exposes a pending manual review in the reviewer queue", async () => {
    // Egen fikstur, ikke seed-vurderingen (2026-11-22): seed-deltakeren leverer på nytt i samme modul i andre testfiler, og
    // da blir seed-vurderingen SUPERSEDED. Testen var grønn bare når den tilfeldigvis kjørte før dem; i parallellkjøringen
    // (test:integration:parallel) kjørte den etter. Eldgammel createdAt: køen sorteres eldst først og kuttes ved `limit`.
    const moduleVersion = await prisma.moduleVersion.findFirstOrThrow({ select: { id: true, moduleId: true } });
    const tag = `mr-queue-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const user = await prisma.user.create({
      data: { externalId: tag, name: "Queue Participant", email: `${tag}@x.test` },
      select: { id: true },
    });
    const submission = await prisma.submission.create({
      data: {
        userId: user.id,
        moduleId: moduleVersion.moduleId,
        moduleVersionId: moduleVersion.id,
        deliveryType: "text",
        submissionStatus: "UNDER_REVIEW",
      },
      select: { id: true },
    });
    const review = await prisma.manualReview.create({
      data: { submissionId: submission.id, triggerReason: "queue fixture", reviewStatus: "OPEN", createdAt: new Date("2000-01-01T00:00:00Z") },
      select: { id: true },
    });

    try {
      const queueResponse = await request(app).get("/api/reviews?status=OPEN&limit=200").set(reviewerHeaders);
      expect(queueResponse.status).toBe(200);
      expect(Array.isArray(queueResponse.body.reviews)).toBe(true);
      const listed = queueResponse.body.reviews.find((entry: { id: string }) => entry.id === review.id);
      expect(listed?.reviewStatus).toBe("OPEN");
      expect(listed?.submission?.id).toBe(submission.id);
      expect(queueResponse.body.reviews.every((entry: { reviewStatus: string }) => entry.reviewStatus === "OPEN")).toBe(true);
    } finally {
      // Ikke la en evig åpen vurdering ligge først i køen for testene etter.
      await prisma.manualReview.delete({ where: { id: review.id } });
    }
  });

  it("creates immutable override decision layer through reviewer workspace", async () => {
    const moduleId = await findModuleIdByTitle(app, participantHeaders, "Generative AI Foundations");

    const submissionResponse = await request(app)
      .post("/api/submissions")
      .set(participantHeaders)
      .send({
        moduleId,
        moduleVersionId: await seenModuleVersionId(app, participantHeaders, moduleId),
        deliveryType: "text",
        responseJson: {
          response: "Submission contains sensitive client data references.",
          reflection: "Manual review should be triggered due to sensitive handling concerns.",
          promptExcerpt: "Assess risk and route if uncertain.",
        },
      });
    expect(submissionResponse.status).toBe(201);
    const submissionId = submissionResponse.body.submission.id as string;

    const startMcqResponse = await request(app)
      .get(`/api/modules/${moduleId}/mcq/start`)
      .query({ submissionId })
      .set(participantHeaders);
    expect(startMcqResponse.status).toBe(200);

    const responses = startMcqResponse.body.questions.map((question: { id: string; stem: string }) => ({
      questionId: question.id,
      selectedAnswer:
        question.stem === "What is the recommended model ownership boundary?"
          ? "Backend owns final decision"
          : "Prompt versions and thresholds",
    }));

    const submitMcqResponse = await request(app)
      .post(`/api/modules/${moduleId}/mcq/submit`)
      .set(participantHeaders)
      .send({
        submissionId,
        attemptId: startMcqResponse.body.attemptId,
        responses,
      });
    expect(submitMcqResponse.status).toBe(200);

    const runAssessmentResponse = await request(app)
      .post(`/api/assessments/${submissionId}/run`)
      .set(participantHeaders)
      .send({ sync: true });
    expect(runAssessmentResponse.status).toBe(202);

    const queueResponse = await request(app).get("/api/reviews?status=OPEN&limit=200").set(reviewerHeaders);
    expect(queueResponse.status).toBe(200);
    const review = (queueResponse.body.reviews as Array<{ id: string; submission: { id: string } }>).find(
      (item) => item.submission.id === submissionId,
    );
    expect(review).toBeDefined();
    const reviewId = review!.id;

    const detailResponse = await request(app).get(`/api/reviews/${reviewId}`).set(reviewerHeaders);
    expect(detailResponse.status).toBe(200);
    expect(detailResponse.body.review.submission.llmEvaluations.length).toBeGreaterThan(0);
    expect(detailResponse.body.review.submission.mcqAttempts.length).toBeGreaterThan(0);
    expect(detailResponse.body.review.submission.decisions.length).toBeGreaterThan(0);

    const forbiddenOverrideResponse = await request(app)
      .post(`/api/reviews/${reviewId}/override`)
      .set(participantHeaders)
      .send({
        passFailTotal: true,
        decisionReason: "Participant should not be allowed to override.",
      });
    expect(forbiddenOverrideResponse.status).toBe(403);

    const claimResponse = await request(app).post(`/api/reviews/${reviewId}/claim`).set(reviewerHeaders);
    expect(claimResponse.status).toBe(200);
    expect(claimResponse.body.review.reviewStatus).toBe("IN_REVIEW");

    // #946: samme krav som i ankeflyten — overstyringen skal selv legge kursfullførings-sjekken
    // holdbart på outboxen, inne i transaksjonen. Måles som differanse, ikke som eksistens.
    const owner = await submissionOwner(submissionId);
    const overrideWindowStart = new Date();

    const overrideResponse = await request(app)
      .post(`/api/reviews/${reviewId}/override`)
      .set(reviewerHeaders)
      .send({
        passFailTotal: false,
        decisionReason: "Manual reviewer overrode decision due to quality concerns.",
      });
    expect(overrideResponse.status).toBe(200);

    expect(await countCourseCompletionChecks(owner.userId, owner.moduleId, overrideWindowStart)).toBe(1);
    expect(overrideResponse.body.overrideDecision.decisionType).toBe("MANUAL_OVERRIDE");
    expect(overrideResponse.body.overrideDecision.parentDecisionId).toBeTruthy();

    const decisions = await prisma.assessmentDecision.findMany({
      where: { submissionId },
      orderBy: { finalisedAt: "desc" },
    });
    expect(decisions.length).toBeGreaterThanOrEqual(2);
    expect(decisions[0].decisionType).toBe("MANUAL_OVERRIDE");
    expect(decisions[0].parentDecisionId).toBe(decisions[1].id);

    const resolvedReview = await prisma.manualReview.findUniqueOrThrow({ where: { id: reviewId } });
    expect(resolvedReview.reviewStatus).toBe("RESOLVED");
    expect(resolvedReview.overrideDecision).toBe("FAIL");
    // #1206: ett felt. Kolonnen skrives ikke lenger; begrunnelsen står i vedtaket, med samme klokkeslett som saken —
    // det er slik ankevisningen finner riktig vedtak (decisionForCase, public/static/decision-history.js).
    expect(resolvedReview.overrideReason).toBeNull();
    expect(decisions[0].decisionReason).toBe("Manual reviewer overrode decision due to quality concerns.");
    expect(decisions[0].finalisedAt).toEqual(resolvedReview.reviewedAt);

    const result = await request(app).get(`/api/submissions/${submissionId}/result`).set(participantHeaders);
    expect(result.status).toBe(200);
    expect(result.body.participantGuidance.decisionReason).toBe("Manual reviewer overrode decision due to quality concerns.");
  });
});
