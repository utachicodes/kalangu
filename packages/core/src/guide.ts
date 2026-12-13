/**
 * Offline guidance printed by `kalangu guide` (issue #119). Kept out of the
 * package's main export, like the CLI itself, so the engine stays
 * runtime-agnostic.
 *
 * Load-bearing facts are taken from the code that enforces them: the
 * deadline and resume-window constants in agent.ts, the budget constants
 * in budget/ussd.ts and budget/sms.ts, the session store in session.ts
 * and its contract in storeChecks.ts, the language priors and detection
 * timeout in languages.ts, and the built-in locale strings. The CLI
 * tests pin those values, so a change to a constant or a string fails a
 * test until this text is updated with it. The simulator text follows
 * docs/agents.md ("Testing") and packages/sim/src/phone.ts. The language
 * menu text also states the draft status recorded in locales/README.md.
 * The first message text follows docs/agents.md ("The first SMS") and
 * docs/first-message-design.md, and quotes the resume window and the
 * built-in error, deferred notice, invalid choice and suggestion strings.
 * The payments sandbox text follows the status in docs/payments-design.md
 * and docs/agents.md ("Payments (experimental)"), and quotes the polling
 * constants in payments/controller.ts, the refusal reasons in
 * payments/policy.ts, the payment statuses in payments/store.ts and the
 * built-in payments strings. The fake provider lives in @kalangu/sim,
 * which core cannot import, so its defaults are stated in the text and
 * pinned against its source in the CLI tests.
 */

import { DEFAULT_DEADLINE_MS, DEFAULT_RESUME_WINDOW_MS, DEADLINE_MAX_MS, DEADLINE_WARN_MS } from "./agent.js";
import { DEFAULT_SMS_MAX_SEGMENTS, SMS_LIMITS } from "./budget/sms.js";
import { DEFAULT_USSD_BUDGET } from "./budget/ussd.js";
import { DEFAULT_DETECTION_TIMEOUT_MS, DEFAULT_LANGUAGE_PRIORS } from "./languages.js";
import { BUILTIN_MESSAGES, en, fr } from "./locales.js";
import { memoryStore, SessionConflictError } from "./session.js";
import {
  DEFAULT_GIVE_UP_AFTER_MS,
  DEFAULT_POLL_REPEAT_MS,
  DEFAULT_POLL_SCHEDULE_MS,
  MAX_NOTIFY_ATTEMPTS,
} from "./payments/controller.js";
import { DEFAULT_REFUSAL_MESSAGES } from "./payments/policy.js";
import { isFinalPaymentStatus, type PaymentStatus } from "./payments/store.js";

export const GUIDE_TOPICS = [
  "deferral",
  "simulator",
  "budgets",
  "session-stores",
  "language-menu",
  "first-message",
  "payments-sandbox",
] as const;

export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const DESCRIPTIONS: Record<GuideTopic, string> = {
  deferral: "Slow USSD answers: deadlineMs, the deferred notice, and SMS delivery.",
  simulator: "Test an agent on a simulated phone (@kalangu/sim), with no gateway.",
  budgets: "Screen and segment budgets: USSD pagination, safe characters, SMS segments.",
  "session-stores": "Session stores: keying by phone, the resume window, versioned saves.",
  "language-menu": "The language menu: first-contact choice, ordering, messages, drafts.",
  "first-message": "The first SMS: reading it with onMessage, or showing the start.",
  "payments-sandbox": "Payments rehearsal with the fake provider only: no real provider exists yet.",
};

export const GUIDE_USAGE = `Usage: kalangu guide [topic]

With no topic, lists the guide topics. With a topic, prints guidance for
that topic as plain text, suitable for pasting into an agent's context.
No network access is used.

Topics:
${GUIDE_TOPICS.map((topic) => `  ${topic.padEnd(Math.max(...GUIDE_TOPICS.map((t) => t.length)) + 1)}${DESCRIPTIONS[topic]}`).join("\n")}

Exit status: 0 on success, 2 for an unknown topic or a usage error.`;

export function guideList(): string {
  return GUIDE_USAGE;
}

export function guideText(topic: string): string | undefined {
  if (topic === "deferral") return deferralGuide();
  if (topic === "simulator") return simulatorGuide();
  if (topic === "budgets") return budgetsGuide();
  if (topic === "session-stores") return sessionStoresGuide();
  if (topic === "language-menu") return languageMenuGuide();
  if (topic === "first-message") return firstMessageGuide();
  if (topic === "payments-sandbox") return paymentsSandboxGuide();
  return undefined;
}

