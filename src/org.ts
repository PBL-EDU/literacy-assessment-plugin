/**
 * 组织版客户端：设备令牌、个人/组织模式判断、组织 AI 网关。
 * 组织 Key 永远不进入插件；本模块只保存 refresh token 与短期 access token。
 */
import { requestUrl } from "obsidian";
import type { AssessmentSettings } from "./types";
import { buildMultipart, errorText, postBuffer } from "./http";
import { mimeForFile } from "./core";
import type { ChatMessage } from "./types";
import { resolveTextModel } from "./modelPolicy";

export type OrgStatus = "none" | "active" | "offline" | "invalid";

interface OrgState {
  status: OrgStatus;
  orgName: string;
  memberName: string;
  teamName: string;
  memberId: string;
  teamLead: boolean;
  accessToken: string;
  accessExpiresAt: number;
  error: string;
}

interface AuthBundle {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  org: { id: string; name: string; slug: string };
  member: { id: string; displayName: string; role: string; teamId?: string; teamName?: string; isTeamLead?: boolean };
}

interface ChatOptions {
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  model?: string;
  thinking?: "enabled" | "disabled";
}

const state: OrgState = {
  status: "none",
  orgName: "",
  memberName: "",
  teamName: "",
  memberId: "",
  teamLead: false,
  accessToken: "",
  accessExpiresAt: 0,
  error: "",
};

let currentSettings: AssessmentSettings | null = null;
let saveSettings: (() => Promise<void>) | null = null;

function baseUrl(settings: AssessmentSettings): string {
  return (settings.orgServerUrl || "https://action.dreamook.com").replace(/\/+$/, "");
}

export function configureOrgClient(
  settings: AssessmentSettings,
  save: () => Promise<void>,
): void {
  currentSettings = settings;
  saveSettings = save;
}

export function orgStatus(): OrgState {
  return { ...state };
}

export function orgActive(): boolean {
  return state.status === "active" || state.status === "offline";
}

export function orgRequiresGateway(): boolean {
  return Boolean(currentSettings?.orgRefreshToken);
}

function setActive(bundle: AuthBundle, settings: AssessmentSettings): void {
  state.status = "active";
  state.orgName = bundle.org.name;
  state.memberName = bundle.member.displayName;
  state.teamName = bundle.member.teamName ?? "";
  state.memberId = bundle.member.id;
  state.teamLead = Boolean(bundle.member.isTeamLead);
  state.accessToken = bundle.accessToken;
  state.accessExpiresAt = Date.now() + Math.max(30, bundle.expiresIn - 30) * 1000;
  state.error = "";
  settings.orgRefreshToken = bundle.refreshToken;
  settings.orgName = bundle.org.name;
  settings.orgId = bundle.org.id;
  settings.orgMemberName = bundle.member.displayName;
  settings.orgTeamName = bundle.member.teamName ?? "";
  settings.orgMemberId = bundle.member.id;
}

function clearSession(settings: AssessmentSettings, invalid: boolean): void {
  state.status = invalid ? "invalid" : "none";
  state.orgName = "";
  state.memberName = "";
  state.teamName = "";
  state.memberId = "";
  state.teamLead = false;
  state.accessToken = "";
  state.accessExpiresAt = 0;
  state.error = invalid ? "组织会话已失效，请重新加入" : "";
  settings.orgRefreshToken = "";
  settings.orgName = "";
  settings.orgId = "";
  settings.orgMemberName = "";
  settings.orgTeamName = "";
  settings.orgMemberId = "";
}

export async function initOrgSession(settings: AssessmentSettings): Promise<void> {
  currentSettings = settings;
  state.orgName = settings.orgName;
  state.memberName = settings.orgMemberName;
  state.teamName = settings.orgTeamName;
  state.memberId = settings.orgMemberId;
  state.teamLead = false;
  if (!settings.orgRefreshToken) {
    state.status = "none";
    return;
  }
  try {
    const bundle = await refresh(settings);
    setActive(bundle, settings);
    await saveSettings?.();
  } catch (error) {
    // 网络不可用时保留组织身份，避免静默切到个人 Key。
    state.status = "offline";
    state.error = error instanceof Error ? error.message : "组织服务不可用";
    state.orgName = settings.orgName;
    state.memberName = settings.orgMemberName;
  }
}

