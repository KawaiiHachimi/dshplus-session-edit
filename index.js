import z from '@deepseek-ai/schemastery';
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { RequestError, remoteContribution } from './remote.js';
import { coreSupportProblems, rewriteSupportProblems } from './lib/compat.js';
import { SessionEditEngine } from './lib/service.js';
import { SessionEditError, publicFailure } from './lib/errors.js';

export const name = 'dshplus-session-edit';
export const inject = [
  'typert',
  'sessionController',
  'sessionQuery',
  'sessions',
  'agents',
  'sessionPersistence',
  'workspaceRegistry',
];

export const Config = z.object({});

export class SessionEditService extends TypertRemoteService {
  constructor(ctx, engine) {
    super(ctx, 'sessionEdit');
    this.engine = engine;
  }

  async invoke(method, request) {
    const invocation = this.ctx.invocation;
    if (invocation && invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError(
        'session-edit/forbidden',
        'Only the host owner may inspect or change session history.',
        {},
      );
    }
    if (method !== 'inspect' && method !== 'execute') {
      throw new RemoteError('gateway/bad-request', 'Unknown session-edit method.', {});
    }
    try {
      return await this.engine[method](request);
    } catch (error) {
      if (error instanceof RemoteError) throw error;
      // Only request-shape rejections from the codec are the caller's fault.
      if (error instanceof RequestError) {
        throw new RemoteError('gateway/bad-request', error.message, {});
      }
      const failure = publicFailure(error);
      throw new RemoteError(
        failure.code,
        failure.message,
        error instanceof SessionEditError ? error.data : {},
      );
    }
  }

  inspect(request) {
    return this.invoke('inspect', request);
  }

  execute(request) {
    return this.invoke('execute', request);
  }
}

export async function apply(ctx) {
  const engine = new SessionEditEngine(ctx);
  try {
    const problems = [...coreSupportProblems(ctx), ...rewriteSupportProblems(ctx)];
    if (problems.length > 0) {
      ctx.logger?.warn?.(`session-edit: host APIs missing (${problems.join('; ')}). Editing will be unavailable until DSH or this plugin is updated.`);
    }
    ctx.effect(() => () => engine.close(), 'sessionEdit.lifecycle');
    new SessionEditService(ctx, engine);
    const contribution = remoteContribution();
    ctx.typert.register({
      package: contribution.package,
      face: 'host',
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: contribution.descriptors,
    });
  } catch (error) {
    await engine.close();
    throw error;
  }
}
