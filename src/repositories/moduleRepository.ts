import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";

export const moduleSummarySelect = {
  id: true,
  title: true,
  description: true,
  certificationLevel: true,
  validFrom: true,
  validTo: true,
  activeVersion: {
    select: {
      id: true,
      versionNo: true,
      // #934 skive 5b: modullista viser «v2.1». `versionNo` står som før.
      versionMajor: true,
      versionMinor: true,
      // #1177 skive 2: deltakerne ser tittelen og beskrivelsen i versjonen de ser (`withShownVersions` velger den samme).
      title: true,
      description: true,
      taskText: true,
      assessorExpectedContent: true,
      candidateTaskConstraints: true,
      submissionSchemaJson: true,
      assessmentPolicyJson: true,
      assessmentMode: true,
      publishedAt: true,
      rubricVersionId: true,
      promptTemplateVersionId: true,
      mcqSetVersionId: true,
      // #1124: kriteriene deltakeren skal se før levering. Råteksten (med skjulte kriterier) forlater
      // aldri tjenesten — moduleService bygger `assessmentCriteria` av den og fjerner feltet.
      rubricVersion: { select: { criteriaJson: true } },
    },
  },
} satisfies Prisma.ModuleSelect;

function buildPublishedModuleWhere(now: Date): Prisma.ModuleWhereInput {
  return {
    AND: [
      { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
      { OR: [{ validTo: null }, { validTo: { gte: now } }] },
      { activeVersion: { is: { publishedAt: { not: null } } } },
    ],
  };
}

export async function queryModules(adminRead: boolean, now: Date) {
  return prisma.module.findMany({
    where: adminRead ? {} : buildPublishedModuleWhere(now),
    select: moduleSummarySelect,
    orderBy: { title: "asc" },
  });
}

export async function queryModuleById(moduleId: string, adminRead: boolean, now: Date) {
  return prisma.module.findFirst({
    where: {
      id: moduleId,
      ...(adminRead ? {} : buildPublishedModuleWhere(now)),
    },
    select: moduleSummarySelect,
  });
}

export async function queryModuleVersion(versionId: string) {
  return prisma.moduleVersion.findUnique({
    where: { id: versionId },
    select: {
      id: true,
      moduleId: true,
      versionNo: true,
      taskText: true,
      assessorExpectedContent: true,
      candidateTaskConstraints: true,
      submissionSchemaJson: true,
      assessmentPolicyJson: true,
      assessmentMode: true,
      rubricVersionId: true,
      promptTemplateVersionId: true,
      mcqSetVersionId: true,
      publishedBy: true,
      publishedAt: true,
    },
  });
}