function deferralGuide(): string {
  return `# Kalangu guide: deferral (slow answers)

When to use it: a handler that waits for a model, a database or an API on
USSD. The gateway waits only about 10 seconds for a reply, so a slow turn
must not hold the USSD screen open.

Rules (docs/agents.md, "Slow answers"; docs/design.md section 4.6):

- A turn gets \`deadlineMs\` (default ${DEFAULT_DEADLINE_MS}, at most
  ${DEADLINE_MAX_MS}), shared by everything it waits for: the handler, a
  payment's checks, and any further handlers a dial string runs. Language
  detection adds its own timeout on top. Setting \`deadlineMs\` above
  ${DEADLINE_WARN_MS} logs a warning; above ${DEADLINE_MAX_MS} is refused.
- If the deadline runs out, the user sees "${en["common.deferredNotice"]}"
  as an END screen, the session ends, and the answer is sent by SMS when it
  is ready. This needs an SMS channel that can send.
- Menus and other fixed steps never wait: they do not involve the deadline.
- A redial while the answer is still pending shows the deferred notice
  again, rather than a blocking "please wait" screen.
- The late work runs after the response is sent. On a server that keeps
  running, that just works. On platforms that freeze the process after a
  response, pass \`background\` to keep it alive, or late answers are never
  sent:

  \`\`\`js
  createAgent({
    // Cloudflare Workers, for example:
    background: { run: (task) => ctx.waitUntil(task()) },
    // ...
  });
  \`\`\`

- Answers are never truncated. A late answer that does not fit the SMS
  budget (at most 4 segments by default) is an error you see in the log,
  and the user gets one apology SMS instead:
  "${en["common.error"]}". A late failure sends that same apology SMS and
  is logged.

Source: packages/core/test/deferral.test.ts covers the deadline, the
notice, SMS delivery, the apology SMS and the configuration limits.`;
}

function budgetsGuide(): string {
  const moreLine = `${DEFAULT_USSD_BUDGET.more}. ${en["common.more"]}`;
  return `# Kalangu guide: budgets and segments

When to use it: whenever a screen or message might be too long for the
channel. Every outgoing USSD screen and SMS passes through the budgeter,
so length is decided in one place, not by each handler.

Rules (docs/agents.md, "How screens are made"; docs/design.md section 5):

USSD:

- Each screen fits at most ${DEFAULT_USSD_BUDGET.maxChars} characters by
  default (\`maxChars\` on the USSD budget). Longer text paginates: every
  screen but the last ends with "${moreLine}" and pressing
  ${DEFAULT_USSD_BUDGET.more} shows the next one. Menus paginate the same
  way, and an option line is never split from its number.
- Option numbers skip the reserved codes (${DEFAULT_USSD_BUDGET.reserved.join(", ")}),
  so an option can never collide with navigation.
- Screens are plain ASCII (printable ASCII plus newline). Accents are
  dropped (\`é\` becomes \`e\`), letters such as \`ŋ\` become \`ng\`, and
  characters with no safe form are removed with a warning in the log by
  default (\`unsafeChars: "${DEFAULT_USSD_BUDGET.unsafeChars}"\`), or
  refused when \`unsafeChars\` is \`"throw"\`.
- Nothing is cut to fit. A menu option, or a question with its first
  option, that cannot fit one screen is a \`BudgetError\`, not a
  shortened screen.
- Set \`maxChars\` only up to what the operator allows. Airtel Kenya
  allows 184 characters; the default stays at the conservative
  ${DEFAULT_USSD_BUDGET.maxChars} (Safaricom KE and Nigeria).

SMS:

- Segment math is encoding-aware. GSM-7 holds
  ${SMS_LIMITS.gsm7.single} characters in one segment and
  ${SMS_LIMITS.gsm7.concatenated} per segment once concatenated. UCS-2
  holds ${SMS_LIMITS.ucs2.single} and ${SMS_LIMITS.ucs2.concatenated}.
- One character outside GSM-7 makes the whole message UCS-2. Characters
  in the GSM-7 extension table (for example \`€\`) count as two units.
- A reply may take up to ${DEFAULT_SMS_MAX_SEGMENTS} segments by default
  (\`maxSegments\` on the SMS budget). Longer is a \`BudgetError\` you see,
  never a silently cut message.
- \`smsLength(text)\` returns the encoding, units, segment count,
  characters per segment and the characters that forced UCS-2, so a
  handler can check a message before it is sent.

Example:

\`\`\`js
import { smsChannel, ussdChannel } from "@kalangu/core";

ussdChannel({ budget: { maxChars: 184 } });  // only where allowed
smsChannel({ budget: { maxSegments: ${DEFAULT_SMS_MAX_SEGMENTS} } });
\`\`\`

Source: packages/core/test/budget-ussd.test.ts and
packages/core/test/budget-sms.test.ts cover pagination, reserved codes,
safe characters, segment counts and the segment cap.`;
}

