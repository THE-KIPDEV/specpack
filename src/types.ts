/** Shapes of the prompt-generator-website.com v1 API (see API-V1.md on the website). */

export type ProjectTypeId = "saas" | "ecommerce" | "business" | "marketplace" | "blog" | "webapp" | "landing";

export const PROJECT_TYPE_IDS: readonly ProjectTypeId[] = ["saas", "ecommerce", "business", "marketplace", "blog", "webapp", "landing"];

export interface ProjectType {
  id: string;
  label: string;
  description: string;
}

export type QuestionKind = "text" | "textarea" | "select" | "radio" | "multiselect" | "boolean" | "number";

export interface QuestionOption {
  value: string;
  label: string;
}

export interface Question {
  id: string;
  label: string;
  type: QuestionKind;
  required: boolean;
  section: string;
  help?: string;
  placeholder?: string;
  options?: QuestionOption[];
  /** Ask only when the answer to `field` is one of `values` ("1" / "0" stand for true / false). */
  condition?: { field: string; values: string[] };
}

export interface Questionnaire {
  type: string;
  questions: Question[];
}

export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

export interface Usage {
  plan: string;
  specs_used: number;
  /** null = unlimited */
  specs_limit: number | null;
  ai_used: number;
  /** null = unlimited */
  ai_limit: number | null;
}

export interface Spec {
  id: number;
  type: string;
  project_name: string;
  created_at: string;
  url: string;
  /** The specification, Markdown. */
  spec: string;
  /** Relative path → content: spec.md, AGENTS.md, CLAUDE.md, .cursor/rules/project.mdc, … */
  files: Record<string, string>;
  usage?: Usage;
}

export interface SpecSummary {
  id: number;
  type: string;
  project_name: string;
  created_at: string;
}

export interface Draft {
  type: string;
  answers: Answers;
  assumptions: string[];
  usage?: Usage;
}

export interface Me {
  plan: string;
  plan_until: string | null;
  email: string | null;
  usage: Usage;
}
