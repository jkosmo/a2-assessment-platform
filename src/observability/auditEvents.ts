type AdditionalMetadata = Record<string, unknown>;
type EventMetadata<T extends AdditionalMetadata> = T & AdditionalMetadata;
type NestedValue<T> = T extends string ? T : { [K in keyof T]: NestedValue<T[K]> }[keyof T];

export const auditEntityTypes = {
  agentAuthoringToken: "agent_authoring_token",
  // #1000: en LESING av et revisjonsspor. ⚠️ Egen type med vilje — ikke «submission». Den
  // denormaliserte `submissionId`-kolonnen fylles bare når typen ER «submission» eller metadataen
  // bærer nøkkelen `submissionId`, så en tilgangshendelse med `subjectSubmissionId` havner IKKE i
  // deltakerens eget spor. Da slipper vi både støy og lesinger-av-lesinger.
  submissionAuditAccess: "submission_audit_access",
  appeal: "appeal",
  assessmentDecision: "assessment_decision",
  assessmentJob: "assessment_job",
  calibrationWorkspace: "calibration_workspace",
  certificationStatus: "certification_status",
  course: "course",
  courseSection: "course_section",
  // 2.102.0: tema i «Mine kurs».
  courseTheme: "course_theme",
  class: "class",
  discussionThread: "discussion_thread",
  discussionReply: "discussion_reply",
  llmEvaluation: "llm_evaluation",
  manualReview: "manual_review",
  mcqAttempt: "mcq_attempt",
  module: "module",
  moduleVersion: "module_version",
  orgSync: "org_sync",
  promptTemplateVersion: "prompt_template_version",
  submission: "submission",
  user: "user",
  contentOwner: "content_owner",
  audit: "audit",
  // #1152 4c: nødstoppen for slettejobben er en rad i PlatformConfig.
  platformConfig: "platform_config",
} as const;

export type AuditEntityType = NestedValue<typeof auditEntityTypes>;

