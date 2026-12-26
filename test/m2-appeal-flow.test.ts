import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { findModuleIdByTitle } from "./support/participantFlow.js";
import { countCourseCompletionChecks, submissionOwner } from "./support/outboxProbe.js";
import { processNextOutboxEvent } from "../src/modules/outbox/outboxService.js";
import { seenModuleVersionId } from "./support/participantFlow.js";

const participantHeaders = {
  "x-user-id": "participant-1",
  "x-user-email": "participant@company.com",
  "x-user-name": "Platform Participant",
};

const appealHandlerHeaders = {
  "x-user-id": "appeal-handler-user-1",
  "x-user-email": "appeal.handler@company.com",
  "x-user-name": "Appeal Handler",
  "x-user-roles": "APPEAL_HANDLER",
};

describe("MVP appeal flow", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("supports appeal create -> claim -> resolve with immutable resolution decision layer", async () => {
    const moduleId = await findModuleIdByTitle(app, participantHeaders, "Generative AI Foundations");

    const submissionResponse = await request(app)
      .post("/api/submissions")
      .set(participantHeaders)
      .send({
        moduleId,
        moduleVersionId: await seenModuleVersionId(app, participantHeaders, moduleId),
        deliveryType: "text",
        responseJson: {
          response: "A practical submission with analysis and responsible use notes.",
          reflection: "I iterated on prompts and manually validated outputs.",
          promptExcerpt: "Improve structure and summarize findings.",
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

    const createAppealResponse = await request(app)
      .post(`/api/submissions/${submissionId}/appeals`)
      .set(participantHeaders)
      .send({
        appealReason: "I request a second review because the practical quality was evaluated too harshly.",
      });
    expect(createAppealResponse.status).toBe(201);
    const appealId = createAppealResponse.body.appeal.id as string;
    expect(createAppealResponse.body.appeal.appealStatus).toBe("OPEN");

    const resultAfterAppealCreate = await request(app)
      .get(`/api/submissions/${submissionId}/result`)
      .set(participantHeaders);
    expect(resultAfterAppealCreate.status).toBe(200);
    expect(resultAfterAppealCreate.body.latestAppeal).toMatchObject({
      id: appealId,
      appealStatus: "OPEN",
    });

    const duplicateAppealResponse = await request(app)
      .post(`/api/submissions/${submissionId}/appeals`)
      .set(participantHeaders)
      .send({
        appealReason: "Second request should be rejected while first appeal is open.",
      });
    expect(duplicateAppealResponse.status).toBe(409);

    const queueResponse = await request(app).get("/api/appeals?status=OPEN").set(appealHandlerHeaders);
    expect(queueResponse.status).toBe(200);
    const queuedAppeal = (
      queueResponse.body.appeals as Array<{
        id: string;
        submission: { id: string };
        claimedAt: string | null;
        sla: { slaState: string; firstResponseDurationHours: number | null };
      }>
    ).find((item) => item.submission.id === submissionId);
    expect(queuedAppeal).toBeDefined();
    expect(queuedAppeal?.id).toBe(appealId);
    expect(queuedAppeal?.claimedAt).toBeNull();
    expect(queuedAppeal?.sla.slaState).toMatch(/ON_TRACK|AT_RISK|OVERDUE|RESOLVED/);

    const detailResponse = await request(app).get(`/api/appeals/${appealId}`).set(appealHandlerHeaders);
    expect(detailResponse.status).toBe(200);
    expect(detailResponse.body.sla.slaState).toMatch(/ON_TRACK|AT_RISK|OVERDUE|RESOLVED/);
    expect(detailResponse.body.appeal.submission.llmEvaluations.length).toBeGreaterThan(0);
    expect(detailResponse.body.appeal.submission.mcqAttempts.length).toBeGreaterThan(0);
    expect(detailResponse.body.appeal.submission.decisions.length).toBeGreaterThan(0);

    const claimResponse = await request(app).post(`/api/appeals/${appealId}/claim`).set(appealHandlerHeaders);
    expect(claimResponse.status).toBe(200);
    expect(claimResponse.body.appeal.appealStatus).toBe("IN_REVIEW");
    expect(claimResponse.body.appeal.claimedAt).toBeTruthy();
    const firstClaimedAt = claimResponse.body.appeal.claimedAt as string;

    const reClaimResponse = await request(app).post(`/api/appeals/${appealId}/claim`).set(appealHandlerHeaders);
    expect(reClaimResponse.status).toBe(200);
    expect(reClaimResponse.body.appeal.claimedAt).toBe(firstClaimedAt);

    const inReviewDetail = await request(app).get(`/api/appeals/${appealId}`).set(appealHandlerHeaders);
    expect(inReviewDetail.status).toBe(200);
    expect(inReviewDetail.body.sla.firstResponseDurationHours).not.toBeNull();

    // #946: kursfullføringen skal legges holdbart på outboxen av selve resolve-transaksjonen.
    // Måles som differanse — den automatiske vurderingen over har allerede lagt én hendelse for
    // samme deltaker og modul, så en «finnes rad?»-sjekk ville ikke målt noe som helst.
    const owner = await submissionOwner(submissionId);
    const resolveWindowStart = new Date();

    const resolveResponse = await request(app)
      .post(`/api/appeals/${appealId}/resolve`)
      .set(appealHandlerHeaders)
      .send({
        passFailTotal: false,
        decisionReason: "Appeal handler resolved with fail due to missing practical evidence.",
      });
    expect(resolveResponse.status).toBe(200);

    expect(await countCourseCompletionChecks(owner.userId, owner.moduleId, resolveWindowStart)).toBe(1);
    expect(resolveResponse.body.appeal.createdAt).toBeTruthy();
    expect(resolveResponse.body.appeal.claimedAt).toBeTruthy();
    expect(resolveResponse.body.appeal.resolvedAt).toBeTruthy();
    expect(resolveResponse.body.resolutionDecision.decisionType).toBe("APPEAL_RESOLUTION");
    expect(resolveResponse.body.resolutionDecision.parentDecisionId).toBeTruthy();

    const resultAfterAppealResolve = await request(app)
      .get(`/api/submissions/${submissionId}/result`)
      .set(participantHeaders);
    expect(resultAfterAppealResolve.status).toBe(200);
    expect(resultAfterAppealResolve.body.latestAppeal).toMatchObject({
      id: appealId,
      appealStatus: "RESOLVED",
    });

    const resolvedQueueResponse = await request(app)
      .get("/api/appeals?status=RESOLVED")
      .set(appealHandlerHeaders);
    expect(resolvedQueueResponse.status).toBe(200);
    const resolvedQueueAppeal = (
      resolvedQueueResponse.body.appeals as Array<{
        id: string;
        appealStatus: string;
        createdAt: string;
        claimedAt: string | null;
        resolvedAt: string | null;
      }>
    ).find((item) => item.id === appealId);
    expect(resolvedQueueAppeal).toBeDefined();
    expect(resolvedQueueAppeal?.appealStatus).toBe("RESOLVED");
    expect(resolvedQueueAppeal?.createdAt).toBeTruthy();
    expect(resolvedQueueAppeal?.claimedAt).toBeTruthy();
    expect(resolvedQueueAppeal?.resolvedAt).toBeTruthy();

    const decisions = await prisma.assessmentDecision.findMany({
      where: { submissionId },
      orderBy: { finalisedAt: "desc" },
    });
    expect(decisions.length).toBeGreaterThanOrEqual(2);
    expect(decisions[0].decisionType).toBe("APPEAL_RESOLUTION");
    expect(decisions[0].parentDecisionId).toBe(decisions[1].id);

    const resolvedAppeal = await prisma.appeal.findUniqueOrThrow({ where: { id: appealId } });
    expect(resolvedAppeal.appealStatus).toBe("RESOLVED");
    // #1206: ett felt. Kolonnen skrives ikke lenger; begrunnelsen står i vedtaket, med samme klokkeslett som saken —
    // det er slik ankevisningen finner riktig vedtak (decisionForCase, public/static/decision-history.js).
    const reason = "Appeal handler resolved with fail due to missing practical evidence.";
    expect(resolvedAppeal.resolutionNote).toBeNull();
    expect(decisions[0].decisionReason).toBe(reason);
    expect(decisions[0].finalisedAt).toEqual(resolvedAppeal.resolvedAt);
    expect(resultAfterAppealResolve.body.participantGuidance.decisionReason).toBe(reason);

    // #1007: ankevarslene ligger på outboxen (create, claim og resolve — tre rader). Revisjonsraden
    // «participant_notification_sent» skrives først når leveringsarbeideren har levert dem, så
    // testen driver arbeideren selv. Før ble de sendt direkte i forespørselen, og en restart under
    // en utrulling kunne tape dem for godt.
    const ankeRaderFør = await prisma.outboxEvent.count({ where: { type: "appeal_notification", status: "pending" } });
    expect(ankeRaderFør).toBeGreaterThanOrEqual(3);
    // Køen er delt med andre tester i samme database, og den eldste går først. Antallet er det som faktisk ligger der.
    const iKø = await prisma.outboxEvent.count({ where: { status: "pending" } });
    for (let i = 0; i < iKø + 5; i += 1) {
      if (!(await processNextOutboxEvent(`appeal-flow-test-${Date.now()}`, 30_000))) break;
    }

    const auditResponse = await request(app)
      .get(`/api/audit/submissions/${submissionId}`)
      .set(participantHeaders);
    expect(auditResponse.status).toBe(200);
    const actions = (auditResponse.body.events as Array<{ action: string }>).map((event) => event.action);
    expect(actions).toContain("appeal_created");
    expect(actions).toContain("appeal_claimed");
    expect(actions).toContain("appeal_resolution_decision_created");
    expect(actions).toContain("appeal_resolved");
    expect(actions).toContain("participant_notification_sent");
  });
});

// #1008: en ukjent statusverdi ga hele køen (ukjent → filtrert bort → tom liste → «ikke filtrer»).
// Nå er den en valideringsfeil som navngir det som ikke ble forstått.
describe("#1008 appeal queue status filter", () => {
  it("rejects an unknown status with 400 and names it; a valid list still works", async () => {
    const bad = await request(app).get("/api/appeals?status=TULLEVERDI").set(appealHandlerHeaders);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("validation_error");
    expect(JSON.stringify(bad.body.issues)).toContain("TULLEVERDI");
    const mixed = await request(app).get("/api/appeals?status=OPEN,nonsense").set(appealHandlerHeaders);
    expect(mixed.status).toBe(400);
    const ok = await request(app).get("/api/appeals?status=open,in_review").set(appealHandlerHeaders);
    expect(ok.status).toBe(200);
  });
});
