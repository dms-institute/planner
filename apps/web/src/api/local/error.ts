export class LocalHttpError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status = 400, body: Record<string, unknown> = {}) {
    super(message);
    this.name = "LocalHttpError";
    this.status = status;
    this.body = body;
  }
}

export function notFound(entity = "Not found"): never {
  throw new LocalHttpError(entity, 404);
}

export function badRequest(message: string): never {
  throw new LocalHttpError(message, 400);
}
