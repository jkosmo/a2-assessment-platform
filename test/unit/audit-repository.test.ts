import { describe, expect, it, vi } from "vitest";
import { createAuditRepository } from "../../src/repositories/auditRepository.js";

describe("audit repository", () => {
  // #1203: lageret skriver ikke hendelser. `recordAuditEvent` (auditService.ts) er eneste vei inn.
  it("har ingen egen vei til å skrive hendelser", () => {
    expect(Object.keys(createAuditRepository({} as never))).not.toContain("createAuditEvent");
  });

  it("queries submission-scoped audit events with actor details", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repository = createAuditRepository({
      auditEvent: {
        findMany,
      },
    } as never);

    await repository.findSubmissionAuditEvents("submission-1");

    // #797: indexed equality on the denormalized submissionId column + a bounded take (no metadataJson LIKE).
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { submissionId: "submission-1" },
        // #1203: `chainSeq` avgjør rekkefølgen når klokkeslettet er likt.
        orderBy: [{ timestamp: "asc" }, { chainSeq: "asc" }],
        take: 500,
        include: expect.objectContaining({
          actor: expect.any(Object),
        }),
      }),
    );
  });
});
