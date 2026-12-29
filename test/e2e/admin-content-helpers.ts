import { expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

// #599: shared e2e harness for the admin-content suite. Extracted from
// admin-content-workspaces.spec.ts so multiple spec files can reuse the mock API +
// helpers WITHOUT importing a test file (Playwright forbids one spec importing another).

type MockModule = {
  id: string;
  title: string;
  activeVersion?: { versionNo: number };
};

type MockLibraryModule = {
  id: string;
  title?: string;
  status?: string;
  courseCount?: number;
  // #894: hvilke språk tittelen faktisk finnes på. Tom liste = lagret som ren streng, altså
  // «skrevet på ett språk» — og da mangler de to andre.
  titleLocales?: string[];
  // #787/#894: en rad forfatteren ikke eier. Den skal ikke telles med i en samlet oversetting —
  // patchen ville gitt 403.
  canManage?: boolean;
  // #745: modules carry the courses they belong to (used by the "Brukt i kurs" popover
  // and the course filter). Kept optional so existing fixtures are unaffected.
  courses?: Array<{ id: string; title: string }>;
};

type MockCourse = {
  id: string;
  title: Record<string, string> | string;
  certificationLevel: string | null;
  enrollmentPolicy?: "OPEN" | "RESTRICTED";
  moduleCount?: number;
  updatedAt?: string;
  publishedAt?: string | null;
  description?: Record<string, string> | string | null;
  /** #1093: plassering i «Mine kurs»; null/utelatt = alfabetisk. */
  sortOrder?: number | null;
  /** 2.102.0: temaene kurset står under, med navnet på leserens språk. */
  themes?: Array<{ id: string; name: string }>;
  modules?: Array<{
    moduleId: string;
    sortOrder: number;
    moduleTitle?: Record<string, string> | string;
  }>;
  archivedAt?: string | null;
  /** #1165: kan den som ser kurset, endre det? Utelatt = ja (som tjeneren før feltet fantes). */
  canManage?: boolean;
};

type MockNavigationItem = {
  id: string;
  path: string;
  labelKey: string;
  requiredRoles?: string[];
};

export type MockModuleExport = {
  module: {
    id: string;
    title: Record<string, string>;
    certificationLevel?: string;
    activeVersionId?: string | null;
    archivedAt?: string | null;
  };
  selectedConfiguration: {
    source?: string | null;
    moduleVersion?: any;
    rubricVersion?: any;
    promptTemplateVersion?: any;
    mcqSetVersion?: any;
  };
  versions: {
    moduleVersions: any[];
    rubricVersions: any[];
    promptTemplateVersions: any[];
    mcqSetVersions: any[];
  };
  // Sent by getModuleContentBundle so Innstillinger can show which number an empty "Samlet
  // beståttgrense" falls back to, without storing it. Mirrors config/assessment-rules.json.
  // #464-standard: baandet under terskelen. Fiksturen maa BAERE det — plassholderen i
  // innstillingspanelet regnes fra det, og uten feltet ville testen maalt fallbacken «Ingen».
  platformDefaults: { totalMin: number; borderlineBelowMin?: number | null };
  /** #1165: kan den som ser modulen, endre den? Utelatt = ja (som tjeneren før feltet fantes). */
  canManage?: boolean;
};

export function localizedText(base: string): Record<string, string> {
  return {
    "en-GB": `${base} (EN)`,
    nb: `${base} (NB)`,
    nn: `${base} (NN)`,
  };
}

function buildMockQuestion(index: number, optionCount = 4) {
  const options = Array.from({ length: optionCount }, (_, optionIndex) =>
    `Option ${index + 1}${String.fromCharCode(65 + optionIndex)}`,
  );
  return {
    stem: `Question ${index + 1}?`,
    options,
    correctAnswer: options[1],
    rationale: `Because option ${index + 1}B is the strongest fit.`,
  };
}

export function buildMockModuleExport({
  id,
  title,
  certificationLevel = "basic",
  taskText = localizedText("Scenario text"),
  assessorExpectedContent = localizedText("Strong answers should explain the main concepts."),
  mcqQuestions = [],
  activeVersionId = null,
  moduleVersionId = null,
  // #896 S4: the save path reads the STORED mode when the session draft has none, so specs that
  // exercise a non-default module type have to be able to set it on the fixture.
  assessmentMode = "FREETEXT_PLUS_MCQ",
  // #896 S4: participant-visible in the module list, so the publish gate covers it. Undefined
  // means "this module has no description" — a distinct case from "an empty one".
  description = undefined,
  // Needed to reproduce the blank-locale save failure reported from stage: a map with some
  // locales filled and one empty is an ordinary state, and it used to be sent verbatim.
  candidateTaskConstraints = undefined,
}: {
  id: string;
  title: string;
  certificationLevel?: string;
  taskText?: Record<string, string>;
  assessorExpectedContent?: Record<string, string>;
  mcqQuestions?: Array<{
    stem: Record<string, string>;
    options: Record<string, string>[];
    correctAnswer: Record<string, string>;
    rationale: Record<string, string>;
  }>;
  activeVersionId?: string | null;
  moduleVersionId?: string | null;
  assessmentMode?: string;
  description?: Record<string, string> | undefined;
  candidateTaskConstraints?: Record<string, string> | undefined;
}): MockModuleExport {
  const moduleVersion = moduleVersionId
    ? {
        id: moduleVersionId,
        versionNo: 1,
        assessmentMode,
        ...(candidateTaskConstraints ? { candidateTaskConstraints } : {}),
        taskText,
        assessorExpectedContent,
        submissionSchema: {
          fields: [
            {
              id: "response",
              label: localizedText("Your answer"),
              type: "textarea",
              required: true,
              placeholder: localizedText("Write your answer here"),
            },
          ],
        },
      }
    : null;

  const mcqSetVersion = mcqQuestions.length
    ? {
        id: `${id}-mcq-1`,
        title: localizedText(title),
        questions: mcqQuestions,
      }
    : null;

  return {
    module: {
      id,
      title: localizedText(title),
      ...(description ? { description } : {}),
      certificationLevel,
      activeVersionId,
      archivedAt: null,
    },
    selectedConfiguration: {
      source: moduleVersion ? "draftModuleVersion" : null,
      moduleVersion,
      rubricVersion: moduleVersion
        ? {
            id: `${id}-rubric-1`,
            versionNo: 1,
            criteria: {},
            scalingRule: {},
          }
        : null,
      promptTemplateVersion: moduleVersion
        ? {
            id: `${id}-prompt-1`,
            versionNo: 1,
            systemPrompt: localizedText("You are an assessment assistant."),
            userPromptTemplate: localizedText("Evaluate the participant answer."),
            examples: [],
          }
        : null,
      mcqSetVersion,
    },
    versions: {
      moduleVersions: moduleVersion ? [moduleVersion] : [],
      rubricVersions: moduleVersion
        ? [
            {
              id: `${id}-rubric-1`,
              versionNo: 1,
              criteria: {},
              scalingRule: {},
            },
          ]
        : [],
      promptTemplateVersions: moduleVersion
        ? [
            {
              id: `${id}-prompt-1`,
              versionNo: 1,
              systemPrompt: localizedText("You are an assessment assistant."),
              userPromptTemplate: localizedText("Evaluate the participant answer."),
              examples: [],
            },
          ]
        : [],
      mcqSetVersions: mcqSetVersion ? [mcqSetVersion] : [],
    },
    // Matches config/assessment-rules.json. Only `totalMin` has a platform fallback; the other
    // three pass rules are simply OFF when unset, which is why the panel's placeholders differ.
    platformDefaults: { totalMin: 70, borderlineBelowMin: 10 },
  };
}

export async function clickEnabledButton(page: Page, label: string | RegExp) {
  const button = page
    .locator("button:enabled")
    .filter(typeof label === "string" ? { hasText: label } : { hasText: label })
    .last();
  // #1046 D5: knappen kan ligge under «Mer» i en handlingsrad — åpne menyen først.
  await revealRowAction(page, button);
  await expect(button).toBeVisible();
  await button.click();
}

export async function submitActiveChatInput(page: Page, value: string) {
  const input = page.locator(".chat-text-input:enabled, .chat-textarea:enabled").last();
  await expect(input).toBeVisible();
  await input.fill(value);
  await clickEnabledButton(page, /Next|Neste|Næste/i);
}

function courseTitleForLocale(title: Record<string, string> | string | undefined, locale = "en-GB") {
  if (!title) return "";
  if (typeof title === "string") return title;
  return title[locale] ?? title["en-GB"] ?? title.nb ?? title.nn ?? Object.values(title)[0] ?? "";
}

export function courseTextForLocale(value: Record<string, string> | string | undefined | null, locale = "en-GB") {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value[locale] ?? value["en-GB"] ?? value.nb ?? value.nn ?? Object.values(value)[0] ?? "";
}

export async function mockCommonApis(page: Page, {
  modules = [],
  libraryModules = [],
  courses = [],
  moduleExports = {},
  navigationItems = [],
  meRoles = ["SUBJECT_MATTER_OWNER"],
}: {
  modules?: MockModule[];
  libraryModules?: MockLibraryModule[];
  courses?: MockCourse[];
  moduleExports?: Record<string, MockModuleExport>;
  navigationItems?: MockNavigationItem[];
  meRoles?: string[];
} = {}) {
  const mutableModules = [...modules];
  const exportMap = new Map<string, MockModuleExport>(Object.entries(moduleExports));
  const mutableCourses = courses.map((course) => ({
    ...course,
    description: course.description ?? null,
    modules: [...(course.modules ?? [])],
    archivedAt: course.archivedAt ?? null,
  }));
  const state = {
    mutableModules,
    mutableCourses,
    exportMap,
    lastDraftGenerationBody: null as any,
    lastDraftLocalizationBody: null as any,
    // #896 S4: the per-field localizer, used for description and for modules the draft localizer
    // cannot serve.
    lastSectionLocalizationBody: null as any,
    lastMcqLocalizationBody: null as any,
    criteriaLocalizationBodies: [] as any[],
    lastCourseLocalizationBodies: [] as any[],
    lastTitlePatchBody: null as any,
    // #905: tests need to see exactly which locales a save actually sent.
    lastModuleVersionBody: null as any,
    // #918: the shape of the title a creation path sends. A bare string means "one language, not
    // translated yet"; a three-locale map claims a translation. The difference is invisible in the
    // UI and decides whether the publish gate ever sees the gap.
    lastModuleCreateBody: null as any,
    // #919: what the drift dialog actually persists as the new rubric.
    lastRubricVersionBody: null as any,
    lastSourceMaterialExtraction: null as any,
  };
  const extractionJobs = new Map<string, { fileName: string; extractedText: string }>();
  // #896 S3c: a real save always writes a NEW module version, and the client now checks that the
  // reload actually shows it — the only signal that covers criteria-, prompt- or policy-only
  // saves, which change none of the fields the older check compared. A mock that returns the same
  // id every time would make that check fire on every successful save.
  let composedVersionCounter = 1;

  await page.route("**/participant/config", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        authMode: "mock",
        navigation: {
          items: navigationItems,
          workspaceItems: navigationItems,
          profileItem: navigationItems.find((item) => item.id === "profile") ?? null,
        },
        identityDefaults: {
          userId: "content-owner-1",
          email: "content.owner@example.test",
          name: "Content Owner",
          department: "Learning",
          roles: meRoles,
        },
      }),
    });
  });

  await page.route("**/version", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ version: "e2e" }),
    });
  });

  await page.route("**/api/queue-counts", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ reviews: 0, appeals: 0 }),
    });
  });

  await page.route("**/api/me", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "content-owner-1",
          email: "content.owner@example.test",
          name: "Content Owner",
          roles: meRoles,
        },
        consent: { accepted: true },
        pendingDeletion: null,
      }),
    });
  });

  await page.route("**/api/me/consent", async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        version: "e2e-consent",
        platformName: "A2",
        body: "Consent accepted in test.",
      }),
    });
  });

  await page.route("**/api/admin/content/modules/library**", async (route: Route) => {
    // Default library fixtures to status: "published" so they appear in the
    // course module picker after the #440 filter (only published modules are
    // pickable). Tests that need other statuses must set it explicitly.
    // #1046 steg B: den ekte ruten sender også `lifecycle`; mock-en gjør det samme (utledet av status).
    const modulesWithStatus = libraryModules.map((m) => {
      const status = (m as { status?: string }).status ?? "published";
      const lifecycle = ["published", "published_with_draft", "archived"].includes(status) ? status : "draft";
      return { status, lifecycle, ...m };
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ modules: modulesWithStatus }),
    });
  });

  await page.route("**/api/admin/content/modules/*/export", async (route: Route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const moduleId = decodeURIComponent(parts[parts.length - 2] ?? "");
    const moduleExport = exportMap.get(moduleId);
    await route.fulfill({
      status: moduleExport ? 200 : 404,
      contentType: "application/json",
      body: JSON.stringify(moduleExport ? { moduleExport } : { error: "not_found" }),
    });
  });

  await page.route("**/api/admin/content/generate/module-draft/localize", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      title?: string;
      taskText?: string;
      assessorExpectedContent?: string;
      sourceLocale?: string;
      targetLocale?: string;
    };
    state.lastDraftLocalizationBody = body;
    const suffix = body.targetLocale ?? "xx";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        title: body.title ? `${body.title} [${suffix}]` : undefined,
        taskText: `${body.taskText ?? ""} [${suffix}]`,
        assessorExpectedContent: `${body.assessorExpectedContent ?? ""} [${suffix}]`,
      }),
    });
  });

  // The per-field localizer. #896 S4's gap-fill uses it for fields the module-draft localizer
  // cannot handle — the description, and any body field on a module that lacks the task text +
  // answer key pair that endpoint's schema demands. Without this mock those specs would hit the
  // static server and 404.
  await page.route("**/api/admin/content/sections/localize", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      title?: string;
      bodyMarkdown?: string;
      sourceLocale?: string;
      targetLocale?: string;
    };
    state.lastSectionLocalizationBody = body;
    const suffix = body.targetLocale ?? "xx";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...(body.title !== undefined ? { title: `${body.title} [${suffix}]` } : {}),
        ...(body.bodyMarkdown !== undefined ? { bodyMarkdown: `${body.bodyMarkdown} [${suffix}]` } : {}),
      }),
    });
  });

  await page.route("**/api/admin/content/courses/localize-copy", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      title?: string;
      description?: string;
      sourceLocale?: string;
      targetLocale?: string;
    };
    state.lastCourseLocalizationBodies.push(body);
    const suffix = body.targetLocale ?? "xx";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        title: body.title ? `${body.title} [${suffix}]` : undefined,
        description: body.description ? `${body.description} [${suffix}]` : undefined,
      }),
    });
  });

  await page.route("**/api/admin/content/modules/*/title", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }

    const body = route.request().postDataJSON() as { title?: Record<string, string> };
    state.lastTitlePatchBody = body;
    moduleExport.module.title = {
      ...moduleExport.module.title,
      ...(body.title ?? {}),
    };

    const moduleRecord = mutableModules.find((item) => item.id === moduleId);
    if (moduleRecord) {
      moduleRecord.title =
        moduleExport.module.title["en-GB"] ?? moduleExport.module.title.nb ?? moduleExport.module.title.nn ?? moduleRecord.title;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ module: { id: moduleId, title: moduleExport.module.title } }),
    });
  });

  // Mock for the blueprint endpoint (v1.1.53 / #372). Called between cert-level
  // selection and the actual draft generation. The shell shows an editable preview
  // (v1.1.71 / #448 / B1) with "Use this plan" / "Regenerate" buttons. Tests typically
  // click "Use this plan" to accept the mocked blueprint and continue.
  await page.route("**/api/admin/content/generate/blueprint", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      certificationLevel?: string;
      sourceMaterial?: string;
      locale?: string;
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        blueprint: {
          learningObjectives: ["Stub objective for E2E test"],
          keyTopics: ["Stub key topic"],
          mcqProfile: { suggestedCount: 3 },
          notes: `Mock blueprint for ${body.certificationLevel ?? "basic"}`,
        },
      }),
    });
  });

  await page.route("**/api/admin/content/generate/module-draft", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      certificationLevel?: string;
      generationMode?: string;
      sourceMaterial?: string;
    };
    state.lastDraftGenerationBody = body;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        taskText: `Scenario for ${body.certificationLevel ?? "basic"} / ${body.generationMode ?? "ordinary"}`,
        assessorExpectedContent: "A strong response should explain the core concepts clearly.",
      }),
    });
  });

  await page.route("**/api/admin/content/source-material/extract", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      fileName?: string;
      mimeType?: string;
      contentBase64?: string;
    };
    state.lastSourceMaterialExtraction = body;
    const fileName = body.fileName ?? "upload.txt";
    const jobId = `extract-job-${extractionJobs.size + 1}`;
    extractionJobs.set(jobId, {
      fileName,
      extractedText: `Extracted source material from ${fileName}`,
    });
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ jobId, status: "pending" }),
    });
  });

  await page.route("**/api/admin/content/source-material/extract/*", async (route: Route) => {
    const jobId = decodeURIComponent(route.request().url().split("/").at(-1) ?? "");
    const job = extractionJobs.get(jobId);
    if (!job) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        jobId,
        status: "done",
        fileName: job.fileName,
        extractedText: job.extractedText,
      }),
    });
  });

  // #1217: kriteriene oversettes ved lagring og fra «Fyll inn det som mangler». Hvert kall føres, så en test kan se hva som ble sendt.
  await page.route("**/api/admin/content/generate/rubric/localize", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      criteria: Array<{ id: string; label?: string; description?: string }>;
      sourceLocale: string;
      targetLocale: string;
    };
    state.criteriaLocalizationBodies.push(body);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        criteria: body.criteria.map((c) => ({
          id: c.id,
          ...(c.label ? { label: `${c.label} [${body.targetLocale}]` } : {}),
          ...(c.description ? { description: `${c.description} [${body.targetLocale}]` } : {}),
        })),
        rejected: [],
      }),
    });
  });

  await page.route("**/api/admin/content/generate/mcq/localize", async (route: Route) => {
    const body = route.request().postDataJSON() as {
      questions?: Array<{ stem?: string; options?: string[]; correctAnswer?: string; rationale?: string }>;
      sourceLocale?: string;
      targetLocale?: string;
    };
    state.lastMcqLocalizationBody = body;
    const targetLocale = body.targetLocale ?? "xx";
    const questions = (body.questions ?? []).map((question) => ({
      stem: `${question.stem ?? ""} [${targetLocale}]`,
      options: (question.options ?? []).map((option) => `${option} [${targetLocale}]`),
      correctAnswer: `${question.correctAnswer ?? ""} [${targetLocale}]`,
      rationale: `${question.rationale ?? ""} [${targetLocale}]`,
    }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ questions }),
    });
  });

  await page.route("**/api/admin/content/generate/mcq", async (route: Route) => {
    const body = route.request().postDataJSON() as { questionCount?: number; optionCount?: number };
    const questionCount = body.questionCount ?? 3;
    const optionCount = body.optionCount ?? 4;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        questions: Array.from({ length: questionCount }, (_, index) => buildMockQuestion(index, optionCount)),
      }),
    });
  });

  await page.route("**/api/admin/content/modules/*/rubric-versions", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    // #919: the drift dialog persists through this route, and what it writes here IS the new
    // rubric. Echoing an empty record back made every assertion about accepted criteria read the
    // fixture instead of the payload.
    const body = (route.request().postDataJSON() ?? {}) as { criteria?: unknown; scalingRule?: unknown };
    state.lastRubricVersionBody = body;
    const rubricVersion = {
      id: `${moduleId}-rubric-1`,
      versionNo: 1,
      criteria: body.criteria ?? {},
      scalingRule: body.scalingRule ?? {},
    };
    moduleExport.selectedConfiguration.rubricVersion = rubricVersion;
    moduleExport.versions.rubricVersions = [rubricVersion];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ rubricVersion }),
    });
  });

  // /rubric-versions/ensure — v1.1.69 (#447). Shell-save now uses this endpoint instead of
  // the legacy /rubric-versions create flow. Returns existing rubric if present, or creates
  // a new one. Tests don't exercise LLM auto-generation; the mock returns a stub rubric
  // version with the standard storage shape.
  await page.route("**/api/admin/content/modules/*/rubric-versions/ensure", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-3, -2)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const existing = moduleExport.selectedConfiguration.rubricVersion;
    if (existing) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ rubricVersion: existing, autoGenerated: false, reused: true }),
      });
      return;
    }
    const rubricVersion = {
      id: `${moduleId}-rubric-1`,
      versionNo: 1,
      criteria: {},
      scalingRule: {},
    };
    moduleExport.selectedConfiguration.rubricVersion = rubricVersion;
    moduleExport.versions.rubricVersions = [rubricVersion];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ rubricVersion, autoGenerated: false, reused: false }),
    });
  });

  await page.route("**/api/admin/content/modules/*/prompt-template-versions", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const body = route.request().postDataJSON() as { systemPrompt?: string; userPromptTemplate?: string; examples?: unknown[] };
    const promptTemplateVersion = {
      id: `${moduleId}-prompt-1`,
      versionNo: 1,
      systemPrompt: body.systemPrompt ?? localizedText("System prompt"),
      userPromptTemplate: body.userPromptTemplate ?? localizedText("User prompt"),
      examples: body.examples ?? [],
    };
    moduleExport.selectedConfiguration.promptTemplateVersion = promptTemplateVersion;
    moduleExport.versions.promptTemplateVersions = [promptTemplateVersion];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ promptTemplateVersion }),
    });
  });

  await page.route("**/api/admin/content/modules/*/mcq-set-versions", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const body = route.request().postDataJSON() as { title?: Record<string, string>; questions?: any[] };
    const mcqSetVersion = {
      id: `${moduleId}-mcq-1`,
      versionNo: 1,
      title: body.title ?? localizedText(moduleExport.module.title["en-GB"] ?? moduleId),
      questions: body.questions ?? [],
    };
    moduleExport.selectedConfiguration.mcqSetVersion = mcqSetVersion;
    moduleExport.versions.mcqSetVersions = [mcqSetVersion];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ mcqSetVersion }),
    });
  });

  // #906: the composed save — one call carrying the rename, the components and the version.
  // Mirrors the granular mock below so existing assertions keep working: `lastModuleVersionBody`
  // still sees the version fields, and `lastTitlePatchBody` still sees the rename, which now
  // travels inside this body instead of a separate PATCH.
  await page.route("**/api/admin/content/modules/*/versions", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const body = route.request().postDataJSON() as {
      title?: unknown;
      taskText?: Record<string, string>;
      assessorExpectedContent?: Record<string, string>;
      submissionSchema?: unknown;
      rubric?: { criteria?: unknown; scalingRule?: unknown };
      promptTemplate?: unknown;
      mcqSet?: { title?: unknown; questions?: unknown[] };
      rubricVersionId?: string;
      promptTemplateVersionId?: string;
      mcqSetVersionId?: string;
      assessmentMode?: string;
      assessmentPolicy?: unknown;
    };
    state.lastModuleVersionBody = body;
    if (body.title !== undefined) state.lastTitlePatchBody = { title: body.title };

    const rubricVersion = body.rubric
      ? { id: `${moduleId}-rubric-composed`, versionNo: 1, criteria: body.rubric.criteria, scalingRule: body.rubric.scalingRule }
      : null;
    const promptTemplateVersion = body.promptTemplate ? { id: `${moduleId}-prompt-composed`, versionNo: 1 } : null;
    const mcqSetVersion = body.mcqSet
      ? { id: `${moduleId}-mcq-composed`, versionNo: 1, title: body.mcqSet.title, questions: body.mcqSet.questions ?? [] }
      : null;

    const moduleVersion = {
      id: `${moduleId}-version-${++composedVersionCounter}`,
      versionNo: composedVersionCounter,
      assessmentMode: body.assessmentMode ?? "FREETEXT_PLUS_MCQ",
      taskText: body.taskText ?? localizedText("Scenario text"),
      assessorExpectedContent: body.assessorExpectedContent ?? localizedText("Guidance text"),
      submissionSchema: body.submissionSchema ?? { fields: [] },
      assessmentPolicy: body.assessmentPolicy ?? null,
      // No inheriting from the previous version. The real endpoint stores exactly what the body
      // references, so a mode switch that omits a component produces a version with null for
      // it. Falling back to the old pointer here hid a bug where switching to MCQ-only left the
      // module unable to switch back (#896 S3b).
      rubricVersionId: rubricVersion?.id ?? body.rubricVersionId ?? null,
      promptTemplateVersionId: promptTemplateVersion?.id ?? body.promptTemplateVersionId ?? null,
      mcqSetVersionId: mcqSetVersion?.id ?? body.mcqSetVersionId ?? null,
    };
    moduleExport.selectedConfiguration.moduleVersion = moduleVersion;
    moduleExport.selectedConfiguration.source = "draftModuleVersion";
    if (rubricVersion) moduleExport.selectedConfiguration.rubricVersion = rubricVersion as never;
    if (mcqSetVersion) moduleExport.selectedConfiguration.mcqSetVersion = mcqSetVersion as never;
    // PREPEND, never replace. A module keeps its version history, and the UI reads that history
    // to decide which module types are still reachable. Replacing the list made a mode switch
    // look irreversible in tests while the real backend kept every version.
    moduleExport.versions.moduleVersions = [moduleVersion, ...moduleExport.versions.moduleVersions];
    if (rubricVersion) moduleExport.versions.rubricVersions = [rubricVersion, ...moduleExport.versions.rubricVersions];
    if (mcqSetVersion) moduleExport.versions.mcqSetVersions = [mcqSetVersion, ...moduleExport.versions.mcqSetVersions];

    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ moduleVersion, rubricVersion, promptTemplateVersion, mcqSetVersion }),
    });
  });

  await page.route("**/api/admin/content/modules/*/module-versions", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const body = route.request().postDataJSON() as {
      taskText?: Record<string, string>;
      assessorExpectedContent?: Record<string, string>;
      submissionSchema?: unknown;
      rubricVersionId?: string;
      promptTemplateVersionId?: string;
      mcqSetVersionId?: string;
    };
    state.lastModuleVersionBody = body;
    const moduleVersion = {
      id: `${moduleId}-version-${++composedVersionCounter}`,
      versionNo: composedVersionCounter,
      taskText: body.taskText ?? localizedText("Scenario text"),
      assessorExpectedContent: body.assessorExpectedContent ?? localizedText("Guidance text"),
      submissionSchema: body.submissionSchema ?? { fields: [] },
      rubricVersionId: body.rubricVersionId ?? moduleExport.selectedConfiguration.rubricVersion?.id ?? null,
      promptTemplateVersionId: body.promptTemplateVersionId ?? moduleExport.selectedConfiguration.promptTemplateVersion?.id ?? null,
      mcqSetVersionId: body.mcqSetVersionId ?? moduleExport.selectedConfiguration.mcqSetVersion?.id ?? null,
    };
    moduleExport.selectedConfiguration.moduleVersion = moduleVersion;
    moduleExport.selectedConfiguration.source = "draftModuleVersion";
    moduleExport.versions.moduleVersions = [moduleVersion];
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ moduleVersion }),
    });
  });

  await page.route("**/api/admin/content/modules/*/module-versions/*/publish", async (route: Route) => {
    const segments = new URL(route.request().url()).pathname.split("/");
    const moduleVersionId = decodeURIComponent(segments[segments.length - 2] ?? "");
    const moduleId = decodeURIComponent(segments[segments.length - 4] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (!moduleExport) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    moduleExport.module.activeVersionId = moduleVersionId;
    const versionNo = moduleExport.selectedConfiguration.moduleVersion?.versionNo ?? 1;
    const moduleRecord = mutableModules.find((item) => item.id === moduleId);
    if (moduleRecord) {
      moduleRecord.activeVersion = { versionNo };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        moduleVersion: moduleExport.selectedConfiguration.moduleVersion ?? { id: moduleVersionId, versionNo },
      }),
    });
  });

  await page.route("**/api/admin/content/modules/*/unpublish", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (moduleExport) {
      moduleExport.module.activeVersionId = null;
    }
    const moduleRecord = mutableModules.find((item) => item.id === moduleId);
    if (moduleRecord) {
      delete moduleRecord.activeVersion;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ moduleId }),
    });
  });

  await page.route("**/api/admin/content/modules/archive", async (route: Route) => {
    const archived = Array.from(exportMap.values())
      .filter((item) => item.module.archivedAt)
      .map((item) => ({
        id: item.module.id,
        title: courseTitleForLocale(item.module.title),
      }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ modules: archived }),
    });
  });

  // #1168: «Arkiver» spør tjeneren først. Standard: ingen kurs holder modulen igjen. En test som vil ha et annet svar, legger
  // sin egen rute etter denne (Playwright prøver den sist lagte først).
  await page.route("**/api/admin/content/modules/*/archive-preview", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("?")[0].split("/").slice(-2, -1)[0] ?? "");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ moduleId, archived: false, published: true, uses: [] }),
    });
  });

  await page.route("**/api/admin/content/modules/*/archive", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (moduleExport) {
      moduleExport.module.archivedAt = "2026-04-18T12:00:00.000Z";
      moduleExport.module.activeVersionId = null;
    }
    const moduleRecord = mutableModules.find((item) => item.id === moduleId);
    if (moduleRecord) {
      delete moduleRecord.activeVersion;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ moduleId, archivedAt: "2026-04-18T12:00:00.000Z" }),
    });
  });

  await page.route("**/api/admin/content/modules/*/restore", async (route: Route) => {
    const moduleId = decodeURIComponent(route.request().url().split("/").slice(-2, -1)[0] ?? "");
    const moduleExport = exportMap.get(moduleId);
    if (moduleExport) {
      moduleExport.module.archivedAt = null;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ moduleId }),
    });
  });

  await page.route("**/api/admin/content/modules", async (route: Route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ modules: mutableModules }),
      });
      return;
    }

    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as {
        title?: string | Record<string, string>;
        certificationLevel?: string;
      };
      state.lastModuleCreateBody = body;
      const index = mutableModules.length + 1;
      const id = `module-${index}`;
      // #918: `localizedTextSchema` is `string | {all three locales}`, and the conversation now
      // sends the string. Reading only the map shape turned every string title into "Module N",
      // which is the mock quietly asserting the shape the bug produced.
      const titleMap = body.title ?? localizedText(`Module ${index}`);
      const title = typeof titleMap === "string"
        ? titleMap
        : (titleMap["en-GB"] ?? titleMap.nb ?? titleMap.nn ?? `Module ${index}`);
      const module = { id, title, activeVersion: undefined };
      mutableModules.push(module);
      exportMap.set(
        id,
        buildMockModuleExport({
          id,
          title,
          certificationLevel: body.certificationLevel ?? "basic",
        }),
      );
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ module: { id, title: titleMap, certificationLevel: body.certificationLevel ?? "basic" } }),
      });
      return;
    }

    await route.fallback();
  });

  await page.route("**/api/admin/content/courses", async (route: Route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ courses: mutableCourses }),
      });
      return;
    }
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as {
        title?: Record<string, string> | string;
        description?: Record<string, string>;
        certificationLevel?: string;
      };
      const id = `course-${mutableCourses.length + 1}`;
      const course = {
        id,
        title: body.title ?? localizedText(`Course ${mutableCourses.length + 1}`),
        description: body.description ?? null,
        certificationLevel: body.certificationLevel ?? null,
        moduleCount: 0,
        updatedAt: "2026-04-18T12:00:00.000Z",
        publishedAt: undefined,
        modules: [],
        archivedAt: null,
      };
      mutableCourses.push(course);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ course }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });

  await page.route("**/api/admin/content/courses/*/modules", async (route: Route) => {
    const segments = new URL(route.request().url()).pathname.split("/");
    const courseId = decodeURIComponent(segments[segments.length - 2] ?? "");
    const course = mutableCourses.find((item) => item.id === courseId);
    if (!course) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }

    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as { modules?: Array<{ moduleId: string; sortOrder: number }> };
      course.modules = (body.modules ?? []).map((item) => {
        const moduleMatch =
          mutableModules.find((module) => module.id === item.moduleId) ??
          libraryModules.find((module) => module.id === item.moduleId) ??
          Array.from(exportMap.values()).find((module) => module.module.id === item.moduleId)?.module;
        return {
          moduleId: item.moduleId,
          sortOrder: item.sortOrder,
          moduleTitle:
            "title" in (moduleMatch ?? {})
              ? (moduleMatch as any).title
              : item.moduleId,
        };
      });
      course.moduleCount = course.modules.length;
      course.updatedAt = "2026-04-23T12:00:00.000Z";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ modules: course.modules }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ modules: course.modules }),
    });
  });

  // #934 skive 3: endret innhold lagres med navnet i ett kall til PUT …/content.
  await page.route("**/api/admin/content/courses/*/content", async (route: Route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const courseId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").slice(-2)[0] ?? "");
    const course = mutableCourses.find((item) => item.id === courseId);
    if (!course) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }
    const body = route.request().postDataJSON() as { title?: Record<string, string> | string; description?: Record<string, string> | string; certificationLevel?: string };
    course.title = body.title ?? course.title;
    course.description = body.description ?? course.description;
    course.certificationLevel = body.certificationLevel ?? course.certificationLevel;
    course.updatedAt = "2026-04-23T12:00:00.000Z";
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ course }) });
  });

  // #934 skive 3: kursskjemaet lagrer innholdet (PUT …/items) FØR navnet, så en endring aldri står levende
  // uten versjon. Uten et svar her feilet lagringen av innholdet i mockmiljøet, og navnet ble aldri sendt.
  // Bare PUT: GET faller videre, så spesifikasjoner som bruker modul-fallbacken (course.modules) er urørt.
  // Spesifikasjoner som registrerer sin egen items-rute, vinner (registrert senere).
  // #934 skive 4a: skjemaet har ingen reserveliste lenger — feiler GET …/items, kan kurset ikke lagres. Mockens
  // GET svarer derfor med kursets moduler som elementer (det reservelista tidligere laget av `course.modules`).
  await page.route("**/api/admin/content/courses/*/items", async (route: Route) => {
    if (route.request().method() === "GET") {
      const courseId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").slice(-2)[0] ?? "");
      const course = mutableCourses.find((item) => item.id === courseId);
      if (!course) return route.fallback();
      const items = (course.modules ?? []).map((m: { moduleId: string; sortOrder?: number; moduleTitle?: unknown }, index: number) => ({
        id: `ci-${m.moduleId}`,
        type: "MODULE",
        sortOrder: m.sortOrder ?? index,
        moduleId: m.moduleId,
        sectionId: null,
        title: m.moduleTitle ?? m.moduleId,
        discussionsEnabled: true,
        archivedAt: null,
      }));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items }) });
      return;
    }
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fulfill({ status: 204, body: "" });
  });

  // #734: the courses page GETs a publish-preview before publishing. Default to "everything already
  // published" so the plain publish path applies; specs that exercise the cascade dialog register
  // their own publish-preview route (which wins, being registered later).
  await page.route("**/api/admin/content/courses/*/publish-preview", async (route: Route) => {
    const segments = new URL(route.request().url()).pathname.split("/");
    const courseId = decodeURIComponent(segments[segments.length - 2] ?? "");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ courseId, allPublished: true, publishable: true, unpublishedItems: [] }),
    });
  });

  // #1164: «Publiser» spør alltid, og dialogen sier hvem som ser kurset etterpå. Standard: et åpent kurs (alle deltakere).
  // Spesifikasjoner som måler teksten, registrerer sin egen rute (den vinner, registrert senere).
  await page.route("**/api/admin/content/courses/*/publish-audience*", async (route: Route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ audience: { policy: "OPEN" } }) });
  });

  await page.route("**/api/admin/content/courses/*/publish", async (route: Route) => {
    const segments = new URL(route.request().url()).pathname.split("/");
    const courseId = decodeURIComponent(segments[segments.length - 2] ?? "");
    const course = mutableCourses.find((item) => item.id === courseId);
    if (!course) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }

    course.publishedAt = "2026-04-18T12:00:00.000Z";
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ course, publishedItems: [] }) });
  });

  await page.route("**/api/admin/content/courses/*", async (route: Route) => {
    const url = new URL(route.request().url());
    const segments = url.pathname.split("/");
    const isModulesRoute = segments.includes("modules");
    const isArchiveRoute = url.pathname.endsWith("/archive");
    const courseId = decodeURIComponent(
      isModulesRoute || isArchiveRoute
        ? (segments[segments.length - 2] ?? "")
        : (segments[segments.length - 1] ?? ""),
    );
    if (courseId === "localize-copy") {
      await route.fallback();
      return;
    }
    const course = mutableCourses.find((item) => item.id === courseId);

    if (isArchiveRoute && course) {
      course.archivedAt = "2026-04-18T12:00:00.000Z";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ course }) });
      return;
    }

    if (!course) {
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
      return;
    }

    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ course }),
      });
      return;
    }

    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        title?: Record<string, string> | string;
        description?: Record<string, string> | string;
        certificationLevel?: string;
      };
      course.title = body.title ?? course.title;
      course.description = body.description ?? course.description;
      course.certificationLevel = body.certificationLevel ?? course.certificationLevel;
      course.updatedAt = "2026-04-23T12:00:00.000Z";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ course }),
      });
      return;
    }

    if (route.request().method() === "DELETE") {
      const index = mutableCourses.findIndex((item) => item.id === courseId);
      if (index >= 0) {
        mutableCourses.splice(index, 1);
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ courseId }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({}),
    });
  });

  return state;
}