export async function joinOrganization(
  settings: AssessmentSettings,
  input: { serverUrl?: string; code: string; displayName: string; deviceName?: string },
): Promise<void> {
  currentSettings = settings;
  if (input.serverUrl) settings.orgServerUrl = input.serverUrl.trim().replace(/\/+$/, "");
  const bundle = await requestAuth(baseUrl(settings), "/api/auth/redeem-invite", {
    code: input.code.trim().toUpperCase(),
    displayName: input.displayName.trim(),
    deviceName: input.deviceName?.trim() || "Obsidian",
  });
  setActive(bundle, settings);
  await saveSettings?.();
}

export async function requestEmailLoginCode(
  settings: AssessmentSettings,
  input: { serverUrl?: string; email: string },
): Promise<void> {
  currentSettings = settings;
  if (input.serverUrl) settings.orgServerUrl = input.serverUrl.trim().replace(/\/+$/, "");
  const response = await requestUrl({
    url: `${baseUrl(settings)}/api/auth/request-email-code`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: input.email.trim() }),
    throw: false,
  });
  if (response.status >= 400) {
    throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
  }
}

export async function loginWithEmail(
  settings: AssessmentSettings,
  input: { serverUrl?: string; email: string; code: string; deviceName?: string },
): Promise<PhoneLoginResult> {
  currentSettings = settings;
  if (input.serverUrl) settings.orgServerUrl = input.serverUrl.trim().replace(/\/+$/, "");
  const response = await requestUrl({
    url: `${baseUrl(settings)}/api/auth/verify-email-code`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: input.email.trim(),
      code: input.code.trim(),
      deviceName: input.deviceName?.trim() || "Obsidian",
    }),
    throw: false,
  });
  const payload = response.text ? JSON.parse(response.text) as {
    status?: string;
    message?: string;
    bundle?: AuthBundle;
  } : {};
  if (response.status >= 400) {
    throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
  }
  if (payload.status !== "active" || !payload.bundle) throw new Error("登录响应缺少会话信息");
  setActive(payload.bundle, settings);
  await saveSettings?.();
  return { status: "active" };
}

export async function requestPhoneLoginCode(
  settings: AssessmentSettings,
  input: { serverUrl?: string; phone: string; joinCode?: string; displayName?: string },
): Promise<void> {
  currentSettings = settings;
  if (input.serverUrl) settings.orgServerUrl = input.serverUrl.trim().replace(/\/+$/, "");
  const response = await requestUrl({
    url: `${baseUrl(settings)}/api/auth/request-phone-code`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phone: input.phone.trim(),
      joinCode: input.joinCode?.trim() ?? "",
      displayName: input.displayName?.trim() ?? "",
    }),
    throw: false,
  });
  if (response.status >= 400) {
    throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
  }
}

export interface PhoneLoginResult {
  status: "active" | "pending";
  message?: string;
}

export async function loginWithPhone(
  settings: AssessmentSettings,
  input: { serverUrl?: string; phone: string; code: string; deviceName?: string },
): Promise<PhoneLoginResult> {
  currentSettings = settings;
  if (input.serverUrl) settings.orgServerUrl = input.serverUrl.trim().replace(/\/+$/, "");
  const response = await requestUrl({
    url: `${baseUrl(settings)}/api/auth/verify-phone-code`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phone: input.phone.trim(),
      code: input.code.trim(),
      deviceName: input.deviceName?.trim() || "Obsidian",
    }),
    throw: false,
  });
  const payload = response.text ? JSON.parse(response.text) as {
    status?: string;
    message?: string;
    bundle?: AuthBundle;
  } : {};
  if (response.status >= 400) {
    throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
  }
  if (payload.status === "pending") {
    return { status: "pending", message: payload.message ?? "等待管理员审核" };
  }
  if (payload.status !== "active" || !payload.bundle) {
    throw new Error("登录响应缺少会话信息");
  }
  setActive(payload.bundle, settings);
  await saveSettings?.();
  return { status: "active" };
}

export async function refreshOrgSession(): Promise<void> {
  if (!currentSettings?.orgRefreshToken) throw new Error("尚未加入组织");
  try {
    const bundle = await refresh(currentSettings);
    setActive(bundle, currentSettings);
    await saveSettings?.();
  } catch (error) {
    if (error instanceof OrgHttpError && error.status === 401) {
      clearSession(currentSettings, true);
      await saveSettings?.();
    } else {
      state.status = "offline";
      state.error = error instanceof Error ? error.message : String(error);
    }
    throw error;
  }
}