function sessionStoresGuide(): string {
  return `# Kalangu guide: session stores

When to use it: in production, or whenever a restart or a second process
must not lose a conversation. Sessions remember where each phone number
is between turns, over USSD and SMS.

Rules (docs/agents.md, "Sessions"; docs/design.md section 4.5):

- Sessions are keyed by phone number, not by the gateway's session id.
  The gateway id is stored (\`gatewaySessionId\`) for correlation only,
  so a dropped USSD call resumes on redial within \`resumeWindowMs\`
  (default ${DEFAULT_RESUME_WINDOW_MS} ms, ${DEFAULT_RESUME_WINDOW_MS / 60000} minutes).
  After that window the user starts at the top, with their data and
  language kept.
- With no \`sessionStore\`, \`createAgent\` uses \`memoryStore()\`: in
  memory, lost on restart, and records are copied in and out so callers
  cannot mutate stored state by accident. It reports
  \`atomic: ${memoryStore().atomic}\`. Pass a durable store in
  production:

  \`\`\`js
  createAgent({ sessionStore: myStore(), /* ... */ });
  \`\`\`

- \`ctx.session\` is the record's \`data\`: the agent's own state for
  that phone number. It must stay JSON-safe.
- A store implements \`load\`, \`save\` and \`clear\`:

  \`\`\`ts
  interface SessionStore {
    load(phone: string): Promise<SessionRecord | null>;
    save(record: SessionRecord, options?: { ifVersion?: number }): Promise<void>;
    clear(phone: string): Promise<void>;
    readonly atomic?: boolean;
  }
  \`\`\`

- \`save\` bumps \`record.version\`, starting at 1. With \`ifVersion\` it
  is a compare-and-set: save only if the stored version is still that
  one (a missing record counts as 0, so \`ifVersion: 0\` means the record
  must not exist yet), otherwise throw \`${SessionConflictError.name}\`
  and change nothing. Without \`ifVersion\`, the last write wins.
- \`atomic: true\` promises that compare-and-set holds across every
  process sharing the store: one conditional
  \`UPDATE ... WHERE version = ?\`, or Redis \`WATCH\`/\`MULTI\`. Agents
  that take payments require it: \`createAgent\` refuses a payments
  agent whose store is not atomic, because a double-tapped Yes could
  otherwise start two payments.
- Test a store you write against the contract. \`makeStore\` must return
  a fresh, empty store each time:

  \`\`\`js
  import { checkSessionStore } from "@kalangu/core";

  const problems = await checkSessionStore(() => myStore());
  // [] when the store keeps the contract; otherwise { check, problem } per failure
  \`\`\`

  It checks loading, saving and clearing, that each save bumps the
  version, that a stale \`ifVersion\` throws \`${SessionConflictError.name}\`
  and changes nothing, that data comes back intact, and, for a store
  that says it is atomic, that exactly one of several simultaneous
  saves wins.
- For a working example, the clinic example's
  \`examples/clinic/src/sqliteStore.ts\` is a durable, atomic store on
  Node's built-in SQLite (Node 22.13 or later). Each versioned save is
  a single \`UPDATE ... WHERE version = ?\`, the pattern to copy for any
  SQL database.

Source: packages/core/test/session-store.test.ts covers the in-memory
store's versioning and conflicts, packages/core/src/storeChecks.ts is
the contract itself, and examples/clinic/test/sqliteStore.test.ts
covers the durable store across two connections and a restart.`;
}