// #1046 D5: raden viser maks fire handlinger; resten ligger under «Mer» (<details class="row-more">).
// En handling i menyen er ikke synlig før menyen er åpnet. Hjelperen åpner menyen som holder
// handlingen — og gjør ingenting hvis handlingen står rett i raden. Bruk den før klikk/synlighets-
// påstander på livssyklus-handlingene (Publiser/Avpubliser, Arkiver, Slett).
export async function revealRowAction(_page: Page, action: import("@playwright/test").Locator) {
  // Lista tegnes etter at API-svaret er inne — vent til handlingen finnes i DOM-en før menyen letes opp,
  // ellers er tellingen 0 og hjelperen gjør ingenting.
  await action.first().waitFor({ state: "attached" });
  // ⚠️ Ikke `page.locator("details.row-more", { has: action })`: `has` evaluerer den indre lokatoren
  // RELATIVT til <details>, så en radrelativ lokator («#tabell tr … [data-action]») treffer aldri,
  // tellingen blir 0 og hjelperen gjør stille ingenting. Forfedre-oppslaget fra selve handlingen
  // virker uansett hvordan lokatoren er bygd.
  const menu = action.first().locator("xpath=ancestor::details[contains(@class, 'row-more')]");
  if ((await menu.count()) > 0 && !(await menu.first().evaluate((el) => (el as HTMLDetailsElement).open))) {
    await menu.first().locator("summary").click();
  }
  return action;
}
