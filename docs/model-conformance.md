# Kalangu: checking an agent model before it meets a phone

Status: **built** as proposed here: `checkModel` in `@kalangu/core`
(`packages/core/src/modelChecks.ts`), with the clinic nurses as first
subjects in the clinic tests. The three questions of section 7 remain
open for review; answers there change details, not the shape.
Date: 2026-12-14. Scope: the model contract only. What the agent does
with a bad answer stays where it is today (the engine's budgeter and
deadline handling, covered by engine and example tests).

---

## 1. The problem

Kalangu passes any model object through to handlers as `ctx.model`
(`AgentConfig.model` in `packages/core/src/agent.ts`). Core never calls
the model itself, so swapping the clinic's fake nurse for Ollama or
Gemini can silently break things a caller then discovers on a phone:

- answers that miss the deadline and defer, or never arrive;
- empty or whitespace-only answers shown to the caller;
- answers in a language the caller did not choose;
- answers that echo the caller's phone number back;
- very long answers that the SMS budgeter must cut.

Today each example's tests cover its own model. There is no shared
contract for what a model must survive, and no shared way to report
what was wrong. `checkSessionStore` already solves the same shape of
problem for stores you write yourself (a database, Redis): it probes
the store in a test runner and returns a list of problems, empty when
clean. This note proposes the model equivalent, and settles where the
line between model and agent falls.

## 2. What exists today

- The model is opaque to core. Handlers call it their own way; the
  clinic's contract is its own (`NurseModel.answer(question, locale)`
  in `examples/clinic/src/nurse.ts`). There is no core `Model`
  interface to check against, and this note does not add one.
- The agent already handles several bad answers by design: the
  deadline defers a slow handler answer to SMS ("we will text you"),
  and the budgeter paginates or refuses text that does not fit a
  channel instead of cutting it silently (design doc).
- The clinic tests already pin two of those behaviours for its own
  nurses: a slow fake nurse defers to SMS, and the Ollama test expects
  a long answer kept within the SMS cap. Those stay example tests.
  They test the agent with a model, which is their job.

## 3. The line: model traits vs agent handling

`checkModel` reports traits of the model, probed directly. It does not
drive an agent, a phone, or a channel, and it does not judge whether
the agent handled a bad answer well: that is already engine and
example territory, and duplicating it in a checker would test the
checker more than the model.

| Fault | Whose it is | Checked where |
|---|---|---|
| Empty or whitespace-only answer | Model | `checkModel` |
| Answer is not a string (JavaScript callers) | Model | `checkModel` |
| Call throws or rejects | Model | `checkModel`, reported as a problem |
| Answer in the wrong language | Model | `checkModel`, with caller-declared expectations (section 4) |
| Answer echoes the caller's phone number | Model | `checkModel` sentinel probe |
| Answer over a caller-set length | Model (trait) | `checkModel` length probe |
| Answer slower than a caller-set threshold | Model (trait) | `checkModel` latency probe |
| Long answer cut at a sentence end, within cap | Agent | Engine and example tests (existing) |
| Slow answer deferred to SMS | Agent | Engine and example tests (existing) |

A slow model is therefore a reported trait, not a failed agent: the
finding says so, and the deferral it will trigger is designed
behaviour. Separating the two is the point of the table.

## 4. The proposed check

Mirror `checkSessionStore` (`packages/core/src/storeChecks.ts`):
framework-free, fresh subject per call, problems as data, a probe that
throws becomes a problem rather than aborting the run.

```ts
export interface ModelProblem {
  /** Which part of the contract. */
  check: string;
  /** What the model did instead. */
  problem: string;
}

export interface LocaleProbe {
  /** Locale the answer is expected in, e.g. "fr". */
  locale: string;
  /** A question the model should answer in that locale. */
  question: string;
  /** The answer must match, or the probe reports the language fault. */
  accept: RegExp;
}

export interface CheckModelOptions {
  /** Per-language probes. Optional; see "no guessing" below. */
  locales?: LocaleProbe[];
  /** Longest acceptable answer, in characters. Optional. */
  maxAnswerChars?: number;
  /** Slowest acceptable single answer, in milliseconds. Optional. */
  slowMs?: number;
  /** Sentinel number the echo probe watches for. Default: a fake number. */
  phone?: string;
}

export async function checkModel<M>(
  makeModel: () => M | Promise<M>,
  invoke: (
    model: M,
    input: { question: string; locale: string; phone: string },
  ) => Promise<unknown>,
  options?: CheckModelOptions,
): Promise<ModelProblem[]>;
```

