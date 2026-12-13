/**
 * Fake payment provider for the simulator and tests (docs/payments-design.md
 * §10, packages/sim).
 *
 * It settles a payment after a delay, and a test can deliver a callback
 * outcome for an initiated payment with `deliverCallback`. No network, no
 * real money, no pawaPay. Intended for local development only: never
 * configured with a real provider token.
 */

import type {
  InitiateResult,
  PaymentProvider,
  ProviderChoice,
  Refusal,
  StatusResult,
} from "@kalangu/core";

export interface FakeProviderOptions {
  /** Provider code reported to the agent. Default "FAKE_MOMO". */
  readonly provider?: string;
  /** Country reported by resolve. Default "XA". */
  readonly country?: string;
  /** Milliseconds before an initiated payment auto-settles. Default 3000. */
  readonly settleAfterMs?: number;
  /** If true, a payment settles as FAILED instead of COMPLETED. */
  readonly alwaysFail?: boolean;
  /** If true, resolve returns a refusal instead of a provider choice. */
  readonly alwaysRefuse?: boolean;
}

/** The final outcome a delivered callback can report. */
export type FakeCallbackStatus = "COMPLETED" | "FAILED";

/**
 * The fake provider: the core `PaymentProvider` port, plus `deliverCallback`
 * for rehearsing the callback a real provider sends (issue #118).
 */
export interface FakeProvider extends PaymentProvider {
  /**
   * Records the outcome a provider callback reports for a payment, so
   * `status()` answers with it from then on, ahead of the time-based outcome.
   * The first outcome delivered for a payment stands: a duplicate callback
   * changes nothing. Returns false, and records nothing, for a payment that
   * was never initiated.
   *
   * Recording the outcome is the provider's half of a callback. Delivering
   * it to the agent is `SimPhone.deliverCallback`, which then settles through
   * the agent exactly as a callback route would (docs/payments-design.md
   * §6.4): the status is re-checked, never trusted from the callback alone.
   */
  deliverCallback(id: string, status: FakeCallbackStatus): boolean;
}

/**
 * Creates a fake provider. Outcomes are driven by `status()`. Use
 * `settleAfterMs` to simulate a slow provider; `alwaysFail` / `alwaysRefuse`
 * to simulate failure paths. `deliverCallback` on the result sets the outcome
 * a callback reports, whenever the test chooses. No network, no real money.
 */
export function createFakeProvider(
  options: FakeProviderOptions = {},
): FakeProvider {
  const provider = options.provider ?? "FAKE_MOMO";
  const country = options.country ?? "XA";
  const settleAfterMs = options.settleAfterMs ?? 3000;
  const alwaysFail = options.alwaysFail ?? false;
  const alwaysRefuse = options.alwaysRefuse ?? false;

  const initiatedAt = new Map<string, number>();
  const callbackOutcome = new Map<string, FakeCallbackStatus>();

  return {
    id: "fake",
    async resolve(_phone: string, _amount: string, _currency: string) {
      if (alwaysRefuse) {
        const refusal: Refusal = {
          kind: "provider-closed",
          message: "Payments with your operator are unavailable right now.",
        };
        return refusal;
      }
      const choice: ProviderChoice = {
        provider,
        phone: _phone.replace(/^\+/, ""),
        country,
      };
      return choice;
    },
    async initiate(payment): Promise<InitiateResult> {
      // Accepted now; the outcome shows up in status() once the delay has passed.
      if (!initiatedAt.has(payment.id)) initiatedAt.set(payment.id, Date.now());
      return { status: "ACCEPTED" };
    },
    deliverCallback(id: string, status: FakeCallbackStatus): boolean {
      if (status !== "COMPLETED" && status !== "FAILED") {
        throw new TypeError(`deliverCallback status must be "COMPLETED" or "FAILED", got ${JSON.stringify(status)}`);
      }
      if (!initiatedAt.has(id)) return false;
      // A final outcome stands: a duplicate callback records nothing new.
      if (!callbackOutcome.has(id)) callbackOutcome.set(id, status);
      return true;
    },
    async status(id: string): Promise<StatusResult> {
      const started = initiatedAt.get(id);
      // Like the real thing, a payment that was never initiated is not found.
      if (started === undefined) return { found: false };
      const outcome = callbackOutcome.get(id);
      if (outcome !== undefined) return { found: true, status: outcome };
      if (Date.now() - started < settleAfterMs) return { found: true, status: "PROCESSING" };
      return { found: true, status: alwaysFail ? "FAILED" : "COMPLETED" };
    },
  };
}
