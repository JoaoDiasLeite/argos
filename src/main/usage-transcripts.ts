import * as fs from 'fs'
import * as path from 'path'

async function entriesOf(dir: string): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return [] // not there, or unreadable: it has nothing to count
  }
}

async function under(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await entriesOf(dir)) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...(await under(full)))
    else if (e.name.endsWith('.jsonl')) out.push(full)
  }
  return out
}

/**
 * Every transcript of one project folder that holds usage: its conversations, those
 * archived in Argos, and what their subagents ran. Claude Code keeps the last apart, in
 * `<session>/subagents`, and never repeats it in the conversation's own file.
 */
export async function transcriptsIn(projectDir: string): Promise<string[]> {
  const entries = await entriesOf(projectDir)
  const out = entries.filter((e) => !e.isDirectory() && e.name.endsWith('.jsonl')).map((e) => path.join(projectDir, e.name))
  const nested = await Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map((e) => (e.name === 'archived' ? transcriptsIn(path.join(projectDir, e.name)) : under(path.join(projectDir, e.name, 'subagents'))))
  )
  return out.concat(...nested)
}
