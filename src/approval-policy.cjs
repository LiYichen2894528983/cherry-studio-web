'use strict';
// v2.2.12 moved the approval lifecycle state to the tool part's `state` field;
// `part.approval` carries the id and decision. Accept the legacy location as a
// fallback for restored histories, but never approve terminal/unknown states.
function canRespondApproval(part, approved) {
  if (!part || typeof approved !== 'boolean') return false;
  const state = part.state ?? part.approval?.state;
  if (state === 'approval-requested') return true;
  return state === 'approval-responded' && part.approval?.approved === approved;
}
module.exports = { canRespondApproval };
