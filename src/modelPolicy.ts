import type { AssessmentSettings } from "./types";

export const AUTO_TEXT_MODEL = "deepseek-chat";
export const AUTO_VISION_MODEL = "deepseek-flash";

/** 按任务选择默认模型；只有用户显式选择手动模式时才使用自定义模型。 */
export function resolveTextModel(settings: AssessmentSettings): string {
  if (settings.aiModelMode === "custom" && settings.aiModel.trim()) return settings.aiModel.trim();
  return AUTO_TEXT_MODEL;
}

export function resolveVisionModel(settings: AssessmentSettings): string {
  if (settings.aiModelMode === "custom" && settings.visionModel.trim()) return settings.visionModel.trim();
  return AUTO_VISION_MODEL;
}
