/**
 * Request ID middleware — assigns a unique ID to every request
 * and sets the x-request-id response header.
 *
 * FR-4.8: Every response carries an x-request-id header.
 * FR-8.6: Structured logs carry the request ID.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

function requestIdPlugin(fastify: FastifyInstance, _opts: unknown, done: () => void) {
  fastify.addHook('onRequest', (request, reply, hookDone) => {
    // Use client-provided request ID if present, otherwise generate one
    const clientId = request.headers['x-request-id'];
    const requestId =
      typeof clientId === 'string' && clientId.length > 0 && clientId.length <= 128
        ? clientId
        : randomUUID();

    // Store on request for logging and response
    request.id = requestId;
    void reply.header('x-request-id', requestId);
    hookDone();
  });
  done();
}

export default fp(requestIdPlugin, {
  name: 'request-id',
  fastify: '5.x',
});
