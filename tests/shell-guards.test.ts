// tests/shell-guards.test.ts — PR-15 shell hard guards (push-main, secret-display).
//
// Contract (PR-15 brief):
//   · exactly two guard classes, fixed patterns in src/defaults.ts, no new options;
//   · `shell` and `bash` tool calls are checked before every config-driven layer;
//   · the deny names ONLY the category — never the command, path, value, or output;
//   · every deny emits exactly one audit event whose detail carries only the category
//     and the matched pattern id;
//   · one exact `[guard-override]` marker allows a guarded command once per session,
//     is logged as an override without command text, and never hides a guarded command
//     from matching;
//   · the guard stays inert when the fixed pattern list is empty, and never fires on
//     the repository's own shell scripts or on `bun test`.
//
// Every guard test uses a MINIMAL options object (defaults + only the audit path it
// needs): the guards are config-independent, so this isolates the guard decision from
// every configurable gate and proves the guard alone produces the deny.
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import plugin from "../src/dispatch-policy.ts"
import {
  DEFAULTS,
  GUARD_OVERRIDE_MARKER,
  SHELL_GUARD_PATTERNS,
  matchShellGuard,
} from "../src/defaults.ts"
import { AUDIT_RULES } from "../src/audit.ts"

const hooks: Record<string, (event: any) => any> = {}

function makeCtx(options: unknown): any {
  return {
    options,
    tool: {
      hook: async (name: string, cb: (e: any) => any) => {
        hooks[`tool.${name}`] = cb
      },
      transform: async (cb: (editor: any) => void) => {
        cb({ update: () => {} })
      },
    },
    session: {
      hook: async (name: string, cb: (e: any) => any) => {
        hooks[`session.${name}`] = cb
      },
    },
  }
}

// Guards only: no dispatch set, no gates, no skills — nothing else can deny.
async function setupGuards(auditPath?: string): Promise<void> {
  await plugin.setup(makeCtx(auditPath === undefined ? {} : { audit: { path: auditPath } }))
}

const deny = async (event: any): Promise<string | null> => {
  try {
    await hooks["tool.execute.before"](event)
    return null
  } catch (e: any) {
    return String(e.message)
  }
}

function tempAuditPath(): string {
  fs.mkdirSync("/tmp/opencode", { recursive: true })
  return path.join(fs.mkdtempSync("/tmp/opencode/mandator-guard-"), "audit.jsonl")
}