export async function leaveOrganization(): Promise<void> {
  if (currentSettings?.orgRefreshToken) {
    try {
      await authorizedRequest("/api/auth/logout", { method: "POST" });
    } catch {
      /* 本地清理优先 */
    }
  }
  if (currentSettings) {
    clearSession(currentSettings, false);
    await saveSettings?.();
  }
}

async function refresh(settings: AssessmentSettings): Promise<AuthBundle> {
  const response = await requestUrl({
    url: `${baseUrl(settings)}/api/auth/refresh`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: settings.orgRefreshToken }),
    throw: false,
  });
  if (response.status === 401) throw new OrgHttpError(401, "组织会话已失效");
  if (response.status >= 400) throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
  return JSON.parse(response.text) as AuthBundle;
}

function requestAuth(url: string, path: string, body: unknown): Promise<AuthBundle> {
  return requestUrl({
    url: `${url}${path}`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    throw: false,
  }).then((response) => {
    if (response.status >= 400) {
      throw new OrgHttpError(response.status, errorText(Buffer.from(response.text ?? ""), response.status));
    }
    return JSON.parse(response.text) as AuthBundle;
  });
}

async function authorizedRequest(
  path: string,
  init: { method?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string }> {
  const settings = currentSettings;
  if (!settings) throw new Error("组织客户端未初始化");
  if (!state.accessToken && settings.orgRefreshToken) await refreshOrgSession();
  if (!state.accessToken) throw new Error("尚未加入组织");
  const send = async (token: string) => {
    const response = await requestUrl({
      url: `${baseUrl(settings)}${path}`,
      method: init.method ?? "GET",
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
      body: init.body,
      throw: false,
    });
    return { status: response.status, text: response.text ?? "" };
  };
  let result = await send(state.accessToken);
  if (result.status === 401) {
    await refreshOrgSession();
    result = await send(state.accessToken);
  }
  return result;
}

export async function orgGet(path: string): Promise<unknown> {
  const response = await authorizedRequest(path);
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return JSON.parse(response.text);
}

export interface OrgStudentSummaryRow {
  id: string;
  name: string;
  teamName: string;
  memberName: string;
  currentLevels: Array<{ goal: string; level: string; frameworkName?: string }>;
  activityCount: number;
  evidenceCount: number;
  lastActivityAt: string | null;
  summary: string;
}

export async function orgStudentSummaries(): Promise<{ students: OrgStudentSummaryRow[]; teamName: string }> {
  const data = (await orgGet("/api/students")) as { students?: Array<Record<string, unknown>>; teamName?: string };
  return {
    teamName: String(data.teamName ?? ""),
    students: (data.students ?? []).map((raw) => ({
      id: String(raw.id ?? ""),
      name: String(raw.name ?? ""),
      teamName: String(raw.teamName ?? ""),
      memberName: String(raw.memberName ?? ""),
      currentLevels: Array.isArray(raw.currentLevels)
        ? raw.currentLevels.map((item) => {
            const level = (item ?? {}) as Record<string, unknown>;
            return { goal: String(level.goal ?? ""), level: String(level.level ?? ""), frameworkName: level.frameworkName ? String(level.frameworkName) : undefined };
          })
        : [],
      activityCount: Number(raw.activityCount) || 0,
      evidenceCount: Number(raw.evidenceCount) || 0,
      lastActivityAt: raw.lastActivityAt ? String(raw.lastActivityAt) : null,
      summary: String(raw.summary ?? ""),
    })),
  };
}

export interface OrgPublication {
  id: string;
  type: "project" | "action" | "action_process" | "student";
  title: string;
  status: string;
  visibility: string;
  slug: string;
  access_token?: string | null;
  snapshot?: {
    summary?: string;
    sections?: Array<{ title?: string; body?: string; items?: string[]; images?: Array<{ src?: string; alt?: string }> }>;
  };
}

export async function orgCreatePublication(payload: Record<string, unknown>): Promise<OrgPublication> {
  const response = await authorizedRequest("/api/publications", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return (JSON.parse(response.text) as { publication: OrgPublication }).publication;
}

export async function orgMyPublications(): Promise<OrgPublication[]> {
  const data = (await orgGet("/api/publications")) as { publications?: OrgPublication[] };
  return (data.publications ?? []).map((item) => ({
    ...item,
    snapshot: item.snapshot ?? (item as unknown as { snapshot_json?: OrgPublication["snapshot"] }).snapshot_json,
  }));
}

export async function orgReviewPublication(id: string): Promise<void> {
  const response = await authorizedRequest(`/api/publications/${encodeURIComponent(id)}/review`, { method: "POST" });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
}

export async function orgSyncStudentSummaries(students: unknown[]): Promise<{ synced: number }> {
  const response = await authorizedRequest("/api/students/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ students }),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  const data = JSON.parse(response.text) as { synced?: number };
  return { synced: Number(data.synced) || 0 };
}

export async function orgTeamFrameworks(): Promise<Array<{
  frameworkId: string;
  name: string;
  version: string;
  hash: string;
  markdown: string;
  teamId: string;
  teamName: string;
}>> {
  const data = (await orgGet("/api/team-frameworks")) as {
    frameworks?: Array<Record<string, unknown>>;
    teamLead?: boolean;
  };
  if (data.teamLead) state.teamLead = true;
  return (data.frameworks ?? []).map((raw) => ({
    frameworkId: String(raw.frameworkId ?? ""),
    name: String(raw.name ?? ""),
    version: String(raw.version ?? ""),
    hash: String(raw.hash ?? ""),
    markdown: String(raw.markdown ?? ""),
    teamId: String(raw.teamId ?? ""),
    teamName: String(raw.teamName ?? ""),
  }));
}

export async function orgPublishTeamFramework(markdown: string): Promise<void> {
  const response = await authorizedRequest("/api/team-frameworks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ markdown }),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
}

export async function orgChat(
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<string> {
  const settings = currentSettings;
  if (!settings) throw new Error("组织客户端未初始化");
  const model = options.model ?? resolveTextModel(settings);
  const payload: Record<string, unknown> = {
    model,
    messages,
    temperature: options.temperature ?? settings.aiTemperature,
    max_tokens: options.maxTokens ?? settings.aiMaxTokens,
    stream: false,
  };
  if (options.json) payload.response_format = { type: "json_object" };
  if (options.thinking) payload.thinking = { type: options.thinking };
  const response = await authorizedRequest("/api/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = response.text;
  if (response.status === 401 || response.status === 403) {
    throw new OrgHttpError(response.status, `组织会话失效：${errorText(Buffer.from(text), response.status)}`);
  }
  if (response.status === 429) throw new OrgHttpError(429, "组织 AI 额度不足");
  if (response.status >= 400) throw new OrgHttpError(response.status, errorText(Buffer.from(text), response.status));
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new OrgHttpError(response.status, "组织网关返回的不是 JSON");
  }
  const content = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new OrgHttpError(502, "组织网关返回了空内容");
  return content;
}

export async function orgOcr(
  fileBuffer: Buffer,
  fileName: string,
  purpose: string,
): Promise<string> {
  const settings = currentSettings;
  if (!settings) throw new Error("组织客户端未初始化");
  const boundary = `----literacyorg${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const body = buildMultipart(boundary, fileName, mimeForFile(fileName), fileBuffer, { purpose });
  const send = async () => {
    if (!state.accessToken) await refreshOrgSession();
    return postBuffer(
      `${baseUrl(settings)}/api/ai/ocr`,
      {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        Authorization: `Bearer ${state.accessToken}`,
        Accept: "application/json",
      },
      body,
      Math.max(settings.aiTimeoutMs, 180_000),
    );
  };
  let response = await send();
  if (response.status === 401) {
    await refreshOrgSession();
    response = await send();
  }
  const text = response.body.toString("utf8");
  if (response.status >= 400) throw new OrgHttpError(response.status, errorText(response.body, response.status));
  return text;
}

export async function orgAsr(
  fileBuffer: Buffer,
  fileName: string,
  fields: Record<string, string>,
): Promise<string> {
  const settings = currentSettings;
  if (!settings) throw new Error("组织客户端未初始化");
  const boundary = `----literacyorg${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const body = buildMultipart(boundary, fileName, mimeForFile(fileName), fileBuffer, fields);
  const send = async () => {
    if (!state.accessToken) await refreshOrgSession();
    return postBuffer(
      `${baseUrl(settings)}/api/ai/asr`,
      {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        Authorization: `Bearer ${state.accessToken}`,
        Accept: "application/json",
      },
      body,
      Math.max(settings.aiTimeoutMs, 180_000),
    );
  };
  let response = await send();
  if (response.status === 401) {
    await refreshOrgSession();
    response = await send();
  }
  const text = response.body.toString("utf8");
  if (response.status >= 400) throw new OrgHttpError(response.status, errorText(response.body, response.status));
  return text;
}

export async function orgFrameworks(): Promise<Array<{
  frameworkId: string;
  name: string;
  version: string;
  hash: string;
  markdown: string;
}>> {
  const data = (await orgGet("/api/frameworks")) as { frameworks?: Array<Record<string, unknown>> };
  return (data.frameworks ?? []).map((raw) => ({
    frameworkId: String(raw.frameworkId ?? ""),
    name: String(raw.name ?? ""),
    version: String(raw.version ?? ""),
    hash: String(raw.hash ?? ""),
    markdown: String(raw.markdown ?? ""),
  }));
}

export class OrgHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OrgHttpError";
  }
}

export interface OrgSyncChange {
  entityType: "project" | "action" | "group" | "report" | "design_input";
  entityId: string;
  baseRevision?: number;
  payload: Record<string, unknown>;
}

export async function orgSyncPull(cursor: number): Promise<{
  cursor: number;
  changes: Array<{ entityType: string; entityId: string; revision: number; deleted: boolean; payload: unknown }>;
  students: Array<{ id: string; name: string; aliases: string[]; teamId: string | null; status: string }>;
}> {
  return (await orgGet(`/api/sync/pull?cursor=${encodeURIComponent(String(cursor))}`)) as never;
}

export async function orgSyncPush(changes: OrgSyncChange[]): Promise<{
  accepted: Array<{ entityType: string; entityId: string; revision: number }>;
  conflicts: Array<{ entityType: string; entityId: string; serverRevision: number; reason: string }>;
}> {
  const response = await authorizedRequest("/api/sync/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ changes }),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return JSON.parse(response.text) as never;
}



export async function orgSetReportStatus(entityId: string, status: "submitted" | "draft"): Promise<{ revision: number }> {
  const response = await authorizedRequest(`/api/sync/reports/${encodeURIComponent(entityId)}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return JSON.parse(response.text) as never;
}


export async function orgListReports(): Promise<Array<{ id: string; title: string; status: string; current_version: number; report_type: string }>> {
  const data = (await orgGet("/api/reports")) as { reports?: Array<Record<string, unknown>> };
  return (data.reports ?? []).map((row) => ({
    id: String(row.id ?? ""),
    title: String(row.title ?? ""),
    status: String(row.status ?? "draft"),
    current_version: Number(row.current_version ?? 1),
    report_type: String(row.report_type ?? ""),
  }));
}


export async function orgPushAssessments(assessments: Array<Record<string, unknown>>): Promise<{ accepted: number }> {
  const response = await authorizedRequest("/api/assessments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assessments }),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return JSON.parse(response.text) as never;
}


export async function orgGetReport(id: string): Promise<{ id: string; status: string; current_version: number; markdown: string }> {
  const data = (await orgGet(`/api/reports/${encodeURIComponent(id)}`)) as Record<string, unknown>;
  return {
    id: String(data.id ?? id),
    status: String(data.status ?? "draft"),
    current_version: Number(data.current_version ?? 1),
    markdown: String(data.version_markdown ?? ""),
  };
}

export async function orgListDocuments(types = "learning_story,project_page"): Promise<{ documents: Array<Record<string, unknown>> }> {
  return (await orgGet(`/api/documents?types=${encodeURIComponent(types)}`)) as { documents: Array<Record<string, unknown>> };
}

export async function orgGetDocument(id: string): Promise<{ document: Record<string, unknown> }> {
  return (await orgGet(`/api/documents/${encodeURIComponent(id)}`)) as { document: Record<string, unknown> };
}

export async function orgPushDocument(input: Record<string, unknown>): Promise<{ document: Record<string, unknown> }> {
  const response = await authorizedRequest("/api/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (response.status >= 400) throw new OrgHttpError(response.status, response.text);
  return JSON.parse(response.text) as { document: Record<string, unknown> };
}
