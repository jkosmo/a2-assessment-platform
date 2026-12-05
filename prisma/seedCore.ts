type SeedQuestion = {
  stem: string;
  options: string[];
  correctAnswer: string;
  rationale: string;
};

type SeedModuleInput = {
  title: string;
  description: string;
  certificationLevel: string;
  taskText: string;
  assessorExpectedContent: string;
  promptSystem: string;
  promptTemplate: string;
  promptExample: string;
  mcqTitle: string;
  questions: SeedQuestion[];
};

// #1048: nivaaet i seed-modulene under sto som "foundation" - en levning fra da feltet var
// fritekst og forfattere fikk «ren tekst, f.eks. foundation» som instruks. Produktet tilbyr i
// dag bare basic / intermediate / advanced (CERTIFICATION_LEVELS), saa seed-dataen framstilte
// en modul produktet ikke kan lage.
//
// DET BLE SYNLIG FOERST DA ET NIVAA BEGYNTE AA BETY NOE. Nivaaet slaar opp forventet
// svarlengde, og et nivaa utenfor skalaen gir INGEN forventning. Da kan vi ikke maale om et
// svar er for kort, og hovedregelen - «et menneske ser paa den» - staar. Seks policy-tester
// falt paa nettopp det.
//
// ENDRINGEN GJELDER BARE SEED-DATAEN. Ekte moduler som baerer et nivaa utenfor skalaen blir
// bevart med vilje (se admin-content-shell.js), og for dem er «kan ikke maale» det RIKTIGE
// svaret: har ingen sagt hvor langt svaret skulle vaere, avgjoer et menneske.
export async function runSeed(prisma: any) {
  const now = new Date();

  const admin = await prisma.user.upsert({
    where: { email: "admin@company.com" },
    update: { name: "Platform Admin", externalId: "admin-1" },
    create: {
      externalId: "admin-1",
      name: "Platform Admin",
      email: "admin@company.com",
      department: "Technology",
    },
  });

  const participant = await prisma.user.upsert({
    where: { email: "participant@company.com" },
    update: { name: "Platform Participant", externalId: "participant-1" },
    create: {
      externalId: "participant-1",
      name: "Platform Participant",
      email: "participant@company.com",
      department: "Consulting",
    },
  });

  const reviewer = await prisma.user.upsert({
    where: { email: "reviewer1@company.com" },
    update: { name: "Platform Reviewer", externalId: "reviewer-user-1" },
    create: {
      externalId: "reviewer-user-1",
      name: "Platform Reviewer",
      email: "reviewer1@company.com",
      department: "Quality",
    },
  });

  const appealHandler = await prisma.user.upsert({
    where: { email: "appeal.handler@company.com" },
    update: { name: "Platform Appeal Handler", externalId: "handler-1" },
    create: {
      externalId: "handler-1",
      name: "Platform Appeal Handler",
      email: "appeal.handler@company.com",
      department: "Quality",
    },
  });

  const seedRoleMap = new Map<string, string[]>([
    [admin.id, ["ADMINISTRATOR", "REPORT_READER"]],
    [participant.id, ["PARTICIPANT"]],
    [reviewer.id, ["REVIEWER"]],
    [appealHandler.id, ["APPEAL_HANDLER"]],
  ]);

  for (const [userId, expectedRoles] of seedRoleMap.entries()) {
    await prisma.roleAssignment.deleteMany({
      where: { userId },
    });

    for (const appRole of expectedRoles) {
      await prisma.roleAssignment.create({
        data: {
          userId,
          appRole,
          validFrom: now,
          createdBy: "seed",
        },
      });
    }
  }

  const firstModule = await createSeedModuleBundle(prisma, admin.id, now, {
    title: "Generative AI Foundations",
    description: "M0 seeded module for development and integration testing.",
    certificationLevel: "basic",
    taskText: "Complete the assignment and submit your response.",
    assessorExpectedContent: "Include concrete examples and reasoning that support your answer.",
    promptSystem: "You are an assessment assistant. Return strict JSON only.",
    promptTemplate: "Evaluate submission against rubric and provide criterion rationales.",
    promptExample: "Strong response with clear iteration evidence.",
    mcqTitle: "M0 baseline MCQ set",
    questions: [
      {
        stem: "What is the recommended model ownership boundary?",
        options: [
          "LLM owns final decision",
          "Backend owns final decision",
          "Reviewer is optional for all cases",
          "No scoring needed",
        ],
        correctAnswer: "Backend owns final decision",
        rationale:
          "The LLM must provide structured input, while backend owns final scoring and decisions.",
      },
      {
        stem: "What should be configuration-first?",
        options: [
          "Prompt versions and thresholds",
          "Secrets in source code",
          "Deployment keys in UI code",
          "Hardcoded policy values",
        ],
        correctAnswer: "Prompt versions and thresholds",
        rationale: "Frequently changing behavior should be configurable.",
      },
    ],
  });

  const secondModule = await createSeedModuleBundle(prisma, admin.id, now, {
    title: "AI Governance and Risk Essentials",
    description: "Second seeded module for multi-module flow testing and UX verification.",
    certificationLevel: "basic",
    taskText: "Assess governance risks and document a practical mitigation approach.",
    assessorExpectedContent: "Describe concrete controls, owners, and follow-up actions.",
    promptSystem: "You are an assessment assistant focused on governance and risk quality.",
    promptTemplate: "Evaluate governance submission against rubric and return strict JSON.",
    promptExample: "Strong response identifies risk, mitigation, owner, and monitoring cadence.",
    mcqTitle: "Governance baseline MCQ set",
    questions: [
      {
        stem: "Which control best supports traceability in AI assessments?",
        options: [
          "Ad hoc reviewer notes without timestamps",
          "Versioned decisions and audit trail",
          "Manual score updates without logs",
          "Deleting historical submissions after scoring",
        ],
        correctAnswer: "Versioned decisions and audit trail",
        rationale: "Traceability requires immutable history and explicit decision lineage.",
      },
      {
        stem: "What is the preferred response when model confidence is low?",
        options: [
          "Auto-pass to avoid queue growth",
          "Route to manual review by policy",
          "Ignore confidence and use total score only",
          "Hide confidence signal from administrators",
        ],
        correctAnswer: "Route to manual review by policy",
        rationale: "Low confidence should trigger human review for control and quality.",
      },
    ],
  });

  await createSeedPendingManualReview(prisma, {
    now,
    participantId: participant.id,
    reviewerId: reviewer.id,
    moduleId: firstModule.moduleId,
    moduleVersionId: firstModule.moduleVersionId,
    rubricVersionId: firstModule.rubricVersionId,
    promptTemplateVersionId: firstModule.promptTemplateVersionId,
    mcqSetVersionId: firstModule.mcqSetVersionId,
    mcqQuestionIds: firstModule.mcqQuestionIds,
  });

  // #934: regelen om beståtte per kurs er på i prod og på stage siden 2026-11-06, og slås aldri av igjen. Testene og den lokale
  // databasen skal måle den samme regelen. Raden er den `npm run module-credit:switch-on` skriver.
  await prisma.platformConfig.upsert({
    where: { key: "module_pass_per_course" },
    create: { key: "module_pass_per_course", value: "on", updatedBy: "seed" },
    update: { value: "on" },
  });

  console.log("Seed completed", {
    adminEmail: admin.email,
    participantEmail: participant.email,
    reviewerEmail: reviewer.email,
    appealHandlerEmail: appealHandler.email,
    modules: [
      { moduleId: firstModule.moduleId, moduleVersionId: firstModule.moduleVersionId },
      { moduleId: secondModule.moduleId, moduleVersionId: secondModule.moduleVersionId },
    ],
  });
}