function languageMenuGuide(): string {
  const senegal = (DEFAULT_LANGUAGE_PRIORS["221"] ?? []).join(", ");
  const kenya = (DEFAULT_LANGUAGE_PRIORS["254"] ?? []).join(", ");
  const suggest = en["common.suggestLanguage"].replace("{language}", "Wolof");
  return `# Kalangu guide: the language menu

When to use it: an agent that speaks more than one language. The user
chooses once, on first contact, and the choice is remembered for their
phone number on every channel (docs/agents.md, "Languages";
docs/languages-design.md section 4; docs/design.md section 4.7).

Setup (docs/agents.md, "Languages"):

\`\`\`js
createAgent({
  languages: {
    supported: [
      { code: "fr", name: "Français" },
      { code: "wo", name: "Wolof" },
      { code: "en", name: "English" },
    ],
  },
  messages: { wo: { /* Kalangu's fixed strings in Wolof */ } },
});
\`\`\`

Rules:

- \`languages.supported\` needs at least two languages: one language
  needs no menu. Startup refuses a code listed twice, two languages
  with the same name, or a language that has no messages.
- Each language is named in itself (\`Français\`, \`Wolof\`), so a user
  who cannot read the menu in another language can still choose.
- The calling code only orders the menu. The built-in priors list
  ${senegal} first for +221 (Senegal) and ${kenya} first for +254
  (Kenya). Every supported language is always listed exactly once:
  a prior reorders the menu, it never hides a choice. A number with
  no prior (an id that is not an E.164 phone number) keeps the
  declared order. Pass your own \`priors\` to replace the built-ins.
- With no \`title\`, the menu heading joins each language's own word
  for "Language", in the order the languages are supported: with the
  built-in ${Object.keys(BUILTIN_MESSAGES).join(", ")}, that is
  "${en["common.language"]} / ${fr["common.language"]}".
  \`languageMenu({ title })\` replaces it.
- The user answers with the number, or by typing the language's own
  name (for example \`wolof\` on SMS). An invalid choice re-shows the
  menu headed "${en["common.invalidChoice"]}" and chooses nothing.
  A dial string's first input is not a language choice: it is dropped
  once and the menu is shown.
- Choosing sets the language for good for that phone number, then
  the start step follows. Later dials skip the menu. A
  \`languageMenu()\` step in your tree is the same menu for switching
  later: it needs \`languages\` of its own or in \`createAgent\`, goes
  to its \`then\` target when it has one, and otherwise goes back up.
- Only ${Object.keys(BUILTIN_MESSAGES).join(", ")} ship with messages
  built in. Any other code needs its messages passed in \`messages\`
  or startup refuses it. A missing key in a passed locale falls back
  to the default locale, then English: partial translations work.
- Kalangu ships no detector. Detection is a hint you supply with
  \`languages.detection: { detector, threshold, minChars }\`, and
  both numbers are required, with no default, until you measure one
  (\`timeoutMs\` defaults to ${DEFAULT_DETECTION_TIMEOUT_MS}). It never
  switches silently: a new number's first SMS lists the detected
  language first in the menu, and a known number is asked
  "${suggest}", at most once per conversation.
- Translations in this repository's \`locales/\` folder are drafts,
  not shipped languages: \`wo.draft.json\` (Wolof), \`ha.draft.json\`
  (Hausa) and \`sw.draft.json\` (Swahili), each marked
  \`reviewed: false\` and not reviewed by a second speaker. Kalangu
  does not load that folder. Check a translation you are working on
  with \`npx kalangu locale check <file>\` before passing its
  \`messages\` object to your agent.

Source: packages/core/test/language-menu.test.ts covers first-contact
ordering, the choice being remembered, invalid choices and the startup
checks; packages/core/src/languages.ts holds the priors and ordering,
and locales/README.md records the drafts' status.`;
}

