/**
 * 从图像说明中的“姓名/署名/小组成员”上下文推断参与同学。
 * 只返回已知学生名录中的姓名，不根据自由文本猜测新学生。
 */
export function inferParticipantsFromText(text: string, knownNames: string[]): string[] {
  if (!text.trim()) return [];
  const names = [...new Set(knownNames.map((name) => name.trim()).filter((name) => name.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (!names.length) return [];

  const windows: Array<{ start: number; end: number }> = [];
  const keyword = /姓名|署名|小组成员|设计小组|组员|作者/g;
  let match: RegExpExecArray | null;
  while ((match = keyword.exec(text)) !== null) {
    const index = match.index ?? 0;
    windows.push({
      start: Math.max(0, index - 60),
      end: Math.min(text.length, index + 220),
    });
  }
  if (!windows.length) return [];

  return names.filter((name) => windows.some(({ start, end }) => {
    const index = text.indexOf(name, start);
    return index >= 0 && index + name.length <= end;
  }));
}