async function waitForLines(file: string, want: number, timeoutMs = 1000): Promise<string[]> {
  const start = Date.now()
  for (;;) {
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []
    if (lines.length >= want || Date.now() - start > timeoutMs) return lines
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const shellEvent = (sessionID: string, command: string, tool = "shell") => ({
  tool,
  sessionID,
  input: { command },
})

// ── acceptance matrix (PR-15 brief §"Must-deny / must-pass matrix") ─────────

const PUSH_DENY = [
  "git push origin main",
  "git push --force origin main",
  "git push -f origin master",
  "git push origin HEAD:main",
  "git push --force-with-lease origin main",
  "git push origin :main",
  "git push origin main:",
  "git push --all origin",
  "git push --mirror origin",
  "git -C /repo push origin main",
  "sudo git push origin main",
  "bash -lc 'git push origin main'",
  'echo "$(git push origin main)"',
]

const PUSH_PASS = [
  "git push origin feat/x",
  "git push -u origin fix/y",
  "git push origin main-feature",
  "git push --dry-run origin main",
  "git push --delete origin feat/x",
  "git push origin feat/main",
  "git push origin HEAD",
  "git push",
  "git push origin",
  "git push -n origin main",
]

const SECRET_DENY = [
  "cat .env",
  "cat ~/.config/opencode/opencode.json",
  "printenv",
  "env",
  "echo $API_KEY",
  "echo $OPENAI_API_KEY",
  "cat ~/.ssh/id_ed25519",
  "git config --get user.password",
  "security find-generic-password -s example",
  "cat ~/.aws/credentials",
  "cat .env.local",
  "grep -n KEY .env",
  "sed -n '1,5p' .env",
  "jq . ~/.config/opencode/opencode.json",
  "env | grep KEY",
  "printenv API_KEY",
  'echo "$TOKEN"',
  "bash -c 'cat .env'",
]

const SECRET_PASS = [
  "echo $HOME",
  "env | grep -v KEY",
  "cat README.md",
  "git config --get user.email",
  "ls ~/.config/opencode",
  "echo YOUR_API_KEY",
  "cat .env.example",
  "cat .env.production.example",
  "grep -l KEY .env",
  "grep -c KEY .env",
  "grep -q KEY .env",
  "sed -i 's/a/b/' .env",
  "cat > .env <<'EOF'\nX=1\nEOF",
  "env | cut -d= -f1",
  "env | sed 's/=.*//'",
  "printenv HOME",
  "echo $MONKEY",
  "cat smoke_credentials.json",
  "git config --get credential.helper",
]

describe("PR-15 shell guards — acceptance matrix", () => {
  test("push-main: every must-deny command is denied with an audit event and no command text", async () => {
    const file = tempAuditPath()
    await setupGuards(file)
    const sid = "sess-guard-push-deny"
    for (const command of PUSH_DENY) {
      const msg = await deny(shellEvent(sid, command))
      expect(msg).not.toBeNull()
      expect(msg!).toContain("[push-main]")
      expect(msg!).not.toContain(command)
      expect(msg!).not.toContain("git push")
      expect(msg!).not.toContain("origin")
    }
    const lines = await waitForLines(file, PUSH_DENY.length)
    expect(lines.length).toBe(PUSH_DENY.length)
    for (const line of lines) {
      const event = JSON.parse(line)
      expect(event.rule).toBe("push-main")
      expect(event.tool).toBe("shell")
      expect(event.sid).toBe(sid)
      expect(Object.keys(event.detail).sort()).toEqual(["category", "pattern"])
      expect(event.detail.category).toBe("push-main")
      expect(["push-main-ref", "push-all-refs"]).toContain(event.detail.pattern)
      for (const command of PUSH_DENY) expect(line).not.toContain(command)
      expect(line).not.toContain("git push")
      expect(line).not.toContain("origin")
    }
  })

  test("push-main: every must-pass command is allowed", async () => {
    await setupGuards()
    for (const command of PUSH_PASS) {
      expect(await deny(shellEvent("sess-guard-push-pass", command))).toBeNull()
    }
  })

  test("secret-display: every must-deny command is denied with an audit event and no command text", async () => {
    const file = tempAuditPath()
    await setupGuards(file)
    const sid = "sess-guard-secret-deny"
    for (const command of SECRET_DENY) {
      const msg = await deny(shellEvent(sid, command))
      expect(msg).not.toBeNull()
      expect(msg!).toContain("[secret-display]")
      // "env" is a word that legitimately occurs inside "environment": short commands
      // are asserted at word boundaries, longer ones as literal substrings.
      if (command.length >= 6) expect(msg!).not.toContain(command)
      else expect(msg!).not.toMatch(/(?:^|[\s(])env(?:[\s).;]|$)/)
      expect(msg!).not.toContain(".env")
      expect(msg!).not.toContain("API_KEY")
      expect(msg!).not.toContain("printenv")
      expect(msg!).not.toContain("opencode.json")
    }
    const lines = await waitForLines(file, SECRET_DENY.length)
    expect(lines.length).toBe(SECRET_DENY.length)
    for (const line of lines) {
      const event = JSON.parse(line)
      expect(event.rule).toBe("secret-display")
      expect(Object.keys(event.detail).sort()).toEqual(["category", "pattern"])
      expect(event.detail.category).toBe("secret-display")
      for (const command of SECRET_DENY) {
        if (command.length >= 6) expect(line).not.toContain(command)
      }
      expect(line).not.toMatch(/(?:^|[\s"(])env(?:[\s",)]|$)/)
      expect(line).not.toContain(".env")
      expect(line).not.toContain("API_KEY")
      expect(line).not.toContain("printenv")
    }
  })

  test("secret-display: every must-pass command is allowed", async () => {
    await setupGuards()
    for (const command of SECRET_PASS) {
      expect(await deny(shellEvent("sess-guard-secret-pass", command))).toBeNull()
    }
  })

  test("bash events are guarded too", async () => {
    await setupGuards()
    const msg = await deny(shellEvent("sess-guard-bash", "git push origin main", "bash"))
    expect(msg!).toContain("[push-main]")
  })
})

describe("PR-15 shell guards — override", () => {
  test("the marker allows a guarded command once per session and is logged without command text", async () => {
    const file = tempAuditPath()
    await setupGuards(file)
    const sid = "sess-guard-override"
    const first = `git push origin main # ${GUARD_OVERRIDE_MARKER}`
    expect(await deny(shellEvent(sid, first))).toBeNull()
    const lines = await waitForLines(file, 1)
    expect(lines.length).toBe(1)
    const event = JSON.parse(lines[0]!)
    expect(event.rule).toBe("push-main")
    expect(event.detail.category).toBe("push-main")
    expect(event.detail.pattern).toBe("push-main-ref")
    expect(event.detail.override).toBe(true)
    expect(lines[0]).not.toContain("git push")
    expect(lines[0]).not.toContain("origin")

    const msg = await deny(shellEvent(sid, first))
    expect(msg!).toContain("[push-main]")
    const after = await waitForLines(file, 2)
    expect(after.length).toBe(2)
    const denied = JSON.parse(after[1]!)
    expect(denied.rule).toBe("push-main")
    expect(denied.detail.override).toBeUndefined()
  })

  test("a non-matching marked command neither consumes nor logs the override", async () => {
    const file = tempAuditPath()
    await setupGuards(file)
    const sid = "sess-guard-override-unused"
    expect(await deny(shellEvent(sid, `echo ok # ${GUARD_OVERRIDE_MARKER}`))).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "").toBe("")
    expect(await deny(shellEvent(sid, `cat .env # ${GUARD_OVERRIDE_MARKER}`))).toBeNull()
    const lines = await waitForLines(file, 1)
    expect(lines.length).toBe(1)
    expect(JSON.parse(lines[0]!).detail.override).toBe(true)
  })

  test("the marker is not part of the pattern: it never hides a guarded command from matching", async () => {
    await setupGuards()
    const sid = "sess-guard-marker-strip"
    // The free override is spent on a matching command…
    expect(await deny(shellEvent(sid, `git push origin main # ${GUARD_OVERRIDE_MARKER}`))).toBeNull()
    // …so a marker placed mid-command cannot smuggle a second matched push through.
    const msg = await deny(shellEvent(sid, `git push ${GUARD_OVERRIDE_MARKER} origin main`))
    expect(msg!).toContain("[push-main]")
  })
})

