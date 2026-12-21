/**
 * copy-origin.js — «Kopi av «…»» og antallet kopier, ett sted (#1153; produkteier 28.11.2026, doc/DECISIONS.md «Kopier husker
 * opphavet»). Tjeneren sender `copiedFrom: { id, title, archived } | null` og `copyCount` i listene, og `copiedFrom` og
 * `copies: [{ id, title, archived }]` i detaljen. Arkiverte kopier er ikke med i antallet (avgjørelse 6). En original som er
 * slettet, gir `copiedFrom: null`, og da vises ingenting (avgjørelse 1).
 *
 * `hrefFor(id)` gir adressen til elementet av samme type (kurs, modul eller seksjon). Tekstene kommer fra sidas oversetter.
 */
import { escapeHtml } from "./html-escape.js";

function originLink(link, hrefFor, t) {
  const name = `«${escapeHtml(link.title)}»`;
  const archived = link.archived ? ` ${escapeHtml(t("copies.archivedSuffix"))}` : "";
  return `<a href="${escapeHtml(hrefFor(link.id))}" data-copy-origin="${escapeHtml(link.id)}">${name}</a>${archived}`;
}

function countText(count, t, tf) {
  return count === 1 ? t("copies.countOne") : tf("copies.countMany", { count });
}

/** Linja under navnet i en listerad: «Kopi av «…»» og/eller «2 kopier». Tom når ingen av delene gjelder. */
export function copyListNoteHtml(row, { hrefFor, t, tf }) {
  const parts = [];
  if (row?.copiedFrom) parts.push(`${escapeHtml(t("copies.copyOf"))} ${originLink(row.copiedFrom, hrefFor, t)}`);
  if (Number(row?.copyCount) > 0) parts.push(`<span data-copy-count="${Number(row.copyCount)}">${escapeHtml(countText(Number(row.copyCount), t, tf))}</span>`);
  return parts.length > 0 ? `<span class="copy-origin-note">${parts.join(" · ")}</span>` : "";
}

/** Linja under navnet i hodet: «Kopi av «…»» og «Kopiert til: «…», «…»». Tom når ingen av delene gjelder. */
export function copyHeaderNoteHtml(detail, { hrefFor, t }) {
  const parts = [];
  if (detail?.copiedFrom) parts.push(`${escapeHtml(t("copies.copyOf"))} ${originLink(detail.copiedFrom, hrefFor, t)}`);
  const copies = Array.isArray(detail?.copies) ? detail.copies : [];
  if (copies.length > 0) parts.push(`${escapeHtml(t("copies.copiedTo"))} ${copies.map((c) => originLink(c, hrefFor, t)).join(", ")}`);
  return parts.length > 0 ? `<p class="copy-origin-note form-page-copy-note">${parts.join(" · ")}</p>` : "";
}
