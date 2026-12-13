/**
 * Offline guidance printed by `kalangu guide` (issue #119). Kept out of the
 * package's main export, like the CLI itself, so the engine stays
 * runtime-agnostic.
 *
 * Load-bearing facts are taken from the code that enforces them: the
 * deadline constants in agent.ts and the built-in locale strings. The CLI
 * tests pin those values, so a change to a constant or a string fails a test
 * until this text is updated with it. The simulator text follows
 * docs/agents.md ("Testing") and packages/sim/src/phone.ts.
 */

import { DEFAULT_DEADLINE_MS, DEADLINE_MAX_MS, DEADLINE_WARN_MS } from "./agent.js";
import { en } from "./locales.js";

export const GUIDE_TOPICS = ["deferral", "simulator"] as const;

export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const DESCRIPTIONS: Record<GuideTopic, string> = {
  deferral: "Slow USSD answers: deadlineMs, the deferred notice, and SMS delivery.",
  simulator: "Test an agent on a simulated phone (@kalangu/sim), with no gateway.",
};

export const GUIDE_USAGE = `Usage: kalangu guide [topic]

With no topic, lists the guide topics. With a topic, prints guidance for
that topic as plain text, suitable for pasting into an agent's context.
No network access is used.

Topics:
${GUIDE_TOPICS.map((topic) => `  ${topic.padEnd(12)}${DESCRIPTIONS[topic]}`).join("\n")}

Exit status: 0 on success, 2 for an unknown topic or a usage error.`;

export function guideList(): string {
  return GUIDE_USAGE;
}

export function guideText(topic: string): string | undefined {
  if (topic === "deferral") return deferralGuide();
  if (topic === "simulator") return simulatorGuide();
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
