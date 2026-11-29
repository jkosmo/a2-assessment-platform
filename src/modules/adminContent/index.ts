export {
  createModule,
  updateModuleTitle,
  discardModuleDraft,
  deleteModule,
  createRubricVersion,
  ensureRubricVersion,
  syncActiveRubricBlueprintHash,
  createPromptTemplateVersion,
  createMcqSetVersion,
  createModuleVersion,
  createBenchmarkExampleVersion,
  publishModuleVersion,
  restoreModuleVersion,
  appendMcqQuestions,
  unpublishModule,
  archiveModule,
  restoreModule,
  publishModuleVersionWithThresholds,
  listUnpublishedPurgeCandidates,
  purgeUnpublishedModules,
} from "./adminContentCommands.js";

export {
  listAdminModules,
  listArchivedModules,
  getModuleContentBundle,
  listLibraryModules,
  buildModuleExportEnvelope,
  buildCourseExportEnvelope,
  buildSectionExportEnvelope,
} from "./adminContentQueries.js";
export type { ModuleLibraryStatus } from "./adminContentQueries.js";

export { adminContentRepository, createAdminContentRepository, createAdminContentWriter } from "./adminContentRepository.js";

export { hashBlueprint } from "./blueprintHash.js";
