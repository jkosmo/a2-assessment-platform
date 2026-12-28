import type { AppRole as AppRoleType } from "@prisma/client";
import { AppRole } from "../../db/prismaRuntime.js";
import { prisma } from "../../db/prisma.js";
import { hasAnyRole, DISCUSSION_MODERATORS } from "../../auth/roleSets.js";
import { runInTransaction, type DbTransactionClient } from "../../db/transaction.js";
import { ForbiddenError, NotFoundError } from "../../errors/AppError.js";
import { recordAuditEvent } from "../../services/auditService.js";
import { auditActions, auditEntityTypes } from "../../observability/auditEvents.js";
import {
  getClassAssignedCourseDueDates,
  getUserClassIds,
  filterVisibleCourseIds,
} from "../course/index.js";
import { listContentOwnerUserIds } from "../content/contentOwnershipService.js";
import {
  toThreadDetailDto,
  toThreadSummaryDto,
  type DiscussionThreadDetailDto,
  type DiscussionThreadSummaryDto,
  type ViewerContext,
} from "./discussionReadModels.js";
import { notifyNewQuestion, notifyNewReply } from "./discussionNotificationService.js";

/**
 * Diskusjon / Q&A — forretningslogikk (#495/T-QA-2).
 *
 * Authz-prinsipper (doc/DISCUSSIONS_DESIGN.md):
 *  - Les/skriv krever publisert-kurs-tilgang (samme synlighet som /api/courses: OPEN for alle,
 *    RESTRICTED for enrolled/klasse-tildelt). SMO/ADMIN og kursets eiere har alltid tilgang (#1216).
 *  - Moderering (pin/lås/slett andres) krever SMO/ADMIN. Akseptert svar: spørrer eller moderator.
 *  - Skriving blokkeres hvis diskusjon er avskrudd på scope, eller tråden er LOCKED.
 *  - Soft-delete, aldri hard-delete.
 */

export type AccessContext = {
  userId: string;
  roles: AppRoleType[];
  groupIds?: string[];
};

// #962: settet bor nå i `src/auth/roleSets.ts`. Uendret innhold.
function isModerator(roles: AppRoleType[]): boolean {
  return hasAnyRole(roles, DISCUSSION_MODERATORS);
}

function viewerOf(access: AccessContext): ViewerContext {
  return { userId: access.userId, canModerate: isModerator(access.roles) };
}

const authorSelect = { select: { id: true, name: true, isAnonymized: true } } as const;

const threadSummarySelect = {
  id: true,
  courseId: true,
  courseItemId: true,
  kind: true,
  status: true,
  title: true,
  pinnedAt: true,
  acceptedReplyId: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
  author: authorSelect,
  _count: { select: { replies: { where: { deletedAt: null } } } },
} as const;

// #802: bound reads so a thread with many replies / a board with many threads can't load an unbounded
// set into memory. These are safety caps (well above any realistic thread); UX-visible cursor pagination
// can layer on later if a board grows past them.
export const DISCUSSION_MAX_THREADS = 500;
export const DISCUSSION_MAX_REPLIES = 500;

const threadDetailSelect = {
  ...threadSummarySelect,
  authorId: true,
  bodyMarkdown: true,
  replies: {
    orderBy: { createdAt: "asc" },
    take: DISCUSSION_MAX_REPLIES,
    select: {
      id: true,
      authorId: true,
      bodyMarkdown: true,
      deletedAt: true,
      createdAt: true,
      updatedAt: true,
      author: authorSelect,
    },
  },
  // #802: no longer selects every subscriber — isSubscribed is an existence check on the viewer's own row.
} as const;

/**
 * Verifiserer at brukeren har tilgang til kurset (publisert + synlig), og returnerer kursets
 * id, tittel + discussionsEnabled. Kaster 404 (ikke 403) for utilgjengelige kurs så eksistens ikke lekkes.
 *
 * #1216: kursets eiere slipper også inn, uten å være tildelt kurset. De får e-post om nye spørsmål, og hvem som helst kan
 * legges til som eier, også uten rollen fagansvarlig. Tilgangen gjelder bare diskusjonen: kurset selv
 * (`findCourseForParticipant`) krever fortsatt tildeling, og moderering krever fortsatt SMO/ADMIN.
 */