async function createSeedModuleBundle(prisma: any, adminId: string, now: Date, input: SeedModuleInput) {
  const module = await prisma.module.create({
    data: {
      title: input.title,
      description: input.description,
      certificationLevel: input.certificationLevel,
    },
  });

  const rubric = await prisma.rubricVersion.create({
    data: {
      moduleId: module.id,
      versionNo: 1,
      criteriaJson: JSON.stringify({
        task_comprehension: "0-4",
        quality_and_depth: "0-4",
        evidence_and_examples: "0-4",
        reasoning_and_reflection: "0-4",
        clarity_and_structure: "0-4",
      }),
      scalingRuleJson: JSON.stringify({ practical_weight: 70, max_total: 20 }),
      active: true,
    },
  });

  const prompt = await prisma.promptTemplateVersion.create({
    data: {
      moduleId: module.id,
      versionNo: 1,
      systemPrompt: input.promptSystem,
      userPromptTemplate: input.promptTemplate,
      examplesJson: JSON.stringify([{ example: input.promptExample }]),
      active: true,
    },
  });

  const mcqSet = await prisma.mCQSetVersion.create({
    data: {
      moduleId: module.id,
      versionNo: 1,
      title: input.mcqTitle,
      active: true,
      questions: {
        create: input.questions.map((question) => ({
          moduleId: module.id,
          stem: question.stem,
          optionsJson: JSON.stringify(question.options),
          correctAnswer: question.correctAnswer,
          rationale: question.rationale,
        })),
      },
    },
    include: { questions: true },
  });

  const moduleVersion = await prisma.moduleVersion.create({
    data: {
      moduleId: module.id,
      versionNo: 1,
      // #1177: teksten hører til versjonen.
      title: module.title,
      description: module.description,
      taskText: input.taskText,
      assessorExpectedContent: input.assessorExpectedContent,
      rubricVersionId: rubric.id,
      promptTemplateVersionId: prompt.id,
      mcqSetVersionId: mcqSet.id,
      publishedBy: adminId,
      publishedAt: now,
    },
  });

  await prisma.module.update({
    where: { id: module.id },
    data: { activeVersionId: moduleVersion.id },
  });

  return {
    moduleId: module.id,
    moduleVersionId: moduleVersion.id,
    rubricVersionId: rubric.id,
    promptTemplateVersionId: prompt.id,
    mcqSetVersionId: mcqSet.id,
    mcqQuestionIds: mcqSet.questions.map((question: { id: string }) => question.id),
  };
}

