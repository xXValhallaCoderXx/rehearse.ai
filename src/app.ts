import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { parse } from 'node:querystring';
import type { ParsedUrlQuery } from 'node:querystring';
import twilio from 'twilio';
import { WebSocketServer } from 'ws';
import { createMorganResponder } from './model/morgan.ts';
import { Calls } from './voice/calls.ts';
import { redactedRecord } from './voice/relay.ts';
import type { Observe, RelaySession, Respond } from './voice/relay.ts';

const voicePath = '/twilio/voice';
const endPath = '/twilio/voice/end';
const relayPath = '/twilio/relay/';
const maxBytes = 64 * 1024;

type Options = { publicBaseUrl?: string; authToken?: string; respond?: Respond; observe?: Observe; callbackGraceMs?: number };

function publicOrigin(value?: string) {
  if (!value) return;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash)
    throw new Error('PUBLIC_BASE_URL must be a public HTTPS origin.');
  return url.origin;
}

async function readForm(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new RangeError('Request body too large');
    chunks.push(chunk);
  }
  return parse(Buffer.concat(chunks).toString('utf8'), '&', '=', { maxKeys: 0 });
}

export function createApp(options: Options = {}) {
  const origin = publicOrigin(options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL);
  const wssOrigin = origin?.replace(/^https:/, 'wss:');
  const token = options.authToken ?? process.env.TWILIO_AUTH_TOKEN;
  const observe: Observe = options.observe ?? (record =>
    console.log(JSON.stringify({ at: new Date().toISOString(), ...redactedRecord(record) })));
  const respond: Respond = options.respond ?? ((turn, signal) => createMorganResponder()(turn, signal));
  const calls = new Calls(observe, respond, options.callbackGraceMs ?? 30_000);
  const sockets = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload: maxBytes });

  function signed(request: IncomingMessage, externalUrl: string, params: ParsedUrlQuery, route: 'voice' | 'end' | 'relay') {
    const signature = request.headers['x-twilio-signature'];
    const valid = Boolean(token && typeof signature === 'string' && twilio.validateRequest(token, signature, externalUrl, params));
    observe({ type: 'signature.checked', route, valid });
    return valid;
  }

  const server = createServer(async (request, response) => {
    const target = request.url ?? '';
    const path = target.split('?')[0];
    if (request.method === 'GET' && path === '/health') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (request.method !== 'POST' || (path !== voicePath && path !== endPath)) {
      response.writeHead(404).end();
      return;
    }
    if (!origin || !token) {
      response.writeHead(503).end();
      return;
    }
    const route = path === voicePath ? 'voice' : 'end';
    if (!request.headers['x-twilio-signature']) {
      observe({ type: 'signature.checked', route, valid: false });
      response.writeHead(403).end();
      return;
    }
    if (request.headers['content-type']?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
      response.writeHead(415).end();
      return;
    }
    let params: ParsedUrlQuery;
    try {
      params = await readForm(request);
    } catch (error) {
      response.writeHead(error instanceof RangeError ? 413 : 400).end();
      return;
    }
    if (!signed(request, origin + target, params, route)) {
      response.writeHead(403).end();
      return;
    }
    const callSid = params.CallSid;
    if (typeof callSid !== 'string' || !/^CA[0-9a-f]{32}$/i.test(callSid)) {
      response.writeHead(400).end();
      return;
    }
    const xml = new twilio.twiml.VoiceResponse();
    if (path === voicePath) {
      if (!options.respond && !process.env.OPENAI_API_KEY?.trim()) {
        response.writeHead(503).end();
        return;
      }
      const runId = calls.invite(callSid);
      const relay = xml.connect({ action: origin + endPath + '?run=' + runId, method: 'POST' }).conversationRelay({
        url: wssOrigin + relayPath, language: 'en-US', interruptible: 'speech', preemptible: true,
        partialPromptOnHangup: false, events: 'tokens-played',
      });
      // The 6.3 SDK types this attribute as boolean; Relay accepts the speech mode on the wire.
      relay.conversationRelay.att('reportInputDuringAgentSpeech', 'speech');
      if (new URL(origin + target).searchParams.get('turnDetection') === 'semantic') {
        const speechTimeoutMs = 5000;
        // The SDK types speechtimeout in lowercase. TwiML documents speechTimeout.
        relay.conversationRelay.att({ turnDetection: 'true', speechTimeout: speechTimeoutMs });
        observe({ type: 'relay.configured', runId, turnDetection: 'semantic', speechTimeoutMs });
      }
      relay.parameter({ name: 'runId', value: runId });
    } else {
      const runId = new URL(origin + target).searchParams.get('run');
      if (!['completed', 'ended', 'failed'].some(status => status === params.SessionStatus)) {
        response.writeHead(400).end();
        return;
      }
      const duration = params.SessionDuration;
      calls.callback(callSid, runId, params.SessionStatus === 'completed' && params.CallStatus === 'completed',
        typeof duration === 'string' && /^\d+$/.test(duration) ? Number(duration) : undefined);
      xml.hangup();
    }
    response.writeHead(200, { 'Content-Type': 'text/xml', 'Cache-Control': 'no-store' }).end(xml.toString());
  });

  server.on('upgrade', (request, socket, head) => {
    const target = request.url ?? '';
    let rejection: string | undefined;
    if (request.method !== 'GET' || target.split('?')[0] !== relayPath) rejection = '404 Not Found';
    else if (!wssOrigin || !token) rejection = '503 Service Unavailable';
    else if (!signed(request, wssOrigin + target, {}, 'relay')) rejection = '403 Forbidden';
    if (rejection) {
      socket.end('HTTP/1.1 ' + rejection + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, ws => {
      let session: RelaySession | undefined;
      const timeout = setTimeout(() => ws.close(1008, 'Setup required'), 10_000).unref();
      ws.once('close', () => clearTimeout(timeout));
      ws.on('error', () => ws.terminate());
      ws.on('message', (data, binary) => {
        if (ws.readyState !== ws.OPEN) return;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(data.toString());
          if (binary || !message || typeof message.type !== 'string') throw new Error();
        } catch {
          ws.close(1002, 'Invalid Relay frame');
          return;
        }
        if (message.type === 'setup') {
          const custom = message.customParameters;
          if (!session && typeof message.callSid === 'string' && custom && typeof custom === 'object' && 'runId' in custom) {
            session = calls.connect(message.callSid, custom.runId, ws);
            if (session) {
              clearTimeout(timeout);
              return;
            }
          }
          ws.close(1008, 'Invalid setup');
        } else if (session) {
          session.receive(message);
        } else {
          ws.close(1008, 'Setup required');
        }
      });
    });
  });
  return server;
}
