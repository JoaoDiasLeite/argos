/**
 * A week with the reflection an assist run wrote for it, or null when `week` is another
 * week than the one the run was asked about. The run takes seconds and the planner can
 * move to another week meanwhile; the reflection belongs to the week it read.
 */
export function withReflection<W extends { weekStart: string; reflection?: string }>(
  week: W,
  forWeek: string,
  reflection: string
): W | null {
  if (week.weekStart !== forWeek) return null
  return { ...week, reflection }
}
