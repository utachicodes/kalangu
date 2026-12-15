# Kalangu: a per-conversation cost ledger with optional caps

Status: **implemented**, with the section 7 questions decided as
recorded there. This note answers the four questions in issue #116
and describes the smallest design that satisfies its acceptance
criteria.
Date: 2026-12-14, decided and implemented 2026-12-15. Scope: SMS
segment accounting, deferred sends, turn and model-call counting.
USSD session-time billing is out of scope (it is gateway-specific;
section 5).

---

## 1. The problem

SMS segments and model calls cost real money, and a runaway
conversation can burn a deployment's budget silently: menu pagination
loops, repeated deferral SMS, a model called on every turn. The
simulator terminal already shows each incoming SMS with its segment
count (`formatSms` in `@kalangu/sim`), but the agent keeps no
per-conversation accounting and offers no way to cap it. For a clinic
or commune deployment paying per segment, cost is an operational
limit, not a cosmetic metric.

## 2. What exists today

- Every SMS the agent sends goes through the SMS channel rendering
  path, where `smsLength` already computes encoding, units, and
  segment count (`packages/core/src/budget/sms.ts`). Counting segments
  at send time needs no new measurement code.
- Deferred answers are sent after the live turn ends, by loading the
  session record for the phone (`SessionRecord.deferred` in
  `packages/core/src/session.ts`). The record therefore outlives the
  conversation's final screen, which is exactly where a ledger must
  live to count deferred sends.
- Core never calls the model. Handlers call `ctx.model` themselves
  (`TurnContext` in `packages/core/src/steps.ts`), so core cannot
  count model calls or time them without handler cooperation.
- `Outcome` (`packages/core/src/channel.ts`) is the per-turn result
  adapters already receive. It is the natural place to expose a
  running total without a new API surface.

## 3. Decisions proposed

### 3.1 Where the ledger lives: the session record

Add an optional `cost` field to `SessionRecord`: plain counters, no
text, no new personal data.

```ts
export interface CostLedger {
  /** SMS messages sent to this phone in this conversation. */
  smsSent: number;
  /** Segments sent in GSM-7 encoding. */
  segmentsGsm7: number;
  /** Segments sent in UCS-2 encoding. */
  segmentsUcs2: number;
  /** Deferred SMS answers sent after the live turn ended. */
  deferredSent: number;
  /** Handler invocations by the engine. */
  handlerCalls: number;
  /** Total handler time, milliseconds. */
  handlerMs: number;
  /** Model calls reported through `ctx.modelCall` (section 3.3). */
  modelCalls: number;
}
```

Rules:

- Absent on records written before this feature; treated as all-zero
  on load and written back on the next save (the same pattern as
  `languageChosen`). `checkSessionStore` gains one round-trip
  expectation for the field when it lands.
- Reset when a new conversation starts (a dial after the previous one
  ended, or a first SMS with nothing waiting), not on hang-up-and-
  redial resume within the resume window: a resumed conversation is
  the same conversation.
- Deferred sends count when they are sent, against the conversation
  that produced them, before any reset can happen (the reset only
  happens at the next conversation start).

### 3.2 Counting points: only what core sends or runs

- **Segments and SMS count:** counted in the SMS send path, using
  `smsLength` on the exact text sent, split by encoding. One count
  per send, including deferred sends.
- **Handler calls and time:** counted by the engine per turn
  invocation, timed around the handler call. This is the honest
  proxy core can measure without handler cooperation.
- **Model calls:** only through the opt-in wrapper in section 3.3.
  A handler that calls `ctx.model` directly is not counted, and the
  docs must say so plainly. Pretending otherwise would make the
  ledger a fiction for exactly the newest deployments.

### 3.3 Model calls: an opt-in wrapper on the context

`TurnContext` gains one method:

```ts
/** Runs a model call, counting and timing it in the cost ledger. */
modelCall<T>(run: () => Promise<T>): Promise<T>;
```

It increments `modelCalls` before running, rethrows errors
unchanged, and enforces the model cap from section 3.4 by throwing
a `CostCapError` the engine turns into the cap screen. It does not
time separately: `handlerMs` is the engine-measured handler time,
model time inside it included (section 7, decision 2). Handlers
that already have a model client call it as
`await ctx.modelCall(() => nurse.answer(q, locale))`.

