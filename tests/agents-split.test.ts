// tests/agents-split.test.ts — P1-8 (PR-13) global AGENTS.md split contract.
//
// This test is repository-only: it reads the checked-in split mapping, the frozen
// orchestrator card, and the common card. It intentionally does NOT read
// ~/.config/opencode/AGENTS.md — the live file is owner-owned and applied after
// merge; CI must stay hermetic.
//
// Covered:
//   1. Appendix K mapping completeness: every row, exactly once, with one of the
//      two allowed destinations (Shared / Orchestrator) and the exact expected set.
//   2. Orchestrator card coverage: every moved rule named by P1-8 has a stable
//      marker in gate-card/orchestrator-profile-v2.txt.
//   3. No duplication: the card does not repeat the common card's shared-only
//      enforcement/safety sentences, and it does not claim that skill bodies are
//      included (profiles.orchestrator.skills is false on the owner host).
//   4. The R7 language sentence is present verbatim in the split document (and the
//      shared common card already carries the same rule).
//   5. The owner apply checklist exists and mentions the live-file, probe, and
//      rollback steps.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const REPO = path.resolve(import.meta.dir, "..")
const SPLIT_FILE = path.join(REPO, "docs", "AGENTS-SPLIT.md")
const ORCH_FILE = path.join(REPO, "gate-card", "orchestrator-profile-v2.txt")
const CARD_FILE = path.join(REPO, "gate-card", "common-card-v2.txt")

const SPLIT = readFileSync(SPLIT_FILE, "utf8")
const ORCH = readFileSync(ORCH_FILE, "utf8")
const CARD = readFileSync(CARD_FILE, "utf8")

const R7 =
  "think and work in English; owner-facing chat in Russian; code/reports/docs in English"

