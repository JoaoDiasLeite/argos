/**
 * Static extraction for the IPC contract test (ipc-contract.test.ts).
 *
 * Reads TypeScript source as text, never runs it and never imports electron. It finds
 *   - the channels main registers (`ipcMain.handle/handleOnce/on/once`),
 *   - the channels the preload calls or subscribes to (`ipcRenderer.invoke/send/on/once`),
 *   - the members of the object the preload exposes and of the `ElectronAPI` interface.
 *
 * A channel name is resolved from a plain string, a template without substitutions, a
 * `+` of those, or a `const` (local, imported, or a property of a const object). Anything
 * else comes back with `channel: null` and the source text of the expression, so the test
 * can fail loudly instead of silently skipping a channel it could not read.
 */
import ts from 'typescript'
import * as path from 'path'

/** Repo-relative POSIX path -> file text. */
export type SourceMap = Record<string, string>

export type MainKind = 'handle' | 'on'
export type PreloadKind = 'invoke' | 'send' | 'subscribe'

export interface ChannelUse<K extends string> {
  /** null when the name could not be resolved statically. */
  channel: string | null
  kind: K
  file: string
  line: number
  /** Source text of the channel argument (for messages about unresolved names). */
  expr: string
}

export interface Member {
  name: string
  optional: boolean
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
}

function stripWrappers(e: ts.Expression): ts.Expression {
  let cur = e
  for (;;) {
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) {
      cur = cur.expression
    } else return cur
  }
}

// ─── Constant resolution ──────────────────────────────────────────────────────

class Resolver {
  private parsed = new Map<string, ts.SourceFile>()
  constructor(private files: SourceMap) {}

  sf(file: string): ts.SourceFile | null {
    const hit = this.parsed.get(file)
    if (hit) return hit
    const text = this.files[file]
    if (text === undefined) return null
    const sf = parse(file, text)
    this.parsed.set(file, sf)
    return sf
  }

  private moduleFile(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
    for (const cand of [base + '.ts', base + '/index.ts', base]) if (cand in this.files) return cand
    return null
  }

  /** Top-level `const NAME = <init>` of a file, or null. */
  private topConst(file: string, name: string): ts.Expression | null {
    const sf = this.sf(file)
    if (!sf) return null
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return d.initializer
      }
    }
    return null
  }

  /** The initializer of a const, in this file or followed through named imports. */
  private constInit(file: string, name: string, depth: number): { file: string; init: ts.Expression } | null {
    if (depth > 6) return null
    const init = this.topConst(file, name)
    if (init) return { file, init }
    const sf = this.sf(file)
    if (!sf) return null
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
      const nb = st.importClause?.namedBindings
      if (!nb || !ts.isNamedImports(nb)) continue
      for (const el of nb.elements) {
        if (el.name.text !== name) continue
        const target = this.moduleFile(file, st.moduleSpecifier.text)
        if (!target) return null
        return this.constInit(target, (el.propertyName ?? el.name).text, depth + 1)
      }
    }
    return null
  }

  /** Static string value of an expression, or null when it is not one. */
  value(file: string, e: ts.Expression, depth = 0): string | null {
    if (depth > 6) return null
    const x = stripWrappers(e)
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return x.text
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = this.value(file, x.left, depth + 1)
      const b = this.value(file, x.right, depth + 1)
      return a !== null && b !== null ? a + b : null
    }
    if (ts.isIdentifier(x)) {
      const c = this.constInit(file, x.text, depth + 1)
      return c ? this.value(c.file, c.init, depth + 1) : null
    }
    if (ts.isPropertyAccessExpression(x) && ts.isIdentifier(x.expression)) {
      const obj = this.constInit(file, x.expression.text, depth + 1)
      const o = obj ? stripWrappers(obj.init) : null
      if (obj && o && ts.isObjectLiteralExpression(o)) {
        for (const p of o.properties) {
          if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === x.name.text) {
            return this.value(obj.file, p.initializer, depth + 1)
          }
        }
      }
    }
    return null
  }
}

function isCallOn(node: ts.Node, object: string, methods: string[]): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === object &&
    methods.includes(node.expression.name.text)
  )
}

function walk(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (c) => walk(c, visit))
}

