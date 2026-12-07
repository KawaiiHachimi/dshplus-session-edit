// Shared with the browser build (bundled by esbuild; no self-containment constraint).

/** Request-shape rejection from the codec boundary; host TypeErrors stay internal failures. */
export class RequestError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'RequestError';
  }
}

export function remoteContribution() {
  const packageName = '@dshplus/session-edit';

  const expectObject = (value, allowed) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new RequestError('Expected an object.');
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) throw new RequestError(`Unexpected field: ${key}`);
    }
    return value;
  };

  const expectString = (value, name, max = 512) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
      throw new RequestError(`Invalid ${name}.`);
    }
    return value;
  };

  const expectSeq = (value, name) => {
    if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
      throw new RequestError(`Invalid ${name}.`);
    }
    return value;
  };

  const parse = (method, input) => {
    if (method === 'inspect') {
      const value = expectObject(input, ['sessionId', 'eventSeq']);
      const output = { sessionId: expectString(value.sessionId, 'sessionId') };
      if (value.eventSeq !== undefined) output.eventSeq = expectSeq(value.eventSeq, 'eventSeq');
      return output;
    }

    const value = expectObject(input, [
      'sessionId',
      'action',
      'eventSeq',
      'messageId',
      'replacementText',
    ]);
    const output = {
      sessionId: expectString(value.sessionId, 'sessionId'),
      action: value.action,
    };
    if (!['edit', 'retry', 'continue'].includes(value.action)) {
      throw new RequestError('Invalid action.');
    }
    if (value.action === 'continue') {
      if (value.eventSeq !== undefined || value.messageId !== undefined || value.replacementText !== undefined) {
        throw new RequestError('Continuation does not accept message target fields.');
      }
    } else {
      output.eventSeq = expectSeq(value.eventSeq, 'eventSeq');
      output.messageId = expectString(value.messageId, 'messageId');
      if (value.action === 'edit') {
        output.replacementText = expectString(value.replacementText, 'replacementText', 131072);
      } else if (value.replacementText !== undefined) {
        throw new RequestError('Retry uses the original message content.');
      }
    }
    return output;
  };

  const idSchema = { type: 'string', minLength: 1, maxLength: 512 };
  const seqSchema = { type: 'integer', minimum: 0 };
  const shapes = {
    inspect: {
      properties: {
        sessionId: idSchema,
        eventSeq: seqSchema,
      },
      required: ['sessionId'],
    },
    execute: {
      properties: {
        sessionId: idSchema,
        action: { enum: ['edit', 'retry', 'continue'] },
        eventSeq: seqSchema,
        messageId: idSchema,
        replacementText: { type: 'string', minLength: 1, maxLength: 131072 },
      },
      required: ['sessionId', 'action'],
    },
  };

  return {
    package: packageName,
    descriptors: Object.entries(shapes).map(([method, schema]) => ({
      id: `${packageName}#sessionEdit/${method}`,
      service: 'sessionEdit',
      namespace: 'sessionEdit',
      method,
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: `${packageName}#${method}Request`,
            create: () => ({ parse: input => parse(method, input) }),
            jsonSchema: {
              type: 'object',
              additionalProperties: false,
              properties: schema.properties,
              required: schema.required,
            },
          },
        },
      ],
      result: { mode: 'src-json' },
    })),
  };
}

const PARSERS = new Map(
  remoteContribution().descriptors.map(item => [item.method, item.parameters[0].codec.create().parse]),
);

export function parseRequest(method, request) {
  const parse = PARSERS.get(method);
  if (!parse) throw new TypeError('Unknown session-edit method.');
  return parse(request);
}