export const auditActions = {
  adminContent: {
    moduleCreated: "module_created",
    moduleTitleUpdated: "module_title_updated",
    moduleDeleted: "module_deleted",
    moduleUnpublished: "module_unpublished",
    moduleArchived: "module_archived",
    moduleRestored: "module_restored",
    benchmarkExampleVersionCreated: "benchmark_example_version_created",
    moduleVersionPublished: "module_version_published",
    // #997: forfatteren merket versjonen som en revisjon — tidligere beståtte er satt til
    // SUPERSEDED og varslet. Egen hendelse, ikke et felt på publiseringen: dette er en
    // livssyklusovergang for ANDRE rader enn den som ble publisert (samme resonnement som #1003).
    modulePassesSuperseded: "module_passes_superseded",
    // #896 S5: restoring an earlier draft. Recorded because the new version's content did not come
    // from an author editing — knowing which version it was copied from is the only way to read
    // the history correctly afterwards.
    moduleVersionRestored: "module_version_restored",
    // #1179: «Forkast utkast».
    moduleDraftDiscarded: "module_draft_discarded",
    // #1062: spørsmål lagt til banken (ny MCQSetVersion + ny modulversjon, ikke publisert).
    mcqQuestionsAppended: "mcq_questions_appended",
    calibrationThresholdsPublished: "calibration_thresholds_published",
    moduleExported: "module_exported",
    moduleImported: "module_imported",
    courseExported: "course_exported",
    courseImported: "course_imported",
    // #916: a section can now travel on its own, so its import is its own auditable event —
    // `section_created` alone would not say the content came from a package.
    sectionImported: "section_imported",
  },
  appeal: {
    created: "appeal_created",
    claimed: "appeal_claimed",
    adminTakeover: "appeal_admin_takeover",
    resolutionDecisionCreated: "appeal_resolution_decision_created",
    resolved: "appeal_resolved",
    superseded: "appeal_superseded",
  },
  assessment: {
    decisionCreated: "decision_created",
    llmEvaluationCreated: "llm_evaluation_created",
    assessmentJobEnqueued: "assessment_job_enqueued",
    // #1202: en administrator startet en feilet vurdering på nytt. Egen hendelse, fordi `assessment_job_enqueued` er drift og
    // slettes etter sju dager (auditRetentionService.ts); denne står, så sporet viser hvem som gjorde det.
    failedAssessmentRetried: "failed_assessment_retried",
    assessmentJobCompleted: "assessment_job_completed",
    assessmentJobFailed: "assessment_job_failed",
    assessmentJobRetryScheduled: "assessment_job_retry_scheduled",
    assessmentJobStaleLockFailed: "assessment_job_stale_lock_failed",
    assessmentJobStaleLockReset: "assessment_job_stale_lock_reset",
    secondaryAssessmentTriggered: "secondary_assessment_triggered",
    secondaryAssessmentCompleted: "secondary_assessment_completed",
    sensitiveDataPreprocessed: "sensitive_data_preprocessed",
    mcqSubmitted: "mcq_submitted",
  },
  calibration: {
    workspaceSessionStarted: "calibration_workspace_session_started",
  },
  // AA-3 (#651): utstedelse/revokering av kortlivede agent-authoring-tokens.
  agentAuthoring: {
    tokenIssued: "agent_authoring_token_issued",
    tokenRevoked: "agent_authoring_token_revoked",
  },
  contentOwner: {
    added: "content_owner_added",
    removed: "content_owner_removed",
  },
  course: {
    created: "course_created",
    // #1169 skive 4b: «Dupliser kurs» — et nytt kurs med de samme modulene og seksjonene. Opprettelsen og elementene spores som
    // `created` og `itemsUpdated` (i samme transaksjon); denne sier hvilket kurs det er en kopi av.
    duplicated: "course_duplicated",
    // #805: course metadata edits (title/description/level/policy/discussions) had no audit trail.
    updated: "course_updated",
    // AA-5 (#653): item-sekvensen er en write i agent-orkestreringen og må være sporbar.
    itemsUpdated: "course_items_updated",
    published: "course_published",
    unpublished: "course_unpublished",
    archived: "course_archived",
    restored: "course_restored",
    // #705: plain single-course delete (distinct from archive and from cascadeDeleted).
    deleted: "course_deleted",
    // #762: destruktiv opprydding — slett kurs + dets eksklusivt-eide moduler/seksjoner.
    cascadeDeleted: "course_cascade_deleted",
    completionIssued: "course_completion_issued",
    // #1145: administrator registrerte et kurs tatt utenfor plattformen som fullført.
    completionRegisteredExternal: "course_completion_registered_external",
    // #934 skive 3: kursets versjon økte (mindre eller hoved), med fra/til og hva forfatteren ba om.
    versionChanged: "course_version_changed",
    // #1201: en hovedversjon av kurset ble angret innen fristen, og gjort om til en mindre versjon.
    majorVersionUndone: "course_major_version_undone",
    // #1140 etappe 2: utkastet til et publisert kurs ble lagret, forkastet eller publisert. Det publiseringen skrev til
    // kurset, spores i tillegg som `updated` (og `itemsUpdated`, `versionChanged`), i samme transaksjon.
    draftSaved: "course_draft_saved",
    draftDiscarded: "course_draft_discarded",
    draftPublished: "course_draft_published",
    // #497: automatiske frist-påminnelser (frist nærmer seg / forfalt) fra bakgrunnsjobben.
    reminderSent: "course_reminder_sent",
    reminderFailed: "course_reminder_failed",
  },
  // 2.102.0: tema lages, endres og slettes av administrator.
  courseTheme: {
    created: "course_theme_created",
    updated: "course_theme_updated",
    deleted: "course_theme_deleted",
  },
  section: {
    created: "section_created",
    published: "section_published",
    // #1179: «Forkast utkast».
    draftDiscarded: "section_draft_discarded",
    unpublished: "section_unpublished",
    archived: "section_archived",
    restored: "section_restored",
    // #961: sletting av seksjon var den ENE livssyklushandlingen uten spor — modul- og kurssletting
    // har alltid hatt sitt. En `CourseCompletion.sectionSnapshotJson` kan peke på en seksjons-id som
    // ikke finnes noe sted lenger; uten dette sporet kan et utstedt bevis ikke begrunnes i ettertid.
    deleted: "section_deleted",
  },
  enrollment: {
    assigned: "course_enrollment_assigned",
    // #805: a summary of a bulk assignment so the compliance record stays coherent even if the per-user
    // loop only partially succeeds (records requested vs actually-assigned counts).
    bulkAssigned: "course_enrollment_bulk_assigned",
    revoked: "course_enrollment_revoked",
    selfEnrolled: "course_self_enrolled",
  },
  class: {
    created: "class_created",
    archived: "class_archived",
    restored: "class_restored",
    deleted: "class_deleted",
    updated: "class_updated",
    memberAdded: "class_member_added",
    memberRemoved: "class_member_removed",
    courseAssigned: "class_course_assigned",
    courseUnassigned: "class_course_unassigned",
  },
  certification: {
    // #989: begrepet «resertifisering» er fjernet fra koden, men disse handlingsnavnene er
    // PERSISTERTE verdier på eksisterende AuditEvent-rader. De beholdes uendret:
    //  - `recertification_status_upserted` skrives fortsatt (nå uten utløpsfelter i metadata) og
    //    står i retensjonsfilteret (`auditRetentionService`).
    //  - de to påminnelses-handlingene skrives ALDRI mer, men gamle rader finnes, og
    //    `auditPiiScrub` trenger navnene for å kunne vaske e-post ut av dem (#843/#806).
    recertificationStatusUpserted: "recertification_status_upserted",
    recertificationReminderSent: "recertification_reminder_sent",
    recertificationReminderFailed: "recertification_reminder_failed",
    participantNotificationSent: "participant_notification_sent",
    participantNotificationFailed: "participant_notification_failed",
  },
  discussion: {
    threadCreated: "discussion_thread_created",
    threadEdited: "discussion_thread_edited",
    threadDeleted: "discussion_thread_deleted",
    threadModerated: "discussion_thread_moderated",
    answerAccepted: "discussion_answer_accepted",
    replyCreated: "discussion_reply_created",
    replyEdited: "discussion_reply_edited",
    replyDeleted: "discussion_reply_deleted",
  },
  manualReview: {
    opened: "manual_review_opened",
    claimed: "manual_review_claimed",
    adminTakeover: "manual_review_admin_takeover",
    overrideDecisionCreated: "manual_override_decision_created",
    resolved: "manual_review_resolved",
    superseded: "review_superseded",
    // #1218: saken ble lukket fordi anken på samme innlevering ble avgjort. Ikke `review_superseded`, som er et nytt forsøk.
    closedByAppeal: "manual_review_closed_by_appeal",
  },
  // #1152 4c: slettejobben for arkivert innhold (content/archivedRetentionJob.ts). Slettingene selv skrives som `course_deleted`,
  // `module_deleted` og `section_deleted` med `source: "retention"`. «Beholdes» skrives én gang per element etter siste arkivering.
  retention: {
    kept: "retention_kept",
    purgeToggled: "archived_content_purge_toggled",
  },
  orgSync: {
    recordFailed: "org_sync_record_failed",
    completed: "org_sync_completed",
    // #1202: en administrator startet synkroniseringen for hånd (fil eller Entra). `org_sync_completed` er drift og slettes etter
    // sju dager; denne står. Den automatiske synkroniseringen logger den ikke.
    startedByAdmin: "org_sync_started_by_admin",
  },
  audit: {
    // #843/#806: records a historical PII scrub of audit metadata. No PII itself.
    metadataScrubbed: "audit_metadata_scrubbed",
    // #1000: noen leste et revisjonsspor. Sporet inneholder navn og e-post til både kandidaten og
    // alle som har behandlet saken — altså personopplysninger. At det leses skal kunne etterprøves.
    submissionTrailRead: "submission_audit_trail_read",
  },
  submission: {
    created: "submission_created",
    retakeSupersedeCompleted: "retake_supersede_completed",
  },
  user: {
    pseudonymized: "user_pseudonymized",
  },
} as const;

