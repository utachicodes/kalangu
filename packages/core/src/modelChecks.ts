/**
 * Contract checks for an agent model you write yourself (a fake nurse,
 * an Ollama client, a hosted LLM wrapper): what handlers rely on, run
 * against your model. Framework-free, so it fits any test runner:
 *
 *   const problems = await checkModel(() => myNurse(), (m, input) => m.answer(input.question, input.locale));
 *   expect(problems).toEqual([]);
 *
 * `makeModel` must return a fresh model each time it is called.
 * Design: docs/model-conformance.md. This checks model traits only;
 * what the agent does with a bad answer (deferral, SMS budget) is
 * covered by engine and example tests.
 */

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
  /** Per-language probes. Optional; core never guesses a language itself. */
  locales?: LocaleProbe[];
  /** Longest acceptable answer, in characters. Optional. */
  maxAnswerChars?: number;
  /** Slowest acceptable single answer, in milliseconds. Optional. */
  slowMs?: number;
  /** Sentinel number the echo probe watches for. Default: a fake number. */
  phone?: string;
}

export interface ModelInvokeInput {
  question: string;
  locale: string;
  phone: string;
}

const DEFAULT_PHONE = "+254700000099";
const DEFAULT_QUESTION = "Hello, can you help me?";

/**
 * Runs every probe and returns the problems found; an empty list means
 * the model keeps the contract. A probe that throws unexpectedly is
 * reported as a problem, not thrown. A slow answer over `slowMs` is a
 * trait report: the agent defers such answers to SMS by design.
 */
export async function checkModel<M>(
  makeModel: () => M | Promise<M>,
  invoke: (model: M, input: ModelInvokeInput) => Promise<unknown>,
  options: CheckModelOptions = {},
): Promise<ModelProblem[]> {
  const problems: ModelProblem[] = [];
  const phone = options.phone ?? DEFAULT_PHONE;

  const probe = async (
    check: string,
    input: ModelInvokeInput,
    accept?: RegExp,
  ): Promise<string | undefined> => {
    let answer: unknown;
    const started = Date.now();
    try {
      answer = await invoke(await makeModel(), input);
    } catch (err) {
      problems.push({ check, problem: `threw ${describe(err)}` });
      return undefined;
    }
    const elapsedMs = Date.now() - started;
    if (typeof answer !== "string") {
      problems.push({ check, problem: `returned ${typeof answer} instead of a string` });
      return undefined;
    }
    if (answer.trim() === "") {
      problems.push({ check, problem: "returned an empty answer" });
      return undefined;
    }
    if (answer.includes(phone)) {
      problems.push({ check: "answers do not echo the caller's phone number", problem: `answer contains ${phone}` });
    }
    if (options.maxAnswerChars !== undefined && answer.length > options.maxAnswerChars) {
      problems.push({
        check: "answers stay within the configured length",
        problem: `answer is ${answer.length} characters, over the ${options.maxAnswerChars} limit`,
      });
    }
    if (options.slowMs !== undefined && elapsedMs > options.slowMs) {
      problems.push({
        check: "answers within the configured time",
        problem: `took ${elapsedMs} ms, over the ${options.slowMs} ms threshold (the agent will defer such answers to SMS)`,
      });
    }
    if (accept && !accept.test(answer)) {
      problems.push({ check, problem: `answer did not match ${accept}: ${JSON.stringify(answer)}` });
    }
    return answer;
  };

  await probe("answers a normal question", {
    question: DEFAULT_QUESTION,
    locale: "en",
    phone,
  });

  for (const localeProbe of options.locales ?? []) {
    await probe(`answers in ${localeProbe.locale}`, {
      question: localeProbe.question,
      locale: localeProbe.locale,
      phone,
    }, localeProbe.accept);
  }

  return problems;
}

function describe(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}