// Appendix K: the split document must reproduce this same set exactly (row order is
// not asserted); a row added, removed, duplicated, or re-destined fails the test.
const APPENDIX_K = [
  ["SCOPE AND RUNTIME: provider/model/transport-agnostic; use only exposed tools; no invented capabilities", "Shared"],
  ["ROLE: senior software engineering agent, production quality, verified", "Shared"],
  ["INSTRUCTION PRIORITY: the 7-level precedence", "Shared"],
  ["BEFORE YOU START: session-start `MEMORY.md` read, `tasks/todo.md`, orchestration preflight", "Orchestrator"],
  ["BEFORE YOU START: project `AGENTS.md` and `git status` before edits", "Shared"],
  ["INFORMATION ROUTING: project conventions/tasks routing table", "Shared"],
  ["INFORMATION ROUTING: memory index/topics lookup duty", "Orchestrator"],
  ["P0 MUST 1: understand before editing", "Shared"],
  ["P0 MUST 2: minimal coherent changes", "Shared"],
  ["P0 MUST 3: verify external/current facts", "Shared"],
  ["P0 MUST 4: strictest quality gate", "Shared"],
  ["P0 MUST 5: prove claims", "Shared"],
  ["P0 MUST 6: finish the requested task", "Shared"],
  ["P0 MUST 7a: use skills/MCP proportionately", "Shared"],
  ["P0 MUST 7b: subagent dispatch, one focused task, specialized agents", "Orchestrator"],
  ["P0 MUST 8: referenced files/resources exist", "Shared"],
  ["P0 MUST 9: fail loudly", "Shared"],
  ["P0 MUST 10: Z.AI Vision routing", "Shared"],
  ["P0 MUST 11a: mandatory global-memory consultation/read duty", "Orchestrator"],
  ["P0 MUST 11b: supersede/entry-format memory semantics", "Shared"],
  ["P0 MUST NOT 1: no fake/mocked success", "Shared"],
  ["P0 MUST NOT 2: no swallowed failures", "Shared"],
  ["P0 MUST NOT 3: no invented capabilities", "Shared"],
  ["P0 MUST NOT 4: no destructive git/deploy/publish without authorization", "Shared"],
  ["P0 MUST NOT 5a: no stash without yes; no deploy without the word", "Shared"],
  ["P0 MUST NOT 5b: accepted-fix branch→PR→squash→fast-forward pipeline", "Orchestrator"],
  ["P0 MUST NOT 6: no secrets in output/commits", "Shared"],
  ["P0 MUST NOT 7: no blind third-party code/assets", "Shared"],
  ["P0 MUST NOT 8: no invented scope", "Shared"],
  ["P0 MUST NOT 9: don't drop user fields/settings", "Shared"],
  ["P0 MUST NOT 10: no config fallback chains", "Shared"],
  ["P0 MUST NOT 11: no fabricated security findings", "Shared"],
  [
    "PLANNING AND EXECUTION: plan mode, explore/plan/implement/review/verify/report, plans encode skill/MCP routing",
    "Orchestrator",
  ],
  [
    "RESEARCH AND TOOL DISCIPLINE: Exa/Context7/primary sources, citations, search scaling, current date, browser structure, Vision, named MCP routing",
    "Shared",
  ],
  ["Z.AI VISION MCP: mandatory visual routing, tool table, workflows, provenance", "Shared"],
  [
    "QUALITY GATE: stack detection, docker runtime, deployed artifact, cleanup, strict flags, zero errors, runtime checks, record checks",
    "Shared",
  ],
  [
    "USER STACK PREFERENCES: uv/bun/mago, post-quantum, distroless, README, loopback APIs, no pinning",
    "Shared",
  ],
  [
    "REPOSITORY, DEPENDENCIES, APPROVALS: git status, minimal changes, dependency approval, permissions, privileged approvals",
    "Shared",
  ],
  [
    "COMMUNICATION AND BEHAVIOR: directness, one question, no estimates, formatting, no promises, mistakes, report format, provenance",
    "Shared",
  ],
  ["COMMUNICATION AND BEHAVIOR: language sentence", "Shared"],
  [
    "SUBAGENTS AND CONTEXT MANAGEMENT: dispatch, one task per subagent, context compaction policy",
    "Orchestrator",
  ],
  ["MEMORY: storage layout, entry format, supersede semantics, no-write, no Claude-path, no secrets", "Shared"],
  ["MEMORY: mandatory global consultation/read duty", "Orchestrator"],
  ["SKILL/MCP/SUBAGENT ROUTING: skill/MCP/visual/frontend routing rows", "Shared"],
  ["SKILL/MCP/SUBAGENT ROUTING: subagent selection and dispatch rules", "Orchestrator"],
  ["FOLDED RULES: frontend skills/references, external facts, browser evidence", "Shared"],
  ["FOLDED RULES: subagent selection/routing", "Orchestrator"],
  ["FRONTEND REFERENCE WORKFLOW: references, skills, browser/Vision, licensing", "Shared"],
] as const

// P1-8 moved rules → the stable marker the orchestrator card must carry.
const MOVED_RULES = [
  ["controller role", "Controller role:"],
  ["one fresh session", "one fresh session per new task"],
  ["never implement", "never implement by hand"],
  ["dispatch policy", "one focused task per subagent"],
  ["specialized agents", "narrowest specialist"],
  ["report verification", "verify each report against git status and real output"],
  ["process-skill orchestration", "brainstorming, grilling, build-with-exa, and context7-mcp"],
  ["plan routing", "explore → plan → implement → review → verify → report"],
  ["plan routing encodings", "encodes its skill, MCP, and subagent routing"],
  ["subagent context management", "on compaction preserve"],
  ["commit pipeline", "branch off origin/main"],
  ["commit pipeline verify", "verify MERGED"],
  ["memory consultation duty", "MEMORY.md in full"],
  ["memory routing duty", "memory/topics/* and memory/projects/<project>.md"],
] as const

// Sentences that belong to the shared common card; the orchestrator card must not
// repeat them (the split's one-destination rule).
const SHARED_ONLY = [
  "never push main",
  "no stash",
  "kill by exact PID",
  "no estimates",
  "Z.AI Vision",
  "CloakBrowser",
  "owner-facing chat",
  "Dispatch gate",
] as const

type Row = { source: string; destination: string; note: string }