export type AuditAction = NestedValue<typeof auditActions>;

export type AuditMetadataByAction = {
  [auditActions.adminContent.moduleCreated]: EventMetadata<{
    moduleId: string;
  }>;
  [auditActions.adminContent.moduleTitleUpdated]: EventMetadata<{
    moduleId: string;
    title: string;
  }>;
  [auditActions.adminContent.moduleDeleted]: EventMetadata<{
    moduleId: string;
  }>;
  [auditActions.adminContent.moduleUnpublished]: EventMetadata<{
    moduleId: string;
    previousActiveVersionId: string;
  }>;
  [auditActions.adminContent.moduleArchived]: EventMetadata<{
    moduleId: string;
  }>;
  [auditActions.adminContent.moduleRestored]: EventMetadata<{
    moduleId: string;
  }>;
  [auditActions.adminContent.benchmarkExampleVersionCreated]: EventMetadata<{
    moduleId: string;
    promptTemplateVersionId: string;
  }>;
  [auditActions.adminContent.moduleVersionPublished]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
    // #934 skive 5a-2: versjonsnummeret. Eldre rader har det ikke.
    versionMajor?: number | null;
    versionMinor?: number | null;
  }>;
  [auditActions.adminContent.modulePassesSuperseded]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
    supersededCount: number;
    notifiedCount: number;
  }>;
  [auditActions.adminContent.moduleVersionRestored]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
    sourceModuleVersionId: string;
    sourceVersionNo: number;
  }>;
  [auditActions.adminContent.moduleDraftDiscarded]: EventMetadata<{
    moduleId: string;
    discardedVersionNos: number[];
    keptVersionNo: number;
  }>;
  [auditActions.adminContent.mcqQuestionsAppended]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
    mcqSetVersionId: string;
    existingCount: number;
    addedCount: number;
  }>;
  [auditActions.adminContent.calibrationThresholdsPublished]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
  }>;
  [auditActions.adminContent.moduleExported]: EventMetadata<{
    moduleId: string;
    exportedAt: string;
  }>;
  [auditActions.adminContent.moduleImported]: EventMetadata<{
    moduleId: string;
    moduleVersionId: string;
    mode: "createNew" | "replaceExisting" | "updateExisting";
    sourcePublishedAt: string | null;
    sourcePublishedBy: string | null;
    sourceVersionNo: number | null;
  }>;
  [auditActions.adminContent.courseExported]: EventMetadata<{
    courseId: string;
    exportedAt: string;
    moduleCount: number;
  }>;
  [auditActions.adminContent.courseImported]: EventMetadata<{
    courseId: string;
    mode: "createNew" | "replaceExisting" | "updateExisting";
    moduleCount: number;
    sourcePublishedAt: string | null;
  }>;
  [auditActions.adminContent.sectionImported]: EventMetadata<{
    sectionId: string;
    sectionVersionId: string;
    mode: "createNew" | "replaceExisting" | "updateExisting";
    assetCount: number;
    // Opaque source-environment attribution, display only — never matched against local users.
    sourcePublishedAt: string | null;
    sourceVersionNo: number | null;
  }>;
  [auditActions.appeal.created]: EventMetadata<{
    submissionId: string;
    appealStatus: string;
  }>;
  [auditActions.appeal.claimed]: EventMetadata<{
    submissionId: string;
    appealStatus: string;
    claimedAt?: string | null;
  }>;
  [auditActions.appeal.adminTakeover]: EventMetadata<{
    submissionId: string;
    previousHandlerId: string;
    newHandlerId: string;
  }>;
  [auditActions.appeal.resolutionDecisionCreated]: EventMetadata<{
    submissionId: string;
    appealId: string;
    parentDecisionId: string;
    passFailTotal: boolean;
  }>;
  [auditActions.appeal.resolved]: EventMetadata<{
    submissionId: string;
    resolutionDecisionId: string;
    appealStatus: string;
  }>;
  [auditActions.appeal.superseded]: EventMetadata<{
    newSubmissionId: string;
    supersededAt: string;
  }>;
  [auditActions.assessment.decisionCreated]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.llmEvaluationCreated]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.assessmentJobEnqueued]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.failedAssessmentRetried]: EventMetadata<{
    submissionId: string;
    jobId: string;
  }>;
  [auditActions.assessment.assessmentJobCompleted]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.assessmentJobFailed]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.assessmentJobRetryScheduled]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.assessmentJobStaleLockFailed]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.assessmentJobStaleLockReset]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.assessment.secondaryAssessmentTriggered]: EventMetadata<{
    submissionId: string;
    reasons: unknown[];
  }>;
  [auditActions.assessment.secondaryAssessmentCompleted]: EventMetadata<{
    submissionId: string;
    hasDisagreement: boolean;
  }>;
  [auditActions.assessment.sensitiveDataPreprocessed]: EventMetadata<{
    moduleId: string;
    maskingEnabled: boolean;
    maskingApplied: boolean;
  }>;
  [auditActions.assessment.mcqSubmitted]: EventMetadata<{
    submissionId: string;
  }>;
  [auditActions.calibration.workspaceSessionStarted]: EventMetadata<{
    moduleId: string;
  }>;
  [auditActions.certification.recertificationStatusUpserted]: EventMetadata<{
    userId: string;
    moduleId: string;
    decisionId: string;
  }>;
  // #989: HISTORISK. Ingenting skriver disse to lenger — formen står igjen fordi gamle rader har den,
  // og fordi PII-vasken (`auditPiiScrub`) fortsatt må kunne lese og rydde dem.
  // #806 (GDPR): recipient PII (email/name) must NOT be persisted in indefinitely-retained audit
  // metadata — store userId only and resolve details at read time. Other fields (moduleId, channel,
  // reminderDaysBefore, asOfDate, expiryDate, delivered, failureReason) are also recorded by the writer.
  [auditActions.certification.recertificationReminderSent]: EventMetadata<{
    certificationId: string;
    userId: string;
  }>;
  [auditActions.certification.recertificationReminderFailed]: EventMetadata<{
    certificationId: string;
    userId: string;
  }>;
  [auditActions.certification.participantNotificationSent]: EventMetadata<{
    channel: string;
  }>;
  [auditActions.certification.participantNotificationFailed]: EventMetadata<{
    channel: string;
  }>;
  [auditActions.agentAuthoring.tokenIssued]: EventMetadata<{ tokenId: string; expiresAt: string }>;
  [auditActions.agentAuthoring.tokenRevoked]: EventMetadata<{ tokenId: string }>;
  [auditActions.course.created]: EventMetadata<{ courseId: string }>;
  [auditActions.course.duplicated]: EventMetadata<{ courseId: string; sourceCourseId: string; itemCount: number }>;
  [auditActions.course.updated]: EventMetadata<{ courseId: string; changedFields: string[] }>;
  [auditActions.course.itemsUpdated]: EventMetadata<{ courseId: string; itemCount: number }>;
  [auditActions.course.draftSaved]: EventMetadata<{ courseId: string; draftId: string; revision: number; created: boolean }>;
  [auditActions.course.draftDiscarded]: EventMetadata<{ courseId: string; draftId: string; revision: number }>;
  [auditActions.course.draftPublished]: EventMetadata<{ courseId: string; draftId: string; revision: number }>;
  [auditActions.course.published]: EventMetadata<{ courseId: string }>;
  [auditActions.course.unpublished]: EventMetadata<{ courseId: string }>;
  [auditActions.course.archived]: EventMetadata<{ courseId: string }>;
  [auditActions.course.restored]: EventMetadata<{ courseId: string }>;
  // #1152 4c: navnet og arkiveringen følger med; `source: "retention"` når slettejobben slettet.
  [auditActions.course.deleted]: EventMetadata<{ courseId: string; title?: string | null; archivedAt?: string; source?: string }>;
  [auditActions.courseTheme.created]: EventMetadata<{ themeId: string }>;
  [auditActions.courseTheme.updated]: EventMetadata<{ themeId: string }>;
  [auditActions.courseTheme.deleted]: EventMetadata<{ themeId: string; detachedCourseCount: number }>;
  [auditActions.course.cascadeDeleted]: EventMetadata<{
    courseId: string;
    deletedModuleIds: string[];
    deletedSectionIds: string[];
    sparedModuleIds: string[];
    sparedSectionIds: string[];
  }>;
  // #961 (bonus): kontrakten lovet `{ sectionId, draft }`, men skriveren (sectionCommands.ts:141)
  // har siden #916 også lagt ved `heldBackByTranslationGate` — den skiller «forfatteren ba om
  // utkast» fra «språkporten holdt den tilbake». Kontrakten sier nå det koden faktisk gjør.
  [auditActions.section.created]: EventMetadata<{
    sectionId: string;
    draft: boolean;
    heldBackByTranslationGate: boolean;
  }>;
  [auditActions.section.published]: EventMetadata<{ sectionId: string }>;
  [auditActions.section.draftDiscarded]: EventMetadata<{ sectionId: string; discardedVersionNos: number[]; keptVersionNo: number }>;
  [auditActions.section.unpublished]: EventMetadata<{ sectionId: string }>;
  [auditActions.section.archived]: EventMetadata<{ sectionId: string }>;
  [auditActions.section.restored]: EventMetadata<{ sectionId: string }>;
  // #961: `title` er med fordi raden er det eneste som er igjen etter slettingen — en id alene lar
  // ingen kjenne igjen hva som forsvant. Tittelen er forfatterinnhold, ikke deltaker-PII.
  [auditActions.section.deleted]: EventMetadata<{ sectionId: string; title: string }>;
  [auditActions.course.completionIssued]: EventMetadata<{
    userId: string;
    courseId: string;
    certificateId: string;
    // #1145: satt når et registrert bevis (tatt utenfor plattformen) ble et vanlig; samme `certificateId` har da to hendelser.
    upgradedFrom?: "external";
  }>;
  [auditActions.course.completionRegisteredExternal]: EventMetadata<{
    userId: string;
    courseId: string;
    certificateId: string;
    versionMajor: number;
    reference: string;
  }>;
  [auditActions.course.versionChanged]: EventMetadata<{
    courseId: string;
    kind: "major" | "minor";
    requested: "major" | "minor";
    from: string;
    to: string;
  }>;
  [auditActions.course.majorVersionUndone]: EventMetadata<{
    courseId: string;
    from: string;
    to: string;
    emailsStopped: number;
    certificatesDeleted: number;
    certificatesMoved: number;
    loweredModuleIds: string[];
    loweredSectionIds: string[];
    deletedCertificates: Array<{ userId: string; certificateId: string | null }>;
    movedCertificates: Array<{ userId: string; certificateId: string | null }>;
  }>;
  // #497: frist-påminnelse sendt/feilet. `daysBefore` er kun satt for kind="due_soon".
  [auditActions.course.reminderSent]: EventMetadata<{
    courseId: string;
    userId: string;
    kind: "due_soon" | "overdue";
    daysBefore?: number;
    asOfDate: string;
    dueAt: string;
    channel: string;
    delivered: boolean;
    failureReason?: string | null;
  }>;
  [auditActions.course.reminderFailed]: EventMetadata<{
    courseId: string;
    userId: string;
    kind: "due_soon" | "overdue";
    daysBefore?: number;
    asOfDate: string;
    dueAt: string;
    channel: string;
    delivered: boolean;
    failureReason?: string | null;
  }>;
  [auditActions.enrollment.assigned]: EventMetadata<{
    userId: string;
    courseId: string;
    source: string;
  }>;
  [auditActions.enrollment.bulkAssigned]: EventMetadata<{
    courseId: string;
    source: string;
    requestedCount: number;
    assignedCount: number;
  }>;
  [auditActions.enrollment.revoked]: EventMetadata<{ userId: string; courseId: string }>;
  [auditActions.enrollment.selfEnrolled]: EventMetadata<{ userId: string; courseId: string }>;
  [auditActions.class.created]: EventMetadata<{ classId: string; name: string }>;
  [auditActions.class.archived]: EventMetadata<{ classId: string }>;
  [auditActions.class.restored]: EventMetadata<{ classId: string }>;
  [auditActions.class.deleted]: EventMetadata<{ classId: string; name: string }>;
  [auditActions.class.updated]: EventMetadata<{ classId: string; fields: string[] }>;
  [auditActions.class.memberAdded]: EventMetadata<{ classId: string; userId: string }>;
  [auditActions.class.memberRemoved]: EventMetadata<{ classId: string; userId: string }>;
  [auditActions.class.courseAssigned]: EventMetadata<{ classId: string; courseId: string }>;
  [auditActions.class.courseUnassigned]: EventMetadata<{ classId: string; courseId: string }>;
  [auditActions.discussion.threadCreated]: EventMetadata<{
    courseId: string;
    courseItemId: string | null;
    kind: string;
  }>;
  [auditActions.discussion.threadEdited]: EventMetadata<{ courseId: string; threadId: string }>;
  [auditActions.discussion.threadDeleted]: EventMetadata<{ courseId: string; threadId: string }>;
  [auditActions.discussion.threadModerated]: EventMetadata<{
    courseId: string;
    threadId: string;
    change: string;
  }>;
  [auditActions.discussion.answerAccepted]: EventMetadata<{
    courseId: string;
    threadId: string;
    replyId: string;
  }>;
  [auditActions.discussion.replyCreated]: EventMetadata<{ courseId: string; threadId: string }>;
  [auditActions.discussion.replyEdited]: EventMetadata<{ courseId: string; threadId: string }>;
  [auditActions.discussion.replyDeleted]: EventMetadata<{ courseId: string; threadId: string }>;
  [auditActions.manualReview.opened]: EventMetadata<{
    submissionId: string;
    decisionId: string;
  }>;
  [auditActions.manualReview.claimed]: EventMetadata<{
    submissionId: string;
    reviewStatus: string;
  }>;
  [auditActions.manualReview.adminTakeover]: EventMetadata<{
    submissionId: string;
    previousReviewerId: string;
    newReviewerId: string;
  }>;
  [auditActions.manualReview.overrideDecisionCreated]: EventMetadata<{
    submissionId: string;
    reviewId: string;
    parentDecisionId: string;
    passFailTotal: boolean;
  }>;
  [auditActions.manualReview.resolved]: EventMetadata<{
    submissionId: string;
    overrideDecisionId: string;
    overrideDecision: string | null;
  }>;
  [auditActions.manualReview.superseded]: EventMetadata<{
    newSubmissionId: string;
    supersededAt: string;
  }>;
  [auditActions.manualReview.closedByAppeal]: EventMetadata<{
    submissionId: string;
    appealId: string;
    previousStatus: string;
    /** Vurdereren som hadde tatt saken, eller `null`. */
    reviewerId: string | null;
  }>;
  // #1000: hvem leste hvilket spor, med hvilken rolle — og om noe FORHOLD i datamodellen faktisk
  // knyttet dem til innleveringen.
  //
  // ⚠️ Det siste er hele poenget. Fem roller kan lese alt, men to av dem er begrunnet med et
  // forhold («mine kandidater», «mine mentees») som datamodellen ikke har. Uten å måle hvor ofte
  // lesingen faktisk skjer UTEN et forhold, blir enhver innstramming en gjetning.
  [auditActions.audit.submissionTrailRead]: EventMetadata<{
    /** ⚠️ IKKE `submissionId` — den nøkkelen ville lagt hendelsen inn i deltakerens eget spor. */
    subjectSubmissionId: string;
    readerRoles: string[];
    /** Leseren er kandidaten selv. */
    isOwnSubmission: boolean;
    /** En ManualReview på denne innleveringen er tildelt leseren. */
    isAssignedReviewer: boolean;
    /** En Appeal på denne innleveringen er behandlet av leseren. */
    isAssignedAppealHandler: boolean;
    /** Leseren eier innholdet i modulen innleveringen gjelder. */
    ownsModuleContent: boolean;
    /** Sant når INGEN av forholdene over gjaldt — lesingen hvilte da bare på rollen. */
    roleOnly: boolean;
  }>;
  [auditActions.audit.metadataScrubbed]: EventMetadata<{
    scrubbedCount: number;
    actions: string[];
    fields: string[];
  }>;
  [auditActions.orgSync.recordFailed]: EventMetadata<{
    source: string;
    externalId: string;
  }>;
  // #1152 4c: slettejobben. `code` er vaktens kode (som i lista over arkiverte); `archivedAt` er arkiveringen hendelsen gjelder.
  [auditActions.retention.kept]: EventMetadata<{ kind: "COURSE" | "MODULE" | "SECTION"; code: string; archivedAt: string; source: "retention" }>;
  [auditActions.retention.purgeToggled]: EventMetadata<{ enabled: boolean }>;
  // Bare ID-er og tall: ingen navn eller e-postadresser (#806, #1114).
  [auditActions.orgSync.startedByAdmin]: EventMetadata<{
    kind: "delta" | "entra";
    userCount?: number;
  }>;
  [auditActions.orgSync.completed]: EventMetadata<{
    createdCount: number;
    updatedCount: number;
    skippedConflictCount: number;
    skippedAnonymizedCount: number;
    failedCount: number;
  }>;
  [auditActions.submission.created]: EventMetadata<{
    submissionId: string;
    moduleId: string;
    moduleVersionId: string;
  }>;
  [auditActions.submission.retakeSupersedeCompleted]: EventMetadata<{
    supersededReviewCount: number;
    supersededAppealCount: number;
  }>;
  [auditActions.user.pseudonymized]: EventMetadata<{
    trigger: string;
    cancelledJobCount: number;
    pseudonymizedAt: string;
  }>;
  [auditActions.contentOwner.added]: EventMetadata<{
    contentType: string;
    contentId: string;
    ownerUserId: string;
  }>;
  [auditActions.contentOwner.removed]: EventMetadata<{
    contentType: string;
    contentId: string;
    ownerUserId: string;
  }>;
};