### 3.4 Caps: per conversation, opt-in, never a silent cut

New agent config, both optional, no defaults (uncapped unless set):

```ts
cost?: {
  maxSegmentsPerConversation?: number;
  maxModelCallsPerConversation?: number;
};
```

Enforcement, per the existing budgeter rule that text is never cut
silently:

- **Segment cap, checked before every SMS send** (live or deferred).
  If the message would exceed the cap, the whole message is withheld
  (never truncated). On a live turn, the caller instead receives the
  cap screen (section 3.5): the notice itself is exempt from the cap
  check (but counted), so the ending is always explicit (section 7,
  decision 1). A deferred answer withheld by the cap is dropped and
  logged as a warning with the masked phone; the user already holds
  the deferral screen, and no partial answer is ever sent.
- **Model cap, checked in `ctx.modelCall` before invoking.** At the
  cap, the wrapper throws `CostCapError`; the engine catches it at
  turn level and shows the cap screen as a final turn. A handler
  using `ctx.model` directly bypasses the cap (section 3.2), which
  the docs state rather than hide.

### 3.5 What the user sees at the cap

One new built-in message key, `cost.capReached`, ending the
conversation as a final screen, for example: "This conversation has
reached its message limit. Please dial again later or visit the
clinic." It goes through the locale catalog like every other built-in
string (en and fr built in; the locale check gates completeness).
The turn ends (`end: true`); the record keeps its ledger until the
next conversation resets it, so support can still read the totals.

### 3.6 Exposure

- `Outcome` gains an optional `cost` field carrying the ledger
  snapshot after the turn. Additive: adapters that ignore it are
  unaffected.
- The logger gets the counters as structured fields on turn
  completion, counts only, consistent with masked-phone logging.
- The simulator terminal prints one summary line at conversation end
  (next to the per-SMS segment display it already has), for example:
  "Conversation cost: 2 SMS, 3 segments (1 GSM-7, 2 UCS-2), 1 deferred".

## 4. Acceptance mapping (issue #116)

- "A clinic conversation reports its segment total and encoding in
  the simulator": covered by the terminal summary line plus
  `Outcome.cost`, tested with a clinic conversation that defers.
- "A conversation that exceeds a configured segment cap ends with the
  designed screen and sends no further segments": covered by the
  cap screen rule in 3.4 and 3.5, tested by looping a clinic menu to
  the cap and asserting the final screen and the simulator inbox.

## 5. Non-goals

- Currency conversion. Segments are not money everywhere; the ledger
  reports segments, SMS, and calls, and pricing stays with the
  deployment's gateway bill.
- USSD session-time billing and per-turn caps. Turns and handler time
  are recorded, which is the data a future per-turn cap would need.
- Counting model calls made outside `ctx.modelCall` (section 3.2).

## 6. Implementation (done, 2026-12-15)

1. `cost` field on `SessionRecord` plus zero-fill on load; session
   tests and one `checkSessionStore` expectation.
2. Counting in the SMS send path and around handler invocation;
   deferred-send counting where deferred answers are sent.
3. `ctx.modelCall` wrapper and `CostCapError`; cap checks in the SMS
   path and the wrapper; `cost.capReached` catalog key (en, fr).
4. `Outcome.cost`, logger fields, simulator summary line.
5. Clinic tests for the two acceptance cases; CHANGELOG entry;
   guide topic only if the ledger proves used in examples.

## 7. Decisions (2026-12-15)

1. **Notice semantics: the cap screen is exempt.** It may exceed the
   segment cap by its own segments (counted, once) so the user
   always gets an explicit ending. A silent no-send on a live turn
   is worse than a bounded overage of one short message. Deferred
   answers get no notice (the user already holds the deferral
   screen) and are simply withheld.
2. **`handlerMs` includes model time.** It is the engine-measured
   handler invocation time, which naturally includes time inside
   `ctx.modelCall`. `modelCalls` stays a count only; there is no
   separate model-time counter.
3. **Resume window: same conversation.** A redial inside
   `resumeWindowMs` keeps one ledger, matching how the session
   position itself resumes. The ledger resets when a new
   conversation starts (a first SMS with nothing waiting, a fresh
   dial with nothing to resume, or the resume window lapsing), and
   only there, so final screens and deferred sends still count
   against the conversation that produced them.
