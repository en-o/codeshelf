// 简历生成器类型定义

export type JobDirection = "backend" | "frontend" | "fullstack";

// STAR 结构的项目经历
export interface STARExperience {
  situation: string;
  task: string;
  action: string;
  result: string;
}

// ============== Deep Agents 重构（新版） ==============

/** 语气偏好 */
export type Tone = "professional" | "concise";

/** 单个项目的「背景知识」文档（Markdown）。每个项目对应一份，独立持久化与版本化。 */
export interface ProjectKnowledge {
  projectId: string;
  projectName: string;
  projectPath: string;
  /** Markdown 全文 */
  content: string;
  /** 最近一次写入的 iso 时间戳 */
  updatedAt: string;
  /** 是否为用户手编版本（区别于纯 Agent 生成） */
  userEdited: boolean;
  /** 最近一次产出该版本的质检结果(内存态;来自 agent 返回的 qualityIssues)。
   *  从磁盘 load 时为空——质量信息保存在历史元信息里,需要从 history 读 meta 才能拿到。 */
  qualityIssues?: import("@/services/resume/knowledgeStore").QualityIssue[];
}

/** 背景知识的历史版本元数据（不含正文，按需 fetch） */
export interface KnowledgeHistoryEntry {
  /** 文件名上的毫秒级时间戳 */
  timestamp: string;
  /** 文件字节数 */
  size: number;
}

/** ResumeAgent 产出的单条项目经历（V2，无 git 数据） */
export interface ResumeProjectExperience {
  projectId: string;
  projectName: string;
  projectTime?: string;
  projectRole?: string;
  techStack: string[];
  starExperience: STARExperience;
  customDescription?: string;
  isEdited: boolean;
  evidenceFiles?: string[];
}

/** ResumeAgent 产出的完整简历（V2） */
export interface ResumeV2 {
  id: string;
  createdAt: string;
  updatedAt: string;
  /** 用户自定义简历名字。可选,旧数据无此字段时回退到 `${jobDirection} · N 个项目` */
  name?: string;
  jobDirection: JobDirection;
  jdKeywords: string[];
  tone: Tone;
  summary?: string;
  /** 综合所有项目得到的技能词云 */
  skills: string[];
  experiences: ResumeProjectExperience[];
  isSaved: boolean;
  /** HR 简历预览/docx 顶部固定栏的个人信息快照。实际维护使用全局个人信息。 */
  personalInfo?: PersonalInfo;
}

/** 当前简历生成器持久化使用的格式。旧版 GeneratedResume 只作为历史兼容。 */
export type SavedResume = ResumeV2;

// ============== 个人信息(预览 / docx 顶部固定栏) ==============
//
// HR 简历模板里固定的「个人信息」区。Agent 不会生成它们,由用户在简历制作页维护一份全局资料。

export interface PersonalInfoBasic {
  avatarUrl?: string;
  name?: string;
  phone?: string;
  email?: string;
  workExperience?: string;
}

export interface EducationExperience {
  id: string;
  degree?: string;
  school?: string;
  startDate?: string;
  endDate?: string;
}

export interface PersonalInfoJobPreference {
  expectedPosition?: string;
  expectedSalary?: string;
}

export interface PersonalInfoSocial {
  websites?: PersonalWebsite[];
}

export interface PersonalWebsite {
  id: string;
  label: string;
  url: string;
}

export interface PersonalCustomField {
  id: string;
  label: string;
  value: string;
}

export interface WorkExperience {
  id: string;
  company?: string;
  position?: string;
  startDate?: string;
  endDate?: string;
  description?: string;
}

export interface PersonalInfo {
  summary?: string;
  basic: PersonalInfoBasic;
  educations: EducationExperience[];
  jobPreference: PersonalInfoJobPreference;
  social: PersonalInfoSocial;
  customFields: PersonalCustomField[];
  workExperiences: WorkExperience[];
}

export function emptyPersonalInfo(): PersonalInfo {
  return {
    summary: "",
    basic: {},
    educations: [],
    jobPreference: {},
    social: {},
    customFields: [],
    workExperiences: [],
  };
}