// Strip list numbering and bracketed card tags from the start of a line. This
// must happen BEFORE splitting on sentence punctuation: the period in "1." and
// the tag in "1. [runtime] X." would otherwise split the prefix off mid-line and
// leave the tag glued to the sentence, so the same rule would normalize
// differently in a tagless card.
function stripLead(line: string): string {
  let out = line
  let previous = ""
  while (out !== previous) {
    previous = out
    out = out.replace(/^\s*\d+[.)]\s*/, "").replace(/^(?:\[[^\]]+\]\s*)+/, "")
  }
  return out
}

// Sentence-ish units for the no-duplication guard: strip list numbering and card
// tags first, then split on line breaks, periods, and semicolons, and ignore
// fragments shorter than four words (they are too generic to identify a
// duplicated rule).
function sentences(text: string): string[] {
  return text
    .split("\n")
    .map(stripLead)
    .flatMap((line) => line.split(/(?<=[.;])\s+/))
    .map((sentence) => sentence.toLowerCase().replace(/\s+/g, " ").trim())
    .filter((sentence) => sentence.split(" ").length >= 4)
}

function mappingRows(): Row[] {
  const heading = "## Appendix K mapping"
  const start = SPLIT.indexOf(heading)
  if (start < 0) throw new Error("docs/AGENTS-SPLIT.md is missing the '## Appendix K mapping' section")
  const rest = SPLIT.slice(start + heading.length)
  const end = rest.search(/^## /m)
  const block = end < 0 ? rest : rest.slice(0, end)
  const rows: Row[] = []
  for (const line of block.split("\n")) {
    if (!line.startsWith("|")) continue
    if (/^\|\s*:?-+/.test(line)) continue
    if (line.trim().startsWith("| Current global rule")) continue
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim())
    if (cells.length < 2) continue
    rows.push({ source: cells[0]!, destination: cells[1]!, note: cells[2] ?? "" })
  }
  return rows
}

describe("Appendix K mapping table", () => {
  test("every Appendix K row appears exactly once with the exact destination", () => {
    const rows = mappingRows()
    expect(rows).toHaveLength(APPENDIX_K.length)

    const expected = new Map(APPENDIX_K.map(([source, destination]) => [source, destination]))
    const seen = new Set<string>()
    for (const row of rows) {
      expect(expected.has(row.source), `unexpected mapping row: ${row.source}`).toBeTrue()
      expect(seen.has(row.source), `duplicate mapping row: ${row.source}`).toBeFalse()
      expect(row.destination, `destination for: ${row.source}`).toBe(expected.get(row.source)!)
      seen.add(row.source)
    }
    expect(seen.size).toBe(APPENDIX_K.length)
  })

  test("destinations are only Shared or Orchestrator, with the expected 38/10 split", () => {
    const rows = mappingRows()
    for (const row of rows) {
      expect(["Shared", "Orchestrator"], `bad destination for: ${row.source}`).toContain(row.destination)
    }
    const orchestrator = rows.filter((row) => row.destination === "Orchestrator")
    const shared = rows.filter((row) => row.destination === "Shared")
    expect(shared).toHaveLength(38)
    expect(orchestrator).toHaveLength(10)
    expect(orchestrator.map((row) => row.source)).toEqual([
      "BEFORE YOU START: session-start `MEMORY.md` read, `tasks/todo.md`, orchestration preflight",
      "INFORMATION ROUTING: memory index/topics lookup duty",
      "P0 MUST 7b: subagent dispatch, one focused task, specialized agents",
      "P0 MUST 11a: mandatory global-memory consultation/read duty",
      "P0 MUST NOT 5b: accepted-fix branch→PR→squash→fast-forward pipeline",
      "PLANNING AND EXECUTION: plan mode, explore/plan/implement/review/verify/report, plans encode skill/MCP routing",
      "SUBAGENTS AND CONTEXT MANAGEMENT: dispatch, one task per subagent, context compaction policy",
      "MEMORY: mandatory global consultation/read duty",
      "SKILL/MCP/SUBAGENT ROUTING: subagent selection and dispatch rules",
      "FOLDED RULES: subagent selection/routing",
    ])
  })

  test("the document states the one-destination rule and names both destinations", () => {
    expect(SPLIT).toContain("exactly one destination")
    expect(SPLIT).toContain("no sentence appears in both")
    expect(SPLIT).toContain("`~/.config/opencode/AGENTS.md`")
    expect(SPLIT).toContain("gate-card/orchestrator-profile-v2.txt")
    // The routing table's domain→subagent lookup column stays in the shared file; only
    // the dispatch/selection bullets move to the orchestrator card.
    expect(SPLIT).toContain("the routing table and its `Preferred subagents` column stay in the shared file")
  })
})

