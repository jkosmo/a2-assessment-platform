export function detectCoursesRoute(pathname) {
  if (pathname === "/admin-content/courses/new" || pathname.endsWith("/courses/new")) {
    return { view: "detail", courseId: null };
  }

  const match = pathname.match(/\/admin-content\/courses\/([^/]+)$/);
  if (match) {
    return { view: "detail", courseId: match[1] };
  }

  return { view: "list" };
}

// #1173: teksten sto på bokmål på alle språk. `tf` er sidens oversetter.
export function buildCourseDeleteDialogText(courseTitle, tf) {
  return tf("courses.deleteDialog.text", { title: courseTitle });
}

// #524 (U3): pure reorder for the course-builder mixed module/section list. Returns a NEW array with
// the item at `index` swapped one step `dir` ("up"/"down"). Out-of-bounds moves (top item up, bottom
// item down, bad index) return the list unchanged. The builder re-renders from the result.
export function moveItem(list, index, dir) {
  const items = Array.isArray(list) ? [...list] : [];
  const swap = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= items.length || swap < 0 || swap >= items.length) return items;
  [items[index], items[swap]] = [items[swap], items[index]];
  return items;
}

// #524 (U3): the type badge on each course-builder row — sections are visually distinguished from
// modules ([SEKSJON] vs [MODUL] colour-coding, keyed off this label + the row's data-item-type).
export function courseItemTypeBadge(type) {
  return type === "SECTION" ? "SEKSJON" : "MODUL";
}

export function deriveCourseListRows(courses, { localizeTitle, formatDate }) {
  return (courses ?? []).map((course) => ({
    courseId: course.id,
    title: localizeTitle(course.title) || course.id,
    certificationLevel: course.certificationLevel ?? "",
    moduleCount: course.moduleCount ?? 0,
    updatedLabel: formatDate(course.updatedAt ?? course.publishedAt ?? null),
    publishedAt: course.publishedAt ?? null,
    archivedAt: course.archivedAt ?? null,
    inProgressCount: course.inProgressCount ?? 0,
    // #787 slice 5: may the viewer manage this course (admin or owner)? Absent (older payload) ⇒ true.
    canManage: course.canManage !== false,
  }));
}

/**
 * #1052: lenken fra kursets elementliste inn til elementets egen flate.
 *
 * ⚠️ REN, FORDI DEN MÅ TESTES. Mutasjonstesting viste at DOM-suiten ikke fanget at `returnTo`
 * forsvant fra lenken — den rendres inne i `renderModuleList()`, som trenger hele kursflaten for å
 * kjøre. Trukket ut hit er den ett kall og én påstand.
 *
 * ⚠️ OG OPPHAVET ER IKKE PYNT HER. #1170: lenken åpnes i samme fane, og elementet går tilbake med
 * `history.back()` når kurset ligger rett under (return-to.js). Men en lenke åpnet i ny fane
 * (Ctrl-klikk), et bokmerke eller en kopiert adresse har ingen historikk å gå tilbake i, og da er
 * `returnTo` det ENESTE som fører forfatteren tilbake til kurset.
 */
export function buildCourseItemHref(item, courseId) {
  const base = item?.type === "SECTION"
    ? `/admin-content/sections?id=${encodeURIComponent(item.refId)}`
    : `/admin-content/module/${encodeURIComponent(item?.refId)}/conversation`;
  if (!courseId) return base;
  const opphav = `/admin-content/courses/${encodeURIComponent(courseId)}`;
  return `${base}${base.includes("?") ? "&" : "?"}returnTo=${encodeURIComponent(opphav)}`;
}
