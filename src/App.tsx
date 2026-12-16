/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import {useState} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  Database,
  GitBranch,
  Globe,
  HardDrive,
  Layers,
  Lock,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';

const GITHUB_URL = 'https://github.com/PeepSick/context-anything';
const WEBSITE_URL = 'https://contextanything.com';

const CLI = `node cli.mjs`;

const installCommands = `git clone ${GITHUB_URL}.git
cd context-anything/usb-context-bridge

# 1. Check your local environment
${CLI} doctor

# 2. Create a local project context and save a checkpoint
${CLI} init --name "My Project" --repo .
${CLI} checkpoint my-project --agent claude-code --next "Ship the next step"

# 3. Hand off to another agent, then resume where you left off
${CLI} handoff my-project --to codex
${CLI} resume my-project --format prompt`;

const installStandalone = `# Or build the verified standalone package
node setup.mjs
cd context-anything
node cli.mjs doctor
node server.mjs
# In a second terminal, get the local dashboard pairing code:
node cli.mjs token`;

const features = [
  {
    icon: Database,
    title: 'Local project record on your machine',
    body: 'Projects, active tasks, decisions, blockers, and checkpoints live in isolated local JSON files with 0600 permissions. Your context belongs to you, not your AI provider.',
  },
  {
    icon: RefreshCw,
    title: 'Checkpoint. Switch. Resume.',
    body: 'Capture a verified checkpoint before you hit a quota limit, close a session, or switch providers. Recover on any supported agent without re-explaining your work.',
  },
  {
    icon: GitBranch,
    title: 'Portable, integrity-checked handoffs',
    body: 'Export compact prompts, Markdown, or canonical JSON packages with SHA-256 verification. Imports validate schema, depth, expiration, and prototype-pollution keys.',
  },
  {
    icon: ShieldCheck,
    title: 'Secret-aware by design',
    body: 'Built-in scanning keeps API keys, tokens, and passwords out of context exports, CLI output, MCP responses, and browser exports without echoing secret values.',
  },
  {
    icon: Monitor,
    title: 'CLI, MCP, and a local dashboard',
    body: 'Use the same context engine from your terminal, an MCP stdio server, or an authenticated loopback dashboard. No mandatory daemon, cloud account, or telemetry.',
  },
  {
    icon: Layers,
    title: 'Works with your agents',
    body: 'Designed for Claude Code, Codex, Cursor, Gemini CLI, VS Code, Windsurf, Continue, Aider, OpenCode, and web chat sessions. Advisory rule files included.',
  },
];

const steps = [
  {
    number: '01',
    title: 'Checkpoint',
    body: 'Save the objective, next action, decisions, blockers, and Git state before switching agents.',
    command: 'context-anything checkpoint my-app --agent claude-code --next "Ship auth middleware"',
  },
  {
    number: '02',
    title: 'Handoff',
    body: 'Produce a compact prompt, Markdown brief, or verified JSON package scoped to the next agent.',
    command: 'ctxa handoff my-app --to codex',
  },
  {
    number: '03',
    title: 'Resume',
    body: 'Continue in the new agent with the recorded working context, then checkpoint again as work progresses.',
    command: 'context-anything resume my-app --format prompt',
  },
];

const terminalLines = [
  {prompt: true, text: 'context-anything doctor'},
  {prompt: false, text: 'Context Anything Doctor v0.3.0'},
  {prompt: false, muted: true, text: 'Node.js: v22 (LTS recommended) · local data directory ready'},
  {prompt: true, text: 'context-anything checkpoint my-app --agent claude-code --next "Ship auth middleware"'},
  {prompt: false, accent: true, text: 'Checkpoint saved · SHA-256 verified'},
  {prompt: true, text: 'context-anything resume my-app --format prompt'},
  {prompt: false, muted: true, text: '[CONTEXT ANYTHING — HANDOFF] · local-first · resume-ready'},
];

function CodeBlock({code, label, onCopy, copied}: {code: string; label: string; onCopy: () => void; copied: boolean}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-700/70 bg-[#080d18] shadow-2xl shadow-sky-950/30">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-400">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-400/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-300/80" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
          <span className="ml-2 font-mono text-[11px] uppercase tracking-wider text-slate-500">{label}</span>
        </div>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-sky-500/60 hover:text-white"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words p-4 text-[12px] leading-relaxed text-slate-200 sm:p-5 sm:text-[13px]">
        <code className="font-mono">{code}</code>
      </pre>
    </div>
  );
}

