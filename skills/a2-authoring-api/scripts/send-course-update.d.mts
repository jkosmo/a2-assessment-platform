// Type surface for send-course-update.mjs (consumed by the TypeScript integration test).

export interface SendCourseUpdateOptions {
  baseUrl: string;
  headers: Record<string, string>;
  envelope: unknown;
  runId?: string;
  fetchImpl?: typeof fetch;
}

export type SendCourseUpdateResult =
  | {
      outcome: "sent";
      runId: string;
      courseId: string;
      draft: { id: string; revision: number } | null;
      summary: Record<string, any> | null;
      links: Record<string, string> | null;
      warnings: { cue: unknown[]; rubric: unknown[]; alt: unknown[] };
    }
  | { outcome: "deliver_file"; runId: string; courseId: string; status?: number; code?: string | null; reason: string }
  | { outcome: "unknown"; runId: string; courseId: string; status?: number; reason: string }
  | { outcome: "refused"; runId: string; courseId: string; status: number; code: string | null; message: string; issues?: unknown[]; advice: string };

export function sendCourseUpdate(options: SendCourseUpdateOptions): Promise<SendCourseUpdateResult>;