function firstMessageGuide(): string {
  const suggest = en["common.suggestLanguage"].replace("{language}", "Wolof");
  return `# Kalangu guide: the first message (onMessage)

When to use it: an SMS agent that takes free-text reports or keywords.
Without help, the SMS that starts a conversation is not read as input,
so a report sent first has to be sent again after the menu. With
\`onMessage\`, that first SMS is read at once (docs/agents.md, "The
first SMS"; docs/first-message-design.md sections 4, 5 and 8).

\`\`\`js
createAgent({
  start,
  onMessage: async (text, ctx) => {
    if (text.length < 15) return;            // "hi", "menu": the start, as before
    const report = await saveReport(ctx.phone, text);
    return \`Report \${report.code} received. Thank you.\`;
  },
  // ...
});
\`\`\`

The length check is the developer's own example rule, not a core
default. What a first message means (a report, a keyword, a greeting)
is decided by your handler.

Rules:

- A conversation starts when nothing is waiting for an answer: no
  turn is on screen, a final \`say\` has ended the conversation, or a
  waiting question has lapsed after \`resumeWindowMs\` without activity
  (default ${DEFAULT_RESUME_WINDOW_MS} ms, ${DEFAULT_RESUME_WINDOW_MS / 60000} minutes).
  After that window the next SMS starts a conversation again.
- \`onMessage\` gets the trimmed text, as a handler: \`(text, ctx) => reply\`.
  Its reply works like any handler's: a string or \`say\` ends the
  conversation, a step is shown next, and nothing shows the start,
  exactly as without it. Startup refuses a value that is not a
  function: "\`onMessage\` must be a function: (text, ctx) => reply".
- A bare number is passed like any other text. It is not read as the
  start menu's option (for example \`2\` does not choose option 2):
  your handler decides, and returning nothing sends it to the start.
- It is never called on USSD, a dial string included; for an SMS
  that answers a waiting question, where free text sent to a waiting
  menu stays "${en["common.invalidChoice"]}"; or while a deferred
  answer is on its way, where the user sees
  "${en["common.deferredNotice"]}" instead.
- If \`onMessage\` throws, the user gets "${en["common.error"]}" and
  the session is left at the start, as for any handler. SMS is not a
  live channel, so there is no deadline deferral here: the handler
  may take as long as it needs.
- Without \`onMessage\`, an agent behaves as before: whatever a
  conversation-starting SMS says, the start is shown, and the text
  is used only as a language detection hint. See
  \`kalangu guide language-menu\` for the menu itself.

Languages come first when a choice is still needed:

- A number that has not chosen a language gets the language menu
  first, so the reply can be in its language. The message is held
  in the session record, as \`heldMessage\`, and is not run yet.
  Only one message is held, so a second SMS before the choice
  answers the language menu. Choosing on SMS runs the held
  message once, in the language chosen; if it returns nothing, the
  start step follows in that language. If the number never
  chooses, the held message never runs.
- A held message is dropped when the position resets after
  \`resumeWindowMs\`, and when the language is then chosen on USSD,
  since \`onMessage\` never runs on USSD.
- A number that has a language, but whose first SMS a configured
  detector places in another supported language, is asked
  "${suggest}" first. The message is held through that offer and
  runs after Yes in the suggested language, or after No in the
  language kept. Detection never chooses silently (see
  \`kalangu guide language-menu\`).
- Of two answers racing to settle a held message, only one runs
  \`onMessage\`.

Example: in Ndiédieng a chief's report
(\`examples/ndiedieng/src/agent.ts\`) is sorted and recorded from
the first SMS at once, while anything under 15 characters, or
exactly "menu", "aide" or "help", still opens the menu. The 15 is
that example's own check, not a core default.

Source: packages/core/test/first-message.test.ts covers the trimmed
text, the reply rules, the cases where it is not called, the resume
window lapse, the held message through the language menu and the
suggestion offer, and the error reply; docs/first-message-design.md
records the decision and the settled questions of section 8.`;
}