async function loadAccessibleCourse(
  courseId: string,
  access: AccessContext,
): Promise<{ id: string; title: string; discussionsEnabled: boolean }> {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: {
      id: true,
      title: true,
      publishedAt: true,
      archivedAt: true,
      discussionsEnabled: true,
      enrollmentPolicy: true,
    },
  });
  if (!course || !course.publishedAt || course.archivedAt) {
    throw new NotFoundError("Course", "course_not_found", "Course not found.");
  }
  if (!isModerator(access.roles)) {
    const classIds = await getUserClassIds({
      userId: access.userId,
      roles: access.roles,
      groupIds: access.groupIds,
    });
    const classCourseDue = await getClassAssignedCourseDueDates(classIds, access.userId);
    const visible = await filterVisibleCourseIds(
      access.userId,
      [{ id: course.id, enrollmentPolicy: course.enrollmentPolicy }],
      new Set(classCourseDue.keys()),
    );
    if (!visible.has(course.id) && !(await listContentOwnerUserIds("COURSE", course.id)).includes(access.userId)) {
      throw new NotFoundError("Course", "course_not_found", "Course not found.");
    }
  }
  return { id: course.id, title: course.title, discussionsEnabled: course.discussionsEnabled };
}

/** Prisma P2003 (brudd på fremmednøkkel) for trådens kobling til elementet: elementet finnes ikke lenger. */
function isMissingCourseItem(error: unknown): boolean {
  const known = error as { code?: unknown; meta?: { field_name?: unknown; constraint?: unknown } } | null;
  if (!known || known.code !== "P2003") return false;
  const where = `${String(known.meta?.field_name ?? "")} ${String(known.meta?.constraint ?? "")}`;
  return where.includes("courseItemId");
}

/**
 * Håndhever scope-toggle for SKRIVING: kurs-master må være på, og hvis tråden/innlegget hører til
 * et CourseItem må item-toggle også være på. Validerer samtidig at item tilhører kurset.
 */
async function assertScopeWritable(
  course: { id: string; discussionsEnabled: boolean },
  courseItemId: string | null,
): Promise<void> {
  if (!course.discussionsEnabled) {
    throw new ForbiddenError("Discussions are disabled for this course.", "discussions_disabled");
  }
  if (courseItemId) {
    const item = await prisma.courseItem.findFirst({
      where: { id: courseItemId, courseId: course.id },
      select: { id: true, discussionsEnabled: true },
    });
    if (!item) {
      throw new NotFoundError("CourseItem", "course_item_not_found", "Course item not found in this course.");
    }
    if (!item.discussionsEnabled) {
      throw new ForbiddenError(
        "Discussions are disabled for this course item.",
        "discussions_disabled",
      );
    }
  }
}

// #802: resolve the thread-detail DTO, computing isSubscribed via a targeted existence check on the
// viewer's own subscription row rather than loading every subscriber. Used by every detail-returning path.
async function detailDtoWithSubscription(
  thread: Parameters<typeof toThreadDetailDto>[0],
  viewer: Parameters<typeof toThreadDetailDto>[1],
): Promise<DiscussionThreadDetailDto> {
  const subscription = await prisma.discussionSubscription.findFirst({
    where: { threadId: thread.id, userId: viewer.userId },
    select: { id: true },
  });
  return toThreadDetailDto(thread, viewer, subscription !== null);
}

