export interface ProductionCheck { name: string; status: "ok" | "fail" | "skipped"; summary: string; details: string[] }
export interface ProductionResult { ok: boolean; checks: ProductionCheck[]; files: Array<{ file: string; importAt: string }> }
export function produceCourse(options: {
  packageFile: string;
  outFile?: string;
  stateFile?: string;
  slidesFile?: string;
  deckDir?: string;
  packageOut?: string;
  changesFile?: string;
  /** Only when the author says the course file delivered earlier from this folder was NOT imported. */
  notImported?: boolean;
  now?: Date;
}): Promise<ProductionResult>;
export function formatProduction(result: ProductionResult): string;
/** The record of a new course delivered from a working folder, written beside the import file. */
export const DELIVERED_MARKER: string;