function paymentsSandboxGuide(): string {
  const allStatuses: readonly PaymentStatus[] = [
    "CREATED",
    "ACCEPTED",
    "PROCESSING",
    "IN_RECONCILIATION",
    "COMPLETED",
    "FAILED",
    "REJECTED",
    "UNKNOWN",
    "UNRESOLVED",
  ];
  const finalStatuses = allStatuses.filter(isFinalPaymentStatus).join(", ");
  const refusalReasons = [...Object.keys(DEFAULT_REFUSAL_MESSAGES), "unknown-operator"].join(", ");
  return `# Kalangu guide: payments sandbox (fake provider only)

When to use it: rehearsing a \`pay\` step end to end with no real money, no
network and no provider account. Payments are experimental
(docs/agents.md, "Payments (experimental)"; docs/payments-design.md).

Status, plainly: the payments engine is built and tested against a fake
provider, and no real provider adapter exists yet. There is no pawaPay
adapter, and no real provider code to run. Do not use payments with real
money. The pawaPay adapter waits for two owner actions, recorded in
docs/payments-design.md (status, and the verify-first list in section 12)
and in TODO.md: reading pawaPay's terms of service, and getting a sandbox
account and working through that list. Until then, the fake provider in
\`@kalangu/sim\` is the only provider to rehearse with.

Built and tested: the policy layer, the payment store, the provider port,
the \`pay\` step and the payment controller in
\`packages/core/src/payments/\`, and the fake provider in
\`packages/sim/src/payments/fakeProvider.ts\`.

\`\`\`js
import { createAgent, memoryPaymentStore, menu, pay, say, smsChannel, ussdChannel } from "@kalangu/core";
import { createFakeProvider, createPhone } from "@kalangu/sim";

const provider = createFakeProvider(); // defaults below; keep it for callbacks

const agent = createAgent({
  start: menu("Clinic", {
    "Pay consultation": pay(
      { amount: "500", currency: "KES", reason: "Consultation" },
      {
        onPaid: say("Paid. See you on Monday."),
        onFailed: (payment) => \`Payment not completed: \${payment.failureMessage}\`,
        onDeclined: say("No problem."),
      },
    ),
  }),
  channels: [ussdChannel(), smsChannel({ send: async () => {} })],
  payments: {
    provider,                                    // the fake provider above
    store: memoryPaymentStore(),                 // tests and simulator only
    payeeName: "CLINIC",
    // Example limits (docs/payments-design.md section 5), not defaults:
    policy: { currencies: ["KES"], maxPerPayment: { KES: "5000" }, maxPerDayPerPhone: { KES: "10000" } },
    pollScheduleMs: [1000], pollRepeatMs: 1000,  // short polls, rehearsal only
  },
});

const phone = createPhone(agent, { code: "*384*1#", fakeProvider: provider });
await phone.dial("*384*1#");
await phone.press("1");   // the confirm screen
await phone.press("1");   // Yes: the session ends, the payment starts
phone.hangUp();           // no live session left; the payment continues
// After the fake provider settles and a poll runs, phone.inbox holds the
// onPaid text and then the receipt, by SMS. Or settle it at once, at the
// moment you choose, with a delivered callback (below):
// await phone.deliverCallback(paymentId, "COMPLETED");
\`\`\`

Policy, before anything is asked of the user:

- No policy, no payments: startup refuses \`payments\` without a \`policy\`,
  an empty \`currencies\` list, or an accepted currency with no
  \`maxPerPayment\` limit for it. Unbounded payments cannot be configured.
- An amount is a positive decimal string (\`/^\\d+(\\.\\d{1,2})?$/\`, such as
  \`"500"\` or \`"2500.50"\`), never a float. It is recorded with two decimal
  places, so \`"500"\` is stored as \`500.00\` and the receipt shows the same.
- The amount and reason come from your \`pay\` spec, and the payee name from
  \`payments.payeeName\`. Do not derive either from model output.
- Limits are checked before the confirm screen, and again when the user
  says Yes, under a lock for that phone number. A refusal never shows the
  confirm screen: \`onFailed\` runs at once with status \`"REFUSED"\` and no
  payment \`id\`.
- The per-day limit is a rolling 24 hours and counts pending payments as
  well as completed ones. \`maxPendingPerPhone\` defaults to 1: one payment
  in flight per phone number unless you raise it.
- Refusal reasons are ${refusalReasons}. The user gets the localized text
  for the reason, for example "${en["payments.refusal.per-payment"]}",
  "${en["payments.refusal.pending-limit"]}" or
  "${en["payments.refusal.currency"]}" A provider's own English message is
  for logs only and is never shown.

Flow, and what the user sees:

- The confirm screen is "${en["payments.confirm"]}" (with no reason,
  "${en["payments.confirmNoReason"]}"), with the usual Yes and No.
  Saying No runs \`onDeclined\` and starts nothing.
- On Yes, the stored offer is consumed first, so a second Yes read from the
  same session starts nothing and is told
  "${en["payments.alreadyStarted"]}" The payment is then recorded as
  \`CREATED\` with one id, the USSD session ends with
  "${en["payments.pinPrompt"]}", and only then is the provider called, in
  the background. Kalangu never asks for, receives or stores a PIN: the
  prompt is the operator's, on the user's own phone.
- Record statuses are ${allStatuses.join(", ")}. The final ones are
  ${finalStatuses}: after those, nothing more is expected from the provider.
- \`onPaid\` or \`onFailed\` runs when a final status arrives, and its output
  goes out by SMS, so the agent needs an SMS channel that can send. The
  outcome carries status \`"COMPLETED"\`, \`"FAILED"\`, \`"REJECTED"\` or
  \`"UNRESOLVED"\` (plus \`"REFUSED"\` above), and a localized
  \`failureMessage\` unless it completed. A raw provider \`failureCode\` stays
  on the stored record for the developer and is never shown to the user.
- After a completed payment, a receipt is sent as a second SMS:
  "${en["payments.receipt"]}", where the reference is the first 8 characters
  of the payment id. A receipt that cannot be sent is logged and never
  changes the payment.

The fake provider (\`createFakeProvider\` in \`@kalangu/sim\`):

- Defaults: id \`"fake"\`, provider \`"FAKE_MOMO"\`, country \`"XA"\`, and
  \`settleAfterMs: 3000\`. \`resolve\` strips a leading \`+\` from the phone
  number and otherwise ignores the phone, amount and currency. There are
  no provider bounds, decimals or active-configuration checks to rehearse:
  the fake never returns them.
- \`initiate\` always returns \`{ status: "ACCEPTED" }\`.
  \`status\` returns \`{ found: false }\` for a payment that was never
  initiated, \`PROCESSING\` until \`settleAfterMs\` has passed, then
  \`COMPLETED\`, or \`FAILED\` when \`alwaysFail: true\` is set.
  \`alwaysRefuse: true\` makes \`resolve\` refuse with kind
  \`"provider-closed"\` instead of a provider choice.
- Callbacks can be rehearsed with \`phone.deliverCallback(id, status)\`, where
  \`status\` is \`"COMPLETED"\` or \`"FAILED"\`: the outcome is recorded at the
  fake provider, so \`status\` reports it at once, ahead of \`settleAfterMs\`,
  and the payment then settles through the phone's agent. The phone needs
  the same provider instance the agent uses:
  \`createPhone(agent, { fakeProvider: provider })\` (above). Delivering a
  callback is the provider's half plus the settle a callback route would
  call: the agent re-checks the status with the provider and never trusts
  the callback body alone (docs/payments-design.md section 6.4). A
  \`"FAILED"\` callback ends the payment as \`FAILED\`: \`onFailed\` runs, its
  SMS arrives once, and no receipt is sent.
- The first delivered outcome stands. Delivering a callback twice, or a late
  one disagreeing with the outcome, sends no second SMS and changes no
  recorded status. For a payment id the fake never initiated,
  \`provider.deliverCallback(id, status)\` returns \`false\` and records
  nothing; through the phone, settling that id is a no-op, so no screen and
  no store record change.
- The settle path itself is still there: \`agent.payments.settle(id)\`
  re-checks the status with the provider. While the fake still reports
  \`PROCESSING\`, settle sends no SMS and changes no outcome, so a callback
  claiming success the provider cannot confirm settles nothing. Once it
  reports a final status, settle (or polling) delivers the outcome exactly
  once: settling again sends no second SMS. Settling an unknown id is a
  no-op. In the simulator, settle through
  \`phone.agent.payments.settle(id)\`: \`createPhone\` builds its own agent
  with the simulated channels, and outcome delivery uses that agent's SMS
  sender. Settling through the original \`agent\` in the snippet above would
  send the outcome to its no-op \`send\` stub and claim the notification, so
  \`phone.inbox\` would stay empty.

Hang-up and redial rehearsal:

- Hanging up before Yes starts no payment: the payment is recorded only
  when the user says Yes.
- After Yes the USSD session has already ended, so \`phone.hangUp()\` drops
  nothing and the payment continues in the background; the outcome still
  arrives in \`phone.inbox\` by SMS.
- Redialling while a payment is pending shows the start again. Choosing
  the pay step again is refused as \`pending-limit\` (above), and still
  only one payment is recorded for that phone number.
- Redialling after the outcome shows the start again, and the pay step can
  be offered again, because a completed payment is no longer pending.
- A callback can be delivered while hung up, while a new session is live, or
  after redialling inside the resume window (\`resumeWindowMs\`, default
  ${DEFAULT_RESUME_WINDOW_MS} ms): the outcome SMS arrives exactly once either
  way. What the session shows next is the outcome's own position, as with a
  poll-settled payment: with a \`say\` \`onPaid\` or \`onFailed\`, redialling
  after the callback landed shows the start again, not the dropped question.
  After the window lapses a redial also starts at the top, and the callback
  still notifies once: the lapse loses the dropped position, never the
  outcome.

Polling, give-up and reconcile:

- After initiating, the engine polls at ${DEFAULT_POLL_SCHEDULE_MS.join(", ")} ms,
  then every ${DEFAULT_POLL_REPEAT_MS} ms, until a final status or the give-up
  window of ${DEFAULT_GIVE_UP_AFTER_MS / 3600000} hours
  (${DEFAULT_GIVE_UP_AFTER_MS} ms), when the payment becomes \`UNRESOLVED\` and the
  user is told "${en["payments.unresolved"]}" with the payee filled in. It is
  never guessed as paid or failed.
- Call \`agent.payments.reconcile()\` from a cron job or scheduler, about
  every 5 minutes, so payments finish after a restart. It skips payments
  younger than \`minAgeMs\` (default 30 seconds), re-initiates a payment that
  was recorded but never initiated while it is younger than
  \`reinitiateWithinMs\` (default 10 minutes), and redelivers outcomes whose
  SMS failed, up to ${MAX_NOTIFY_ATTEMPTS} failed deliveries
  (\`MAX_NOTIFY_ATTEMPTS\`). It returns a report with \`checked\`, \`completed\`,
  \`failed\`, \`unresolved\`, \`stillPending\`, \`redelivered\` and \`errors\`.
- A payment store you write must make \`transition\`, \`claimNotification\`
  and \`withPhoneLock\` atomic across processes. Test it with
  \`checkPaymentStore(() => myPaymentStore())\`, which returns the problems
  found. \`memoryPaymentStore()\` is for tests and the simulator only: it is
  lost on restart. A payments agent also needs a session store that says
  \`atomic: true\` (the default in-memory one reports
  \`atomic: ${memoryStore().atomic}\`), or \`createAgent\` refuses to start,
  because a double-tapped Yes could otherwise start two payments.

What the sandbox cannot verify yet (docs/payments-design.md section 12):
whether a PIN prompt arrives reliably after our USSD session ends, on each
operator; pawaPay's terms of service, fees, settlement and live countries
and operators; the exact check-status path and response shape and the full
failure-code list; signed callbacks end to end; real callback reliability
per operator; and what happens when the user ignores or cancels the PIN
prompt. None of that is rehearsed by the fake provider.

Source: packages/core/test/payments-flow.test.ts covers the confirm, the
session ending before initiating, polling to completion, a callback that
settles through check-status rather than its body, a late duplicate settle
sending no second SMS, refusals before any confirm screen, one payment in
flight per phone and the give-up window, at handler level;
packages/sim/test/fakeProvider.test.ts covers the fake provider defaults and
deliverable callback outcomes above; packages/sim/test/sim.test.ts covers
\`hangUp()\` and dialling again on the simulated phone;
packages/sim/test/callbackDelivery.test.ts covers delivering callbacks
through the simulated phone: during a live session, after a hang-up and a
redial inside and outside the resume window (\`resumeWindowMs\`), duplicate
callbacks, a failure callback, and a callback for an unknown reference.`;
}