export async function listThreads(params: {
  courseId: string;
  courseItemId: string | null;
  access: AccessContext;
}): Promise<DiscussionThreadSummaryDto[]> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  if (params.courseItemId) {
    // Valider at item tilhører kurset (404 ellers) — leser trenger ikke at toggle er på.
    const item = await prisma.courseItem.findFirst({
      where: { id: params.courseItemId, courseId: course.id },
      select: { id: true },
    });
    if (!item) {
      throw new NotFoundError("CourseItem", "course_item_not_found", "Course item not found in this course.");
    }
  }
  const rows = await prisma.discussionThread.findMany({
    where: { courseId: course.id, courseItemId: params.courseItemId },
    orderBy: [{ pinnedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
    take: DISCUSSION_MAX_THREADS,
    select: threadSummarySelect,
  });
  const viewer = viewerOf(params.access);
  return rows.map((row) => toThreadSummaryDto(row, viewer));
}

export async function createThread(params: {
  courseId: string;
  courseItemId: string | null;
  kind: "QUESTION" | "DISCUSSION";
  title: string;
  bodyMarkdown: string;
  access: AccessContext;
}): Promise<DiscussionThreadDetailDto> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  await assertScopeWritable(course, params.courseItemId);

  const thread = await runInTransaction(async (tx) => {
    const created = await tx.discussionThread.create({
      data: {
        courseId: course.id,
        courseItemId: params.courseItemId,
        authorId: params.access.userId,
        kind: params.kind,
        title: params.title,
        bodyMarkdown: params.bodyMarkdown,
        // Forfatter abonnerer automatisk på egen tråd (#495 §4).
        subscriptions: { create: { userId: params.access.userId } },
      },
      select: threadDetailSelect,
    });

    await recordAuditEvent(
      {
        entityType: auditEntityTypes.discussionThread,
        entityId: created.id,
        action: auditActions.discussion.threadCreated,
        actorId: params.access.userId,
        metadata: { courseId: course.id, courseItemId: params.courseItemId, kind: params.kind },
      },
      tx,
    );

    return created;
  }).catch((error: unknown) => {
    // #1203: elementet ble skrevet på nytt mens tråden var på vei inn (kurset ble lagret eller publisert i samme øyeblikk).
    // Samme svar som `assertScopeWritable` gir når elementet ikke finnes. Siden må laste kurset på nytt (elementet har ny id).
    if (params.courseItemId && isMissingCourseItem(error)) {
      throw new NotFoundError("CourseItem", "course_item_not_found", "Course item not found in this course.");
    }
    throw error;
  });

  // #495/T-QA-5: nytt spørsmål varsler kursets SMO-er. Svelg feil — varsling skal aldri velte
  // tråd-opprettelsen.
  if (params.kind === "QUESTION") {
    try {
      await notifyNewQuestion({
        courseId: course.id,
        threadId: thread.id,
        threadTitle: params.title,
        authorId: params.access.userId,
      });
    } catch {
      /* notification best-effort */
    }
  }

  return await detailDtoWithSubscription(thread, viewerOf(params.access));
}

async function loadThreadInCourse(courseId: string, threadId: string) {
  const thread = await prisma.discussionThread.findFirst({
    where: { id: threadId, courseId },
    select: threadDetailSelect,
  });
  if (!thread) {
    throw new NotFoundError("DiscussionThread", "thread_not_found", "Discussion thread not found.");
  }
  return thread;
}

/**
 * Tråden, og kurset den står i. #1216: den som ikke har kurset i «Mine kurs», får kursets navn herfra (`title` er alle språkene), og om
 * diskusjonen fortsatt er på.
 */
export async function getThread(params: {
  courseId: string;
  threadId: string;
  access: AccessContext;
}): Promise<{ thread: DiscussionThreadDetailDto; course: { id: string; title: string; discussionsEnabled: boolean } }> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const thread = await loadThreadInCourse(course.id, params.threadId);
  return {
    thread: await detailDtoWithSubscription(thread, viewerOf(params.access)),
    course,
  };
}

export type ThreadPatch = {
  title?: string;
  bodyMarkdown?: string;
  pinned?: boolean;
  lock?: boolean;
  acceptedReplyId?: string | null;
};

