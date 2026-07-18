// Tagged logger. Module-prefixed console output so the user can paste a
// clean trail when diagnosing live-Foundry issues.
//
// Phase 1 is unconditionally verbose. Phase 2 will gate `log()` on the
// debug-log client setting once that surface is settled — `logRaw()`
// will stay always-on for boot-time entries that fire before settings
// register.

const PREFIX = "luxurious-hoops";

export function logRaw(context, data) {
  if (data !== undefined) console.log(`${PREFIX} | ${context}`, data);
  else console.log(`${PREFIX} | ${context}`);
}

export function log(context, data) {
  logRaw(context, data);
}

export function warn(context, err) {
  console.warn(`${PREFIX} | ${context}:`, err);
}

export function error(context, err) {
  console.error(`${PREFIX} | ${context}:`, err);
}