// ─── Main side ────────────────────────────────────────────────────────────────

export interface MainScan {
  registrations: ChannelUse<MainKind>[]
  /**
   * Every string a main file contains outside a registration's channel argument. Main sends
   * through helpers that take the channel as a variable (send, sendToMainWindow, sendToPet…),
   * so "a literal with this name appears somewhere in main" is the reliable form of
   * "main sends this channel".
   */
  literals: Set<string>
}

export function scanMain(files: SourceMap): MainScan {
  const r = new Resolver(files)
  const registrations: ChannelUse<MainKind>[] = []
  const literals = new Set<string>()
  for (const file of Object.keys(files)) {
    const sf = r.sf(file)!
    const skip = new Set<ts.Node>()
    walk(sf, (n) => {
      if (isCallOn(n, 'ipcMain', ['handle', 'handleOnce', 'on', 'once']) && n.arguments.length > 0) {
        const arg = n.arguments[0]
        skip.add(arg)
        const m = n.expression.name.text
        registrations.push({
          channel: r.value(file, arg),
          kind: m === 'handle' || m === 'handleOnce' ? 'handle' : 'on',
          file,
          line: lineOf(sf, n),
          expr: arg.getText(sf)
        })
      }
    })
    walk(sf, (n) => {
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !skip.has(n)) literals.add(n.text)
    })
  }
  return { registrations, literals }
}

// ─── Preload side ─────────────────────────────────────────────────────────────

export function scanPreload(file: string, text: string, extra: SourceMap = {}): ChannelUse<PreloadKind>[] {
  const files = { ...extra, [file]: text }
  const r = new Resolver(files)
  const sf = r.sf(file)!
  const out: ChannelUse<PreloadKind>[] = []
  walk(sf, (n) => {
    if (!isCallOn(n, 'ipcRenderer', ['invoke', 'send', 'on', 'once']) || n.arguments.length === 0) return
    const m = n.expression.name.text
    const arg = n.arguments[0]
    out.push({
      channel: r.value(file, arg),
      kind: m === 'invoke' ? 'invoke' : m === 'send' ? 'send' : 'subscribe',
      file,
      line: lineOf(sf, n),
      expr: arg.getText(sf)
    })
  })
  return out
}

/** Names of every `ipcRenderer.<x>` method the preload calls (to notice sendSync, sendTo, etc.). */
export function preloadIpcMethods(text: string): Set<string> {
  const sf = parse('preload.ts', text)
  const out = new Set<string>()
  walk(sf, (n) => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'ipcRenderer') {
      out.add(n.name.text)
    }
  })
  return out
}

/** Keys of the object literal given to `contextBridge.exposeInMainWorld(name, { ... })`. */
export function exposedMembers(text: string): Member[] | null {
  const sf = parse('preload.ts', text)
  let found: Member[] | null = null
  walk(sf, (n) => {
    if (!isCallOn(n, 'contextBridge', ['exposeInMainWorld']) || n.arguments.length < 2) return
    const obj = stripWrappers(n.arguments[1])
    if (!ts.isObjectLiteralExpression(obj)) return
    found = []
    for (const p of obj.properties) {
      if (ts.isSpreadAssignment(p)) {
        found.push({ name: `...${p.expression.getText(sf)}`, optional: false })
      } else if (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) {
        found.push({ name: p.name.text, optional: false })
      } else {
        found.push({ name: `<computed ${p.name?.getText(sf) ?? '?'}>`, optional: false })
      }
    }
  })
  return found
}

/** Members of `interface <name> { ... }` (own members only; `extends` is reported separately). */
export function interfaceMembers(text: string, name: string): { members: Member[]; extendsOther: boolean } | null {
  const sf = parse('contract.ts', text)
  for (const st of sf.statements) {
    if (ts.isInterfaceDeclaration(st) && st.name.text === name) {
      const members: Member[] = []
      for (const m of st.members) {
        if (m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))) {
          members.push({ name: m.name.text, optional: !!m.questionToken })
        } else {
          members.push({ name: `<computed ${m.name?.getText(sf) ?? 'signature'}>`, optional: false })
        }
      }
      return { members, extendsOther: !!st.heritageClauses?.length }
    }
  }
  return null
}