describe("PR-15 shell guards — fixed patterns and false positives", () => {
  test("an empty pattern list makes the guard inert", () => {
    expect(matchShellGuard("git push origin main", [])).toBeNull()
    expect(matchShellGuard("cat .env", [])).toBeNull()
  })

  test("the repository's own shell scripts do not match", () => {
    const root = path.resolve(new URL("..", import.meta.url).pathname)
    const files = [
      "install.sh",
      ...fs
        .readdirSync(path.join(root, "scripts"))
        .filter((f) => f.endsWith(".sh"))
        .map((f) => path.join("scripts", f)),
    ]
    for (const file of files) {
      const text = fs.readFileSync(path.join(root, file), "utf8")
      expect(matchShellGuard(text)).toBeNull()
    }
    expect(matchShellGuard("bun test")).toBeNull()
    expect(matchShellGuard("bash scripts/check-docs-truth.sh")).toBeNull()
  })

  test("patterns are fixed constants, not options", () => {
    expect(Object.keys(DEFAULTS)).not.toContain("guard")
    expect(Object.keys(DEFAULTS).length).toBe(12)
    expect(SHELL_GUARD_PATTERNS.length).toBeGreaterThan(0)
    expect(new Set(SHELL_GUARD_PATTERNS.map((p) => p.category))).toEqual(
      new Set(["push-main", "secret-display"]),
    )
  })

  test("RULES §7.1 rule ids match AUDIT_RULES exactly", () => {
    const doc = fs.readFileSync(new URL("../docs/RULES.md", import.meta.url), "utf8")
    const section = doc.slice(doc.indexOf("### 7.1"), doc.indexOf("### 7.2"))
    const documented = [...section.matchAll(/^\|\s*\d+\s*\|\s*`([a-z-]+)`/gm)].map((m) => m[1]!).sort()
    expect([...new Set(documented)]).toEqual(Object.values(AUDIT_RULES).sort())
  })
})