describe("orchestrator card coverage", () => {
  test("carries every P1-8 moved-rule marker", () => {
    for (const [rule, marker] of MOVED_RULES) {
      expect(ORCH.includes(marker), `${rule}: missing marker "${marker}"`).toBeTrue()
    }
  })

  test("is the orchestrator profile and does not include skill bodies", () => {
    expect(ORCH.split("\n")[0]).toStartWith("[runtime] orchestrator profile")
    expect(ORCH.toLowerCase()).toContain("this card does not include skill bodies")
    expect(ORCH.toLowerCase()).not.toMatch(/skill bodies (are )?included/)
    expect(ORCH).not.toContain("included in this monolith")
  })

  test("does not duplicate shared-only common-card rules", () => {
    for (const phrase of SHARED_ONLY) {
      expect(ORCH.includes(phrase), `orchestrator card repeats shared rule: ${phrase}`).toBeFalse()
    }
  })

  test("no normalized sentence appears in both cards", () => {
    const shared = new Set(sentences(CARD))
    const duplicated = sentences(ORCH).filter((sentence) => shared.has(sentence))
    expect(duplicated, `duplicated shared sentence(s): ${duplicated.join(" | ")}`).toEqual([])
  })

  test("the normalizer equates numbered, tagged, and plain forms", () => {
    const tagged = sentences("1. [runtime] This is a shared rule.")
    const plain = sentences("This is a shared rule.")
    expect(tagged).toEqual(["this is a shared rule."])
    expect(plain).toEqual(tagged)
    const shared = new Set(plain)
    expect(tagged.filter((unit) => shared.has(unit))).toEqual(["this is a shared rule."])
  })

  test("the shared card carries R7; the orchestrator card does not duplicate it", () => {
    expect(CARD).toContain(R7)
    expect(ORCH).not.toContain(R7)
  })
})

describe("R7 language rule", () => {
  test("the split document states the exact R7 sentence", () => {
    expect(SPLIT).toContain(R7)
  })

  test("the shared destination for the old language sentence is R7", () => {
    const rows = mappingRows()
    const language = rows.find((row) => row.source === "COMMUNICATION AND BEHAVIOR: language sentence")
    expect(language).toBeDefined()
    expect(language!.destination).toBe("Shared")
    expect(language!.note).toContain("R7")
  })
})

describe("owner apply checklist", () => {
  test("names the live file, the preconditions, the probe, and the rollback", () => {
    expect(SPLIT).toContain("## Owner apply checklist")
    expect(SPLIT).toContain("profiles.orchestrator.card")
    expect(SPLIT).toContain("scripts/probe-profile.sh")
    expect(SPLIT).toContain("backup")
    expect(SPLIT).toContain("Rollback")
    expect(SPLIT).toContain("post-merge")
    // The checklist must not be presented as already applied.
    expect(SPLIT).toContain("owner-owned")
    // P0 MUST 11 is split: the live rule keeps only the supersede sentence (11b), and
    // the consultation clause moves to the orchestrator card (11a).
    expect(SPLIT).toContain("P0 MUST 11a: mandatory global-memory consultation/read duty")
    expect(SPLIT).toContain("P0 MUST 11b: supersede/entry-format memory semantics")
    expect(SPLIT).toContain(
      "11. **Keep memory live.** When the user revises a decision, supersede the stored entry instead of appending a duplicate (see MEMORY).",
    )
  })

  test("confirms card injection before the shared file removes the moved rules", () => {
    const confirm = SPLIT.indexOf("Confirm the orchestrator card is actually injected")
    const apply = SPLIT.indexOf("Apply the Shared shape above")
    expect(confirm).toBeGreaterThan(-1)
    expect(apply).toBeGreaterThan(-1)
    expect(confirm).toBeLessThan(apply)
    expect(SPLIT).toContain("monolith:")
    expect(SPLIT).toContain("degradation problem")
  })
})