function simulatorGuide(): string {
  return `# Kalangu guide: testing with the simulator

When to use it: to run an agent end to end without an account, a gateway
or a network. \`@kalangu/sim\` replaces the agent's channels with a
simulated phone, so nothing real is called (docs/agents.md, "Testing";
docs/design.md section 8).

\`\`\`js
import { createPhone } from "@kalangu/sim";

const phone = createPhone(agent, { code: "*384*1#" });
await phone.dial("*384*1#");     // { text: "Clinic line\\n1. ...", end: false }
await phone.press("1");
phone.hangUp();                  // dial again to resume
phone.onSms((sms) => console.log(sms.text));
\`\`\`

- \`dial(code)\` sends a service code; a code with choices in it
  (\`*384*1*2#\`) carries them in, as on a real network.
- \`press(input)\` sends the next reply in the current session. It throws
  if no session is open: dial first.
- \`hangUp()\` drops the session, as when the user cancels. Dialling again
  resumes where the session left off, within the resume window.
- \`onSms(listener)\` calls the listener for every SMS that arrives,
  including a deferred answer. \`phone.inbox\` holds the same messages.
- \`runTerminal(agent, { code })\` gives you the same phone in a terminal:
  dial a code, answer prompts, \`x\` hangs up, \`q\` quits.

The simulator drives the engine directly (no HTTP). It uses the USSD
renderer for screens and the SMS sender for messages to the phone.`;
}
