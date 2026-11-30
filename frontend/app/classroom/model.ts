export type User = { id: string; login: string; name: string; role: "teacher" | "student" };
export type Summary = { id: string; title: string };
export type Session = { user: User; courses: Summary[]; model_configured: boolean };
export type Topic = Summary & { chapter: string; summary: string; misconception: string; difficulty: number; goal: string };
export type Resource = Summary & { topic: string; kind: "pdf" | "video"; duration: number | null };
export type Question = { id: string; topic: string; kind: "single" | "multi" | "boolean" | "blank"; prompt: string; options: string[] };
export type Quiz = Summary & { seconds: number; opens: string | null; closes: string | null; max_attempts: number };
export type Course = { title: string; chapters: Summary[]; topics: Topic[]; resources: Resource[];
  edges: { prerequisite: string; topic: string }[]; quizzes: Quiz[] };
export type QuizResult = { score: number; questions: { question: string; prompt: string; topic: string;
  order: number; score: number; answer: string[]; supplied: string[]; explanation: string;
  edits: number; milliseconds: number; evidence: string }[] };
export type Attempt = { id: string; deadline: string; questions: Question[]; saved: Record<string, string[]>; result: QuizResult | null; quiz: string; remaining: number; remaining_seconds: number };
export type DiagnosisTopic = { topic: string; mastery: number; category: string; note: string; evidence: string[]; confidence: number; recommendation: string };
export type Diagnosis = { attempt: string; title: string; baseline: { topics: DiagnosisTopic[]; issues: { type: string; topic: string; evidence: string[] }[] };
  model: { model: string; topics: DiagnosisTopic[] } | null };
type FollowupMeasure = { mastery: number; time: string; evidence: string[] };
export type Message = { id: string; topic: string; message: string; sent: string; acknowledged: string | null; followup?: { before: FollowupMeasure | null; after: FollowupMeasure | null } };
export type Profile = { mastery: DiagnosisTopic[]; engagement: Record<string, number>; preference: Record<string, number>;
  preference_shares: Record<string, number>; activity: { active_days: number; resources_read: number; resources_total: number };
  learned: Resource[]; risk: string; path: { topic: string; title: string; reason: string; resources: Resource[]; question_count: number; evidence: string[] }[];
  diagnoses: Diagnosis[]; inbox?: Message[]; interventions?: Message[] };
export type LearningEvent = { id: string; actor: string; verb: string; object: string; topic: string | null;
  result: Record<string, unknown>; context: Record<string, unknown>; timestamp: string };
export type Dashboard = { roster: { id: string; name: string; login: string }[]; active: number;
  resource_completions: number; resource_opportunities: number; distribution: Record<string, number>;
  heatmap: { topic: string; title: string; values: (number | null)[]; average: number | null }[]; average: number | null;
  key_topics: { topic: string; title: string; dependents: number; goal: string }[];
  weak: { topic: string; title: string; affected: number; observed: number; groups: Record<string, number>; chapter: string; signals: Record<string, number> }[];
  questions: { id: string; prompt: string; n: number; average: number; correct_rate: number; average_milliseconds: number;
    options: Record<string, number>; errors: Record<string, number> }[] };
export type TutorReply = { event: string; question: string; answer: string; mode: string;
  sources: { resource: string; title: string; page: number | null; seconds?: number; text: string }[] };
export type Progress = { position: number; seconds: number; completion: number };
export type Practice = Question & { answer: string[]; explanation: string };
export const API = "/api/classroom";
export const questionTypes = { single: "单选", multi: "多选", boolean: "判断", blank: "填空" };

export async function classroomRequest<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const file = data instanceof File;
  const response = await fetch(API + path, {
    method, cache: "no-store", credentials: "same-origin",
    ...(data === undefined ? {} : {
      headers: { "Content-Type": file ? (data.type || "application/octet-stream") : "application/json" },
      body: file ? data : JSON.stringify(data),
    }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = typeof payload.detail === "string" ? payload.detail : undefined;
    throw new Error(detail || (response.status === 422 ? "请检查填写内容及长度" : `请求失败（${response.status}）`));
  }
  return response.json() as Promise<T>;
}

export function resourceUrl(base: string, resource: string, page?: number | null, download = false, seconds?: number) {
  return `${API}${base}/resources/${resource}/file${download ? "?download=true" : ""}${page ? `#page=${page}` : seconds !== undefined ? `#t=${seconds}` : ""}`;
}
