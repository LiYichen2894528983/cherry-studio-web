'use strict';

function shouldRedirectLegacyAgent(pathname, sessionId, managed) {
  return pathname === '/app/agents' && typeof sessionId === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(sessionId) && managed === false;
}

module.exports = { shouldRedirectLegacyAgent };
