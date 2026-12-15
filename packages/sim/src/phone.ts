/**
 * A simulated keypad phone (docs/design.md §8). It drives the agent
 * directly, with no HTTP and no gateway, through a USSD-style channel for
 * screens and an SMS-style channel whose "sending" lands in the phone's inbox.
 */

import { smsChannel, ussdChannel, type Agent, type CostLedger } from "@kalangu/core";
import type { FakeCallbackStatus, FakeProvider } from "./payments/fakeProvider.js";

export interface SimPhoneOptions {
  /** The simulated subscriber's number. Default "+254700000001". */
  phone?: string;
  /** The service code that reaches the agent, e.g. "*384*1#". Any code works when omitted. */
  code?: string;
  /** Characters per USSD screen. Default 160. */
  maxScreenChars?: number;
  /** Shown in the terminal header only. Default "Safaricom KE". */
  operator?: string;
  /** Sender name shown on SMS from the agent. Default "AGENT". */
  sender?: string;
  /**
   * The fake provider behind a payments agent (`createFakeProvider()` from
   * `@kalangu/sim`, the same instance passed as `payments.provider`). Gives
   * `deliverCallback` the provider whose outcome the callback reports.
   */
  fakeProvider?: FakeProvider;
}

/** A ledger worth showing on a screen: something was spent (SMS sent,
 *  a model called, a deferred answer delivered). Handler calls alone
 *  stay off screens so plain conversations look exactly as they did
 *  before; the full ledger is still on `Outcome.cost` and the record. */
function hasCost(cost: CostLedger | undefined): cost is CostLedger {
  return (
    cost !== undefined &&
    (cost.smsSent > 0 || cost.modelCalls > 0 || cost.deferredSent > 0)
  );
}

export interface Screen {
  text: string;
  /** True when the session ended with this screen. */
  end: boolean;
  /** The conversation cost ledger after this screen, when the agent records one. */
  cost?: CostLedger;
}

export interface SimSms {
  from: string;
  text: string;
  at: Date;
}

export const SIM_USSD_CHANNEL = "sim-ussd";
export const SIM_SMS_CHANNEL = "sim-sms";

export class SimPhone {
  readonly number: string;
  readonly operator: string;
  readonly sender: string;
  readonly inbox: SimSms[] = [];
  /** The agent rewired to the simulator's channels. */
  readonly agent: Agent;

  private readonly code: string | undefined;
  private readonly fakeProvider: FakeProvider | undefined;
  private listeners: Array<(sms: SimSms) => void> = [];
  private session: { id: string; inputs: string[] } | null = null;
  private sessions = 0;

  constructor(agent: Agent, options: SimPhoneOptions = {}) {
    this.number = options.phone ?? "+254700000001";
    this.operator = options.operator ?? "Safaricom KE";
    this.sender = options.sender ?? "AGENT";
    this.code = options.code;
    this.fakeProvider = options.fakeProvider;
    this.agent = agent.withChannels([
      ussdChannel({
        id: SIM_USSD_CHANNEL,
        ...(options.maxScreenChars !== undefined ? { budget: { maxChars: options.maxScreenChars } } : {}),
      }),
      smsChannel({
        id: SIM_SMS_CHANNEL,
        send: async (out) => {
          if (out.to === this.number) this.receive(out.text);
        },
      }),
    ]);
  }

  get inSession(): boolean {
    return this.session !== null;
  }

  /**
   * Dials a service code. A code with choices in it (`*384*1*2#`) carries
   * them in, as on a real network.
   */
  async dial(code: string): Promise<Screen> {
    const inputs = this.parseCode(code.trim());
    if (inputs === null) {
      return { text: "Connection problem or invalid MMI code.", end: true };
    }
    this.sessions += 1;
    this.session = { id: `sim-${this.sessions}`, inputs };
    return this.exchange(inputs.at(-1) ?? "", inputs.length === 0);
  }

  /** Sends a reply in the current session. */
  async press(input: string): Promise<Screen> {
    if (!this.session) throw new Error("No USSD session; dial a code first");
    this.session.inputs.push(input);
    return this.exchange(input, false);
  }

  /** Drops the session, as when the user cancels or the network times out. */
  hangUp(): void {
    this.session = null;
  }

  /**
   * Delivers a provider callback for a payment to the agent, as a real
   * provider's callback route would (docs/payments-design.md §6.4,
   * issue #118): the fake provider records the outcome, then the payment
   * settles through this phone's agent, which re-checks the status with the
   * provider and sends the outcome by SMS exactly once. The callback body is
   * a hint, not the truth, so a second delivery sends no second SMS.
   *
   * Works with no live session (the usual case: Yes ended the USSD session)
   * and while one is open: the outcome arrives in the inbox, and the session
   * takes the outcome's own position, exactly as for a poll-settled payment.
   * Needs the phone created with
   * `{ fakeProvider }` (the instance behind the agent's payments) and an
   * agent with payments configured. For a payment id the provider never
   * initiated, nothing is recorded and settling changes no screen and no
   * store record.
   */
  async deliverCallback(id: string, status: FakeCallbackStatus): Promise<void> {
    if (!this.fakeProvider) {
      throw new TypeError("deliverCallback needs the fake provider: createPhone(agent, { fakeProvider })");
    }
    if (!this.agent.payments) {
      throw new TypeError("deliverCallback needs an agent with payments configured");
    }
    this.fakeProvider.deliverCallback(id, status);
    await this.agent.payments.settle(id);
  }

  /** Sends an SMS to the agent; its reply, if any, lands in the inbox.
   *  Returns the reply screen (with the ledger after it) for callers
   *  that want the conversation totals. */
  async sendSms(text: string): Promise<Screen> {
    const outcome = await this.agent.handle({ channel: SIM_SMS_CHANNEL, phone: this.number, input: text });
    this.receive(outcome.text);
    return { text: outcome.text, end: outcome.end, ...(hasCost(outcome.cost) ? { cost: outcome.cost } : {}) };
  }

  /** Calls `listener` for every SMS that arrives. Returns an unsubscribe function. */
  onSms(listener: (sms: SimSms) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private async exchange(input: string, newSession: boolean): Promise<Screen> {
    const session = this.session;
    if (!session) throw new Error("No USSD session");
    const outcome = await this.agent.handle({
      channel: SIM_USSD_CHANNEL,
      phone: this.number,
      input,
      inputs: [...session.inputs],
      newSession,
      gatewaySessionId: session.id,
    });
    if (outcome.end) this.session = null;
    return { text: outcome.text, end: outcome.end, ...(hasCost(outcome.cost) ? { cost: outcome.cost } : {}) };
  }

  private receive(text: string): void {
    const sms: SimSms = { from: this.sender, text, at: new Date() };
    this.inbox.push(sms);
    for (const listener of this.listeners) listener(sms);
  }

  /** The inputs carried by a dialed code, or null when it doesn't reach the agent. */
  private parseCode(code: string): string[] | null {
    if (!/^\*[0-9*#]*#$/.test(code)) return null;
    if (!this.code) return [];
    if (code === this.code) return [];
    const prefix = this.code.slice(0, -1) + "*";
    if (!code.startsWith(prefix)) return null;
    return code.slice(prefix.length, -1).split("*");
  }
}

export function createPhone(agent: Agent, options: SimPhoneOptions = {}): SimPhone {
  return new SimPhone(agent, options);
}