export type AuditEventInput<TAction extends AuditAction = AuditAction> = {
  entityType: AuditEntityType;
  entityId: string;
  action: TAction;
  actorId?: string;
  metadata?: AuditMetadataByAction[TAction];
};

// AA-5 (#653): agent-orchestrated writes carry a trace (source + clientRef +
// agentRunId) in the audit metadata so partial success is reconstructable —
// query audit events by agentRunId to see exactly what a run created.
// #1140 etappe 4c: `tokenId` er agent-tokenet forespørselen kom med (`request.context.agentToken`). Det er noe tjeneren har
// sett, ikke noe kalleren oppgir, og føres som `agentTokenId`. Bare kursimporten sender det foreløpig.
export type AgentAuthoringContext = { clientRef?: string; agentRunId?: string; tokenId?: string };

// #1033: opprinnelsen en importert pakke SELV oppgir (`envelope.provenance`). Gir samme
// `source: "agent_authoring"` som API-veien, så én spørring finner agent-produsert innhold uansett
// vei — pluss `provenanceClaimed: true`, fordi dette er filas påstand og ikke et token vi har sett.
// Legges FØR `agentAuthoringAuditMetadata` i metadata, så et ekte agent-token vinner om begge finnes.
export function envelopeProvenanceAuditMetadata(provenance?: { producer: string; tool?: string; toolVersion?: string; agentRunId?: string } | null) {
  if (!provenance || provenance.producer !== "agent_authoring") return {};
  return {
    source: "agent_authoring" as const,
    provenanceClaimed: true,
    ...(provenance.tool ? { provenanceTool: provenance.tool } : {}),
    ...(provenance.toolVersion ? { provenanceToolVersion: provenance.toolVersion } : {}),
    ...(provenance.agentRunId ? { agentRunId: provenance.agentRunId } : {}),
  };
}

export function agentAuthoringAuditMetadata(agent?: AgentAuthoringContext) {
  if (!agent || (!agent.clientRef && !agent.agentRunId && !agent.tokenId)) return {};
  return {
    source: "agent_authoring" as const,
    ...(agent.tokenId ? { agentTokenId: agent.tokenId } : {}),
    ...(agent.clientRef ? { clientRef: agent.clientRef } : {}),
    ...(agent.agentRunId ? { agentRunId: agent.agentRunId } : {}),
  };
}
