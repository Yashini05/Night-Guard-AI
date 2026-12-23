/**
 * Small linear-time string normalization helpers shared across NightGuard modules.
 */

export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function stripJsonFence(value: string): string {
  let trimmed = value.trim();
  if (trimmed.startsWith("```")) {
    trimmed = trimmed.slice(3);
    if (trimmed.toLowerCase().startsWith("json")) {
      trimmed = trimmed.slice(4);
    }
    trimmed = trimmed.trimStart();
  }
  if (trimmed.endsWith("```")) {
    trimmed = trimmed.slice(0, -3).trimEnd();
  }
  return trimmed.trim();
}