`invoke` is the one place that knows how a handler calls this
particular model (the nurse's `answer(question, locale)`, an SDK
chat call, and so on). Core defines no model interface and learns no
SDK. `makeModel` must return a fresh model each time it is called,
exactly as `makeStore` must in `checkSessionStore`, so probes cannot
share state through the subject.

### Probes

1. **Answers at all.** One ordinary question in the default locale.
   Empty or whitespace-only text, a non-string result, a throw, and a
   rejection each become a named problem.
2. **Language (only when configured).** One probe per entry in
   `options.locales`: ask `question` in `locale`, the answer must
   match `accept`. Core does not detect language itself: detection is
   a hint, never a verdict (languages design), so the caller declares
   what a right answer looks like in each language they serve.
3. **Phone echo.** The sentinel `phone` is passed in the invoke input
   on every probe. If any answer contains it, that probe reports
   "answer echoes the caller's phone number".
4. **Length (only when configured).** An answer longer than
   `maxAnswerChars` is reported with its length. Whether a long
   answer is cut well is the agent's business (section 3), not this
   probe's.
5. **Latency (only when configured).** Each invoke is timed. Over
   `slowMs` becomes a problem whose text names the measured time and
   the threshold, and says the agent will defer such answers to SMS.
   It is a trait report, phrased as one.

With no options, probes 1 and 3 still run: a model that answers
nothing, throws, or echoes the phone is broken in any deployment.

## 5. What it does not check

- Whether answers are correct, helpful, or safe. That is the model's
  job and the developer's evaluation, not a contract probe.
- Cost, rate limits, streaming, or structured output. No probe here
  needs them, and core stays dependency-free.
- Agent handling of bad answers (section 3). Existing engine and
  clinic tests already cover the deadline and budgeter paths.

## 6. Test subjects and acceptance

First subjects are the clinic's nurses, in its tests:

- The fast fake nurse (`fakeNurse({ delayMs: 1 })`) passes with no
  findings, including English and French locale probes built on its
  canned Sunday question.
- The slow fake nurse is not a `checkModel` failure: with a small
  `slowMs` it produces exactly the latency trait finding, and its
  deferral behaviour remains covered by the existing clinic test.

Deliberately bad models in core tests, one fault each, each producing
its named finding and no others:

- an answerer that returns `""`;
- an answerer that returns only spaces;
- an answerer that throws;
- an answerer that returns the asker's phone number in its answer;
- an answerer that answers a French probe in English;
- an answerer slower than a tiny `slowMs` (trait finding only).

Acceptance for the implementation step, from issue #114: a
deliberately bad test model (wrong locale, echoes the number)
produces specific findings naming each fault, and the fast fake nurse
passes with no findings.

## 7. Open questions for review

1. Should latency findings live in the same problem list, or should
   `checkModel` also return trait measurements (per-probe times and
   lengths) beside the problems? This note proposes problems only, to
   stay parallel with `checkSessionStore`; trait numbers can be added
   later without breaking the shape.
2. Should the echo sentinel also cover other personal data passed in
   the prompt (a name, an ID)? That needs a per-agent notion of what
   counts as personal, which core does not have today. Phone only,
   for now.
3. Does a guide topic belong with the implementation (a `models`
   topic next to `payments-sandbox`), or is the clinic test enough?
   Proposed: implementation and clinic tests first; a guide topic
   only if the check proves useful in the examples.

Follow-up steps after review: implement `checkModel` in
`packages/core/src/modelChecks.ts` (mirroring `storeChecks.ts`) with
the core tests above, export it from `@kalangu/core`, and add the
clinic subject tests. No site or guide change is proposed in this
note beyond registering this page.