export default function App() {
  const [copiedBlock, setCopiedBlock] = useState<string | null>(null);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlock(id);
      window.setTimeout(() => setCopiedBlock((current) => (current === id ? null : current)), 1800);
    } catch {
      setCopiedBlock(null);
    }
  }

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#070b14] text-slate-100 antialiased selection:bg-sky-400/30 selection:text-white">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -top-40 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-sky-500/15 blur-[120px]" />
        <div className="absolute right-[-180px] top-[380px] h-[460px] w-[460px] rounded-full bg-indigo-500/15 blur-[110px]" />
        <div className="absolute bottom-[-200px] left-[-140px] h-[420px] w-[420px] rounded-full bg-cyan-400/10 blur-[110px]" />
        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.06)_1px,transparent_1px)] bg-[size:64px_64px] [mask-image:linear-gradient(to_bottom,black,transparent_78%)]" />
      </div>

      <header className="sticky top-0 z-50 border-b border-slate-800/70 bg-[#070b14]/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
          <a href="#top" className="flex items-center" aria-label="Context Anything home">
            <img src="/logo.png" alt="Context Anything" className="h-10 w-auto" />
          </a>
          <nav className="hidden items-center gap-7 text-sm text-slate-400 md:flex" aria-label="Main navigation">
            <a className="transition hover:text-white" href="#why">
              Why Context Anything
            </a>
            <a className="transition hover:text-white" href="#how">
              How it works
            </a>
            <a className="transition hover:text-white" href="#install">
              Install
            </a>
          </nav>
          <div className="flex items-center gap-2.5">
            <a
              href={WEBSITE_URL}
              className="hidden items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:text-white sm:inline-flex"
            >
              <Globe className="h-3.5 w-3.5" />
              contextanything.com
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-sky-500/60 hover:text-white"
            >
              GitHub
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="relative mx-auto grid max-w-6xl gap-12 px-5 pb-20 pt-16 sm:px-8 sm:pb-28 sm:pt-24 lg:grid-cols-[1.08fr_0.92fr] lg:items-center">
          <div>
            <div className="mb-6 inline-flex flex-wrap items-center gap-2 rounded-full border border-sky-400/25 bg-sky-400/[0.08] px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-sky-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]" />
              Free · Local-first · For AI agents
            </div>
            <h1 className="text-4xl font-bold leading-[1.06] tracking-[-0.04em] text-white sm:text-5xl lg:text-[3.15rem]">
              Context Anything Free{' '}
              <span className="mt-1 block bg-gradient-to-r from-sky-300 via-cyan-200 to-indigo-300 bg-clip-text text-transparent">
                — Switch Anything.
              </span>{' '}
              <span className="block">Continue Everything.</span>
            </h1>
            <ul className="mt-6 grid gap-2.5 text-sm leading-relaxed text-slate-200 sm:text-base">
              {[
                'Context handoff between agents.',
                'Structured project memory and checkpoints.',
                'Local, offline, open source.',
                'CLI and MCP integration.',
                'Basic context compaction.',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <p className="mt-6 max-w-xl text-base leading-relaxed text-slate-300 sm:text-lg">
              Your context belongs to you. Move between AI agents, resume unfinished work and keep
              continuation prompts compact.
            </p>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-400 sm:text-base">
              Carry tasks, technical decisions, and verified Git checkpoints across Claude Code, Codex,
              Cursor, Gemini CLI, and any other agent.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a
                href="#install"
                className="inline-flex items-center gap-2 rounded-xl bg-sky-400 px-5 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/20 transition hover:bg-sky-300"
              >
                Install locally
                <ArrowRight className="h-4 w-4" />
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-5 py-3 text-sm font-semibold text-slate-100 transition hover:border-sky-500/60 hover:text-white"
              >
                View source on GitHub
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          </div>

          <div className="relative">
            <div className="absolute -inset-4 rounded-[28px] bg-gradient-to-tr from-sky-500/15 via-transparent to-indigo-500/15 blur-xl" />
            <div className="relative overflow-hidden rounded-2xl border border-slate-700/80 bg-[#080d18] shadow-2xl shadow-black/50">
              <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-300/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                </div>
                <span className="font-mono text-[11px] text-slate-500">local · context-anything</span>
              </div>
              <div className="space-y-2.5 p-4 font-mono text-[11.5px] leading-relaxed sm:p-5 sm:text-[12.5px]">
                {terminalLines.map((line, index) => (
                  <div key={index} className="flex gap-2">
                    {line.prompt ? (
                      <span className="shrink-0 text-sky-400">$</span>
                    ) : (
                      <span className="shrink-0 text-slate-700">·</span>
                    )}
                    <span
                      className={
                        line.prompt
                          ? 'text-slate-100'
                          : line.accent
                            ? 'text-emerald-300'
                            : line.muted
                              ? 'text-slate-500'
                              : 'text-slate-300'
                      }
                    >
                      {line.text}
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 bg-slate-950/60 px-4 py-3 text-[11px] text-slate-400 sm:px-5">
                <Terminal className="h-3.5 w-3.5 text-sky-400" />
                One engine across CLI, MCP stdio, and the authenticated local dashboard
              </div>
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2.5 text-center">
              {[
                {label: 'Runtime deps', value: '0'},
                {label: 'Storage', value: 'Local JSON'},
                {label: 'Transport', value: 'MCP + CLI'},
              ].map((stat) => (
                <div key={stat.label} className="rounded-xl border border-slate-800 bg-slate-900/50 px-2 py-3">
                  <div className="text-sm font-semibold text-white">{stat.value}</div>
                  <div className="mt-0.5 text-[10px] uppercase tracking-wider text-slate-500">{stat.label}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="why" className="relative mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">Built for the handoff</p>
            <h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
              Your work should outlive the chat window.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-slate-400 sm:text-base">
              Quota limits, crashes, context resets, and provider switches should not send you back to
              square one. Context Anything keeps the structure of your work portable and under your control.
            </p>
            <p className="mt-4 max-w-3xl text-sm leading-relaxed text-slate-400 sm:text-base">
              <span className="font-semibold text-slate-200">Free scope:</span> structured project memory —
              tasks, decisions, rules, checkpoints, and Git state you record explicitly. Raw conversation
              and file ingestion are deferred and not part of this release.
            </p>
          </div>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((feature) => (
              <div
                key={feature.title}
                className="group rounded-2xl border border-slate-800/90 bg-slate-900/40 p-5 transition hover:border-sky-500/35 hover:bg-slate-900/70"
              >
                <div className="mb-4 inline-flex rounded-xl border border-sky-400/20 bg-sky-400/10 p-2.5 text-sky-300">
                  <feature.icon className="h-5 w-5" />
                </div>
                <h3 className="text-base font-semibold text-white">{feature.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-400">{feature.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 max-w-3xl text-xs leading-relaxed text-slate-500 sm:text-sm">
            Estimated token metrics use a local characters / 4 approximation and can differ from a real model
            tokenizer. In our benchmark against provider-reported token counts from Claude Code (12 samples with
            Claude Haiku 5.5; a 4-sample Claude Sonnet 5.5 cross-check showed the same direction), it systematically
            underestimated real tokens: on average by 36% for pretty JSON, 35% for English prose, 43% for JavaScript
            code and 51% for Turkish (overall mean absolute error 41%, worst case 52%; real tokens were 1.4–2.1×
            the estimate in our measured samples). Reduction percentages reflect these estimated counts, not measured provider token usage
            or cost savings. `--max-chars` is enforced in characters, not estimated tokens; `approxTokens` is
            display-only, the 1.4–2.1× range applies only to our measured samples and is not a guaranteed upper
            bound, and the target model's actual context limit is your responsibility. If compaction leaves out a
            detail, the full project record is available through the{' '}
            <code className="font-mono text-slate-400">usb_context_get</code> MCP tool (or{' '}
            <code className="font-mono text-slate-400">context-anything export &lt;id&gt; --format json --full</code>{' '}
            in the CLI).
          </p>
        </section>

        <section id="how" className="relative mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <div className="rounded-3xl border border-slate-800/90 bg-gradient-to-br from-slate-900/70 via-[#0a1120] to-slate-950 p-6 sm:p-10">
            <div className="max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">Three moves</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Checkpoint. Handoff. Resume.
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-slate-400 sm:text-base">
                Keep the loop simple whether you are changing agents, moving between machines, or recovering
                after an interrupted session.
              </p>
            </div>
            <div className="mt-8 grid gap-4 lg:grid-cols-3">
              {steps.map((step) => (
                <div key={step.number} className="rounded-2xl border border-slate-800 bg-slate-950/50 p-5">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-semibold text-sky-400">{step.number}</span>
                    <HardDrive className="h-4 w-4 text-slate-600" />
                  </div>
                  <h3 className="mt-4 text-lg font-semibold text-white">{step.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-400">{step.body}</p>
                  <code className="mt-4 block overflow-x-auto rounded-lg border border-slate-800 bg-black/40 px-3 py-2 font-mono text-[11px] text-sky-200">
                    {step.command}
                  </code>
                </div>
              ))}
            </div>
            <p className="mt-5 text-xs text-slate-500">
              Once installed through the package bin, run <code className="font-mono text-slate-300">context-anything</code>{' '}
              or its short alias <code className="font-mono text-slate-300">ctxa</code>; the backward-compatible{' '}
              <code className="font-mono text-slate-300">usb-ctx</code> alias remains supported. No npm package is published
              yet, so from a repository checkout run <code className="font-mono text-slate-300">node cli.mjs</code>{' '}
              inside <code className="font-mono text-slate-300">usb-context-bridge/</code>.
            </p>
          </div>
        </section>

        <section id="install" className="relative mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <div className="grid gap-10 lg:grid-cols-[0.85fr_1.15fr] lg:items-start">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">Install</p>
              <h2 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-4xl">
                Local by default. Running in under a minute.
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-slate-400 sm:text-base">
                Context Anything is a zero-dependency Node.js package. No npm dependencies, database, or
                cloud account are required. Clone the repository and run it directly from{' '}
                <code className="font-mono text-slate-300">usb-context-bridge/</code>, or build the verified
                standalone bundle into <code className="font-mono text-slate-300">context-anything/</code> with
                the single-file installer.
              </p>
              <ul className="mt-6 space-y-3 text-sm text-slate-300">
                {[
                  'Requires Node.js 20 or newer (compatible with Node 18+)',
                  'No published npm package required to run from source',
                  'Works on Windows, macOS, and Linux',
                  'Optional settings live in .env.example — no API keys needed',
                ].map((item) => (
                  <li key={item} className="flex gap-2.5">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-8 flex flex-wrap gap-3">
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2.5 text-sm font-semibold text-white transition hover:border-sky-500/60"
                >
                  PeepSick/context-anything
                  <ArrowUpRight className="h-4 w-4" />
                </a>
                <a
                  href={WEBSITE_URL}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-800 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
                >
                  <Globe className="h-4 w-4" />
                  contextanything.com
                </a>
              </div>
            </div>
            <div className="min-w-0 space-y-4">
              <CodeBlock
                code={installCommands}
                label="Quick start · repository checkout"
                copied={copiedBlock === 'install'}
                onCopy={() => copyText('install', installCommands)}
              />
              <CodeBlock
                code={installStandalone}
                label="Standalone bundle · context-anything/ + dashboard"
                copied={copiedBlock === 'standalone'}
                onCopy={() => copyText('standalone', installStandalone)}
              />
              <div className="flex items-start gap-2.5 rounded-xl border border-slate-800/80 bg-slate-900/40 px-4 py-3 text-xs leading-relaxed text-slate-400">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                <span>
                  The local dashboard binds to loopback, requires a one-time pairing code, and ships with
                  strict CSP and secret scanning enabled by default.
                </span>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative border-t border-slate-800/70 bg-[#060a12]/80">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 sm:px-8 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center">
              <img src="/logo.png" alt="Context Anything" className="h-9 w-auto" />
            </div>
            <p className="mt-2 text-xs text-slate-500">Switch Anything. Continue Everything.</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
            <a className="transition hover:text-white" href={GITHUB_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a className="transition hover:text-white" href={WEBSITE_URL}>
              contextanything.com
            </a>
            <a className="transition hover:text-white" href="#install">
              Install
            </a>
            <span className="text-slate-600">MIT licensed · v0.3.0</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