export async function updateThread(params: {
  courseId: string;
  threadId: string;
  patch: ThreadPatch;
  access: AccessContext;
}): Promise<DiscussionThreadDetailDto> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const thread = await loadThreadInCourse(course.id, params.threadId);
  const viewer = viewerOf(params.access);
  const isOwn = thread.authorId === params.access.userId;

  if (thread.deletedAt) {
    throw new NotFoundError("DiscussionThread", "thread_not_found", "Discussion thread not found.");
  }

  const data: Record<string, unknown> = {};
  const auditCalls: Array<(tx: DbTransactionClient) => Promise<void>> = [];

  // 1) Innholdsredigering — kun forfatter.
  if (params.patch.title !== undefined || params.patch.bodyMarkdown !== undefined) {
    if (!isOwn) {
      throw new ForbiddenError("Only the author can edit this thread.", "forbidden");
    }
    if (params.patch.title !== undefined) data.title = params.patch.title;
    if (params.patch.bodyMarkdown !== undefined) data.bodyMarkdown = params.patch.bodyMarkdown;
    auditCalls.push((tx) =>
      recordAuditEvent(
        {
          entityType: auditEntityTypes.discussionThread,
          entityId: thread.id,
          action: auditActions.discussion.threadEdited,
          actorId: params.access.userId,
          metadata: { courseId: course.id, threadId: thread.id },
        },
        tx,
      ),
    );
  }

  // 2) Pin/unpin — moderator.
  if (params.patch.pinned !== undefined) {
    if (!viewer.canModerate) {
      throw new ForbiddenError("Only a moderator can pin threads.", "forbidden");
    }
    data.pinnedAt = params.patch.pinned ? new Date() : null;
    auditCalls.push((tx) =>
      recordAuditEvent(
        {
          entityType: auditEntityTypes.discussionThread,
          entityId: thread.id,
          action: auditActions.discussion.threadModerated,
          actorId: params.access.userId,
          metadata: { courseId: course.id, threadId: thread.id, change: params.patch.pinned ? "pinned" : "unpinned" },
        },
        tx,
      ),
    );
  }

  // 3) Lås/lås opp — moderator.
  if (params.patch.lock !== undefined) {
    if (!viewer.canModerate) {
      throw new ForbiddenError("Only a moderator can lock threads.", "forbidden");
    }
    data.status = params.patch.lock ? "LOCKED" : "OPEN";
    auditCalls.push((tx) =>
      recordAuditEvent(
        {
          entityType: auditEntityTypes.discussionThread,
          entityId: thread.id,
          action: auditActions.discussion.threadModerated,
          actorId: params.access.userId,
          metadata: { courseId: course.id, threadId: thread.id, change: params.patch.lock ? "locked" : "unlocked" },
        },
        tx,
      ),
    );
  }

  // 4) Aksepter/avaksepter svar — spørrer eller moderator, kun QUESTION.
  if (params.patch.acceptedReplyId !== undefined) {
    if (!(isOwn || viewer.canModerate)) {
      throw new ForbiddenError("Only the asker or a moderator can accept an answer.", "forbidden");
    }
    if (thread.kind !== "QUESTION") {
      throw new ForbiddenError("Only questions can have an accepted answer.", "invalid_thread_kind");
    }
    if (params.patch.acceptedReplyId === null) {
      data.acceptedReplyId = null;
      data.status = "OPEN";
      auditCalls.push((tx) =>
        recordAuditEvent(
          {
            entityType: auditEntityTypes.discussionThread,
            entityId: thread.id,
            action: auditActions.discussion.threadModerated,
            actorId: params.access.userId,
            metadata: { courseId: course.id, threadId: thread.id, change: "answer_unaccepted" },
          },
          tx,
        ),
      );
    } else {
      const reply = await prisma.discussionReply.findFirst({
        where: { id: params.patch.acceptedReplyId, threadId: thread.id, deletedAt: null },
        select: { id: true },
      });
      if (!reply) {
        throw new NotFoundError("DiscussionReply", "reply_not_found", "Reply not found in this thread.");
      }
      data.acceptedReplyId = reply.id;
      data.status = "RESOLVED";
      const replyId = reply.id;
      auditCalls.push((tx) =>
        recordAuditEvent(
          {
            entityType: auditEntityTypes.discussionThread,
            entityId: thread.id,
            action: auditActions.discussion.answerAccepted,
            actorId: params.access.userId,
            metadata: { courseId: course.id, threadId: thread.id, replyId },
          },
          tx,
        ),
      );
    }
  }

  if (Object.keys(data).length === 0) {
    // Ingen gyldige felter — returner uendret.
    return await detailDtoWithSubscription(thread, viewer);
  }

  await runInTransaction(async (tx) => {
    await tx.discussionThread.update({ where: { id: thread.id }, data });
    for (const call of auditCalls) await call(tx);
  });

  const updated = await loadThreadInCourse(course.id, thread.id);
  return await detailDtoWithSubscription(updated, viewer);
}

export async function deleteThread(params: {
  courseId: string;
  threadId: string;
  access: AccessContext;
}): Promise<void> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const thread = await loadThreadInCourse(course.id, params.threadId);
  const isOwn = thread.authorId === params.access.userId;
  if (!(isOwn || isModerator(params.access.roles))) {
    throw new ForbiddenError("You cannot delete this thread.", "forbidden");
  }
  if (thread.deletedAt) return; // idempotent
  await runInTransaction(async (tx) => {
    await tx.discussionThread.update({
      where: { id: thread.id },
      data: { deletedAt: new Date(), deletedById: params.access.userId },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.discussionThread,
        entityId: thread.id,
        action: auditActions.discussion.threadDeleted,
        actorId: params.access.userId,
        metadata: { courseId: course.id, threadId: thread.id },
      },
      tx,
    );
  });
}