async function createSeedPendingManualReview(
  prisma: any,
  input: {
    now: Date;
    participantId: string;
    reviewerId: string;
    moduleId: string;
    moduleVersionId: string;
    rubricVersionId: string;
    promptTemplateVersionId: string;
    mcqSetVersionId: string;
    mcqQuestionIds: string[];
  },
) {
  const submittedAt = new Date(input.now.getTime() - 3 * 60 * 60 * 1000);
  const completedAt = new Date(input.now.getTime() - 2 * 60 * 60 * 1000);
  const evaluatedAt = new Date(input.now.getTime() - 110 * 60 * 1000);
  const decisionAt = new Date(input.now.getTime() - 105 * 60 * 1000);
  const reviewCreatedAt = new Date(input.now.getTime() - 100 * 60 * 1000);

  const submission = await prisma.submission.create({
    data: {
      userId: input.participantId,
      moduleId: input.moduleId,
      moduleVersionId: input.moduleVersionId,
      locale: "nb",
      deliveryType: "text",
      responseJson: JSON.stringify({
        response:
          "Seeded response for manual review queue visibility. The answer is useful, but contains enough ambiguity to require a human decision.",
      }),
      submittedAt,
      submissionStatus: "UNDER_REVIEW",
    },
  });

  const attempt = await prisma.mCQAttempt.create({
    data: {
      submissionId: submission.id,
      mcqSetVersionId: input.mcqSetVersionId,
      startedAt: new Date(submittedAt.getTime() + 2 * 60 * 1000),
      completedAt,
      rawScore: input.mcqQuestionIds.length,
      scaledScore: 100,
      percentScore: 100,
    },
  });

  await prisma.mCQResponse.createMany({
    data: input.mcqQuestionIds.map((questionId) => ({
      mcqAttemptId: attempt.id,
      questionId,
      selectedAnswer: "Seeded correct answer",
      isCorrect: true,
    })),
  });

  await prisma.lLMEvaluation.create({
    data: {
      submissionId: submission.id,
      moduleVersionId: input.moduleVersionId,
      modelName: "seed-manual-review-model",
      promptTemplateVersionId: input.promptTemplateVersionId,
      requestPayloadHash: "seed-pending-manual-review",
      responseJson: JSON.stringify({
        criterion_rationales: {
          relevance_for_case: "Relevant, but governance controls are only partially evidenced.",
          quality_and_utility: "Useful answer with uneven depth.",
          iteration_and_improvement: "Some iteration is visible.",
          human_quality_assurance: "Manual checks are described, but not fully evidenced.",
          responsible_use: "Responsible-use section is ambiguous and needs a human reviewer.",
        },
        improvement_advice: [
          "Clarify who approves the final output before release.",
          "Explain the concrete human quality gate and escalation path.",
        ],
        manual_review_recommended: true,
      }),
      rubricTotal: 13,
      practicalScoreScaled: 62,
      passFailPractical: true,
      manualReviewRecommended: true,
      confidenceNote: "Medium confidence due to ambiguous human oversight evidence.",
      evaluatedAt,
      createdAt: evaluatedAt,
    },
  });

  await prisma.assessmentDecision.create({
    data: {
      submissionId: submission.id,
      moduleVersionId: input.moduleVersionId,
      rubricVersionId: input.rubricVersionId,
      promptTemplateVersionId: input.promptTemplateVersionId,
      mcqScaledScore: 100,
      practicalScaledScore: 62,
      totalScore: 74,
      redFlagsJson: JSON.stringify([
        {
          code: "ambiguous_human_oversight",
          severity: "medium",
          message: "Human quality gate is not described clearly enough for automatic approval.",
        },
      ]),
      passFailTotal: true,
      decisionType: "AUTOMATIC",
      decisionReason:
        "Seeded automatic decision created before manual review. Final result is pending human review.",
      finalisedAt: decisionAt,
    },
  });

  await prisma.manualReview.create({
    data: {
      submissionId: submission.id,
      reviewerId: input.reviewerId,
      reviewStatus: "OPEN",
      createdAt: reviewCreatedAt,
      triggerReason:
        "Seeded pending review for workspace visibility. Human review is required because governance and oversight evidence is ambiguous.",
    },
  });
}
