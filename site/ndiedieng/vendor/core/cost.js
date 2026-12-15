/**
 * Per-conversation cost ledger and caps (docs/cost-ledger-design.md).
 * Plain counters on the session record: segments sent by encoding, SMS
 * count, deferred sends, handler calls and time, and model calls made
 * through `ctx.modelCall`. No text and no new personal data.
 */
import { smsLength } from "./budget/sms.js";
export function zeroCostLedger() {
    return {
        smsSent: 0,
        segmentsGsm7: 0,
        segmentsUcs2: 0,
        deferredSent: 0,
        handlerCalls: 0,
        handlerMs: 0,
        modelCalls: 0,
    };
}
/** Thrown by `ctx.modelCall` at the model cap; the engine turns it into
 *  the cap screen instead of an error. */
export class CostCapError extends Error {
    name = "CostCapError";
}
export function totalSegments(ledger) {
    return ledger.segmentsGsm7 + ledger.segmentsUcs2;
}
/** The ledger on a record, zero-filled when absent (records stored
 *  before this feature) and attached so later counting persists. */
export function ensureCostLedger(record) {
    record.cost ??= zeroCostLedger();
    return record.cost;
}
/** Counts one sent SMS message against the ledger, split by encoding. */
export function countSmsSend(ledger, text) {
    const length = smsLength(text);
    ledger.smsSent += 1;
    if (length.encoding === "gsm7")
        ledger.segmentsGsm7 += length.segments;
    else
        ledger.segmentsUcs2 += length.segments;
    return { encoding: length.encoding, segments: length.segments };
}
/** True when sending `text` would take the conversation over the segment cap. */
export function exceedsSegmentCap(ledger, caps, text) {
    const max = caps?.maxSegmentsPerConversation;
    if (max === undefined)
        return false;
    return totalSegments(ledger) + smsLength(text).segments > max;
}
/** Element-wise maximum of two ledgers from the same conversation.
 *  Counters only grow within a conversation, so a deferred delivery
 *  merging back into a session saved meanwhile keeps the larger side
 *  instead of losing counts made after the deferral snapshot. */
export function mergeCostLedgers(a, b) {
    const left = a ?? zeroCostLedger();
    const right = b ?? zeroCostLedger();
    return {
        smsSent: Math.max(left.smsSent, right.smsSent),
        segmentsGsm7: Math.max(left.segmentsGsm7, right.segmentsGsm7),
        segmentsUcs2: Math.max(left.segmentsUcs2, right.segmentsUcs2),
        deferredSent: Math.max(left.deferredSent, right.deferredSent),
        handlerCalls: Math.max(left.handlerCalls, right.handlerCalls),
        handlerMs: Math.max(left.handlerMs, right.handlerMs),
        modelCalls: Math.max(left.modelCalls, right.modelCalls),
    };
}
export function checkCostCaps(caps) {
    if (!caps)
        return;
    for (const [name, value] of Object.entries(caps)) {
        if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
            throw new TypeError(`cost.${name} must be a non-negative integer, got ${value}`);
        }
    }
}