export async function createReply(params: {
  courseId: string;
  threadId: string;
  bodyMarkdown: string;
  access: AccessContext;
}): Promise<DiscussionThreadDetailDto> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const thread = await loadThreadInCourse(course.id, params.threadId);
  if (thread.deletedAt) {
    throw new NotFoundError("DiscussionThread", "thread_not_found", "Discussion thread not found.");
  }
  if (thread.status === "LOCKED") {
    throw new ForbiddenError("This thread is locked.", "thread_locked");
  }
  await assertScopeWritable(course, thread.courseItemId);

  await prisma.$transaction(async (tx) => {
    await tx.discussionReply.create({
      data: { threadId: thread.id, authorId: params.access.userId, bodyMarkdown: params.bodyMarkdown },
    });
    // Bump trådens updatedAt så «siste aktivitet»-sortering reflekterer svaret.
    await tx.discussionThread.update({ where: { id: thread.id }, data: { updatedAt: new Date() } });
    // Auto-abonner forfatter (idempotent).
    await tx.discussionSubscription.upsert({
      where: { threadId_userId: { threadId: thread.id, userId: params.access.userId } },
      create: { threadId: thread.id, userId: params.access.userId },
      update: {},
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.discussionReply,
        entityId: thread.id,
        action: auditActions.discussion.replyCreated,
        actorId: params.access.userId,
        metadata: { courseId: course.id, threadId: thread.id },
      },
      tx,
    );
  });

  // #495/T-QA-5: nytt svar varsler trådens abonnenter (ekskl. svarets forfatter). Best-effort.
  try {
    await notifyNewReply({
      courseId: course.id,
      threadId: thread.id,
      threadTitle: thread.title,
      replyAuthorId: params.access.userId,
    });
  } catch {
    /* notification best-effort */
  }

  const updated = await loadThreadInCourse(course.id, thread.id);
  return await detailDtoWithSubscription(updated, viewerOf(params.access));
}

async function loadReplyInThread(courseId: string, threadId: string, replyId: string) {
  const reply = await prisma.discussionReply.findFirst({
    where: { id: replyId, threadId, thread: { courseId } },
    select: { id: true, authorId: true, deletedAt: true },
  });
  if (!reply) {
    throw new NotFoundError("DiscussionReply", "reply_not_found", "Reply not found in this thread.");
  }
  return reply;
}

export async function updateReply(params: {
  courseId: string;
  threadId: string;
  replyId: string;
  bodyMarkdown: string;
  access: AccessContext;
}): Promise<DiscussionThreadDetailDto> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const reply = await loadReplyInThread(course.id, params.threadId, params.replyId);
  if (reply.deletedAt) {
    throw new NotFoundError("DiscussionReply", "reply_not_found", "Reply not found in this thread.");
  }
  if (reply.authorId !== params.access.userId) {
    throw new ForbiddenError("Only the author can edit this reply.", "forbidden");
  }
  await runInTransaction(async (tx) => {
    await tx.discussionReply.update({
      where: { id: reply.id },
      data: { bodyMarkdown: params.bodyMarkdown },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.discussionReply,
        entityId: reply.id,
        action: auditActions.discussion.replyEdited,
        actorId: params.access.userId,
        metadata: { courseId: course.id, threadId: params.threadId },
      },
      tx,
    );
  });
  const updated = await loadThreadInCourse(course.id, params.threadId);
  return await detailDtoWithSubscription(updated, viewerOf(params.access));
}

export async function deleteReply(params: {
  courseId: string;
  threadId: string;
  replyId: string;
  access: AccessContext;
}): Promise<void> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const reply = await loadReplyInThread(course.id, params.threadId, params.replyId);
  const isOwn = reply.authorId === params.access.userId;
  if (!(isOwn || isModerator(params.access.roles))) {
    throw new ForbiddenError("You cannot delete this reply.", "forbidden");
  }
  if (reply.deletedAt) return; // idempotent
  await runInTransaction(async (tx) => {
    await tx.discussionReply.update({
      where: { id: reply.id },
      data: { deletedAt: new Date(), deletedById: params.access.userId },
    });
    await recordAuditEvent(
      {
        entityType: auditEntityTypes.discussionReply,
        entityId: reply.id,
        action: auditActions.discussion.replyDeleted,
        actorId: params.access.userId,
        metadata: { courseId: course.id, threadId: params.threadId },
      },
      tx,
    );
  });
}

export async function setSubscription(params: {
  courseId: string;
  threadId: string;
  subscribed: boolean;
  access: AccessContext;
}): Promise<{ subscribed: boolean }> {
  const course = await loadAccessibleCourse(params.courseId, params.access);
  const thread = await loadThreadInCourse(course.id, params.threadId);
  if (params.subscribed) {
    await prisma.discussionSubscription.upsert({
      where: { threadId_userId: { threadId: thread.id, userId: params.access.userId } },
      create: { threadId: thread.id, userId: params.access.userId },
      update: {},
    });
  } else {
    await prisma.discussionSubscription.deleteMany({
      where: { threadId: thread.id, userId: params.access.userId },
    });
  }
  return { subscribed: params.subscribed };
}